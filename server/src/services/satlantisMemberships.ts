import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';

import { accessDeadline, communityId, day, membershipStatus, readMembership, type Membership } from './satlantisMembershipPolicy';
export { communityId, paidUntil } from './satlantisMembershipPolicy';
const origin = 'https://api.satlantis.io';
const refreshMs = 60_000;
const maxAge = 3 * refreshMs;
// When Satlantis can't be read, decisions keep using the last complete roster
// for this long, so a short outage doesn't lock every member out.
const staleMs = 6 * 60 * refreshMs;
const positive = z.number().int().positive();
const account = z.object({ id: positive, pubKey: z.string().regex(/^[0-9a-f]{64}$/i) });
export class ProviderError extends Error {
    constructor(readonly status: number) { super('Satlantis membership request failed'); }
}
/** The BIES reader is no longer an organizer of the community: its roster can't be trusted any more. */
export class NotOrganizerError extends ProviderError {
    constructor() { super(403); }
}
class RosterReadError extends Error {}
export async function membershipRequest(path: string, token?: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<unknown> {
    const res = await fetch(origin + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { ...(token && {Authorization: 'Bearer ' + token}), 'Content-Type': 'application/json' },
        ...(body !== undefined && {body: JSON.stringify(body)}),
    });
    if (!res.ok) throw new ProviderError(res.status);
    return res.json();
}

const pageSchema = z.object({
    records: z.array(z.object({ id: positive, accountId: positive, communityId: positive }).passthrough()),
    pagination: z.object({ page: positive, total: z.number().int().nonnegative(), totalPages: z.number().int().nonnegative(), limit: positive }),
});
type Roster = { keys: Map<string, number>; accounts: Map<number, Membership>; organizers: Map<number,'owner'|'admin'>; freshUntil: number };
let roster: Roster | undefined;
// Only store links after Satlantis has authenticated the account. No organizer emails or profile data are indexed.
let linkedKeys = new Map<string, number>();
// The other way round: which BIES key holds each linked Satlantis account (one each: the table's unique accountId).
let linkedAccounts = new Map<number, string>();
let linksLoaded = false;
export function setMembershipLinks(links: {pubkey: string; accountId: number}[]) {
    linkedKeys = new Map(links.map(l => [l.pubkey, l.accountId]));
    linkedAccounts = new Map(links.map(l => [l.accountId, l.pubkey]));
    linksLoaded = true;
}
/** Whether the stored membership links have been read since start (before that, linked members look like non-members). */
export function membershipLinksLoaded(): boolean { return linksLoaded; }
export function rememberMembershipLink(pubkey: string, accountId: number) {
    const before = linkedKeys.get(pubkey);
    if (before !== undefined && linkedAccounts.get(before) === pubkey) linkedAccounts.delete(before);
    const holder = linkedAccounts.get(accountId);
    if (holder && holder !== pubkey) linkedKeys.delete(holder);
    linkedKeys.set(pubkey, accountId);
    linkedAccounts.set(accountId, pubkey);
}
/** A deleted account: its link and any Satlantis session it proved stop counting at once. */
export function forgetMember(pubkey: string) {
    const id = linkedKeys.get(pubkey);
    if (id !== undefined && linkedAccounts.get(id) === pubkey) linkedAccounts.delete(id);
    linkedKeys.delete(pubkey);
    self.delete(pubkey);
}
/**
 * The Satlantis account a key signs in as, unless a different BIES account
 * has linked that Satlantis account: one membership admits one BIES account.
 */
export function ownAccount(keys: Map<string, number>, key: string) {
    const id = keys.get(key);
    if (id === undefined) return undefined;
    const holder = linkedAccounts.get(id);
    return holder && holder !== key ? undefined : id;
}

export type RenewalTerm = {accountId:number; subscriptionId:number; tierId:number; expiresAt:string};
let priorTerms = new Map<number,RenewalTerm>();
export function setRenewalTerms(terms:RenewalTerm[]) {
    priorTerms = new Map(terms.map(term => [term.accountId,term]));
}

async function rosterMember(row:z.infer<typeof pageSchema>['records'][number], token:string, get:typeof membershipRequest, now:number) {
    const previous = priorTerms.get(row.accountId);
    const paidTier = row.tierId === 1000084 || row.tierId === 1000085;
    const recentlyDue = previous && Date.parse(previous.expiresAt) <= now && Date.parse(previous.expiresAt) + 30*day > now;
    let record = row;
    if (row.engagementStage === 'member' && !row.isBanned && (paidTier || (recentlyDue && row.tierId == null))) {
        // The paginated list omits subscriptions. The member endpoint includes the billing cycle.
        const detail = z.object({id:positive, communityId:z.literal(communityId), accountId:positive}).passthrough()
            .parse(await get('/secure/communities/' + communityId + '/members/' + row.id, token));
        if (detail.id !== row.id || detail.accountId !== row.accountId) throw new Error('Mismatched Satlantis membership detail');
        record = {...detail, account:detail.account ?? row.account};
        // Satlantis omits closed subscriptions. Verify a natural expiry explicitly before restoring its grace.
        if (recentlyDue && previous && record.engagementStage === 'member' && !record.isBanned &&
            (record.tierId == null || previous.tierId === record.tierId) &&
            (record.openSubscriptions == null || (Array.isArray(record.openSubscriptions) && !record.openSubscriptions.length))) {
            let closed;
            try { closed = await get('/secure/communities/' + communityId + '/subscriptions/' + previous.subscriptionId, token); }
            catch (error) { if (!(error instanceof ProviderError) || error.status !== 404) throw error; }
            const sub = z.object({id:positive, tierId:positive, accountId:positive, communityId:positive,
                status:z.string(),cancellationReason:z.string().nullish(),currentPeriodEnd:z.string().nullish()}).passthrough().safeParse(closed);
            if (sub.success && sub.data.id === previous.subscriptionId && sub.data.accountId === row.accountId &&
                sub.data.communityId === communityId && sub.data.tierId === previous.tierId &&
                sub.data.status === 'cancelled' && sub.data.cancellationReason === 'subscription_expired' &&
                sub.data.currentPeriodEnd && Date.parse(sub.data.currentPeriodEnd) === Date.parse(previous.expiresAt)) {
                record = {...record,tierId:previous.tierId,openSubscriptions:[sub.data]};
            } else {
                // An unverified closure cannot be treated as a manually assigned paid term.
                record = {...record,openSubscriptions:[]};
            }
        }
    }
    return {row:record, info:readMembership(record,row.accountId,now)};
}

const organizerList = z.object({admins:z.array(z.object({accountId:positive, communityId:positive, type:z.string(),
    account, invitationAcceptedAt:z.string().datetime({offset:true}).nullish(), invitationDeclinedAt:z.string().nullish()}))});
async function readOrganizers(token:string, get:typeof membershipRequest, keys:Map<string,number>) {
    const result = organizerList.parse(await get('/secure/communities/' + communityId + '/admins',token));
    const organizers = new Map<number,'owner'|'admin'>();
    for (const role of result.admins) {
        if (role.communityId !== communityId || role.accountId !== role.account.id || role.accountId === rosterIdentity.id ||
            role.invitationDeclinedAt || (role.type !== 'owner' && !(role.type === 'admin' && role.invitationAcceptedAt))) continue;
        const key = role.account.pubKey.toLowerCase();
        if (keys.has(key) && keys.get(key) !== role.accountId) throw new Error('Conflicting organizer identity');
        keys.set(key,role.accountId);
        organizers.set(role.accountId,role.type === 'owner' ? 'owner' : 'admin');
    }
    return organizers;
}

// A member joining or leaving while the pages are read changes the total;
// read again at once rather than wait a minute.
export async function fetchRoster(token: string, get = membershipRequest, now = Date.now(), attempts = 3): Promise<Roster> {
    for (let attempt = 1; ; attempt++) {
        try { return await fetchRosterOnce(token, get, now); }
        catch (error) { if (!(error instanceof RosterReadError) || attempt >= attempts) throw error; }
    }
}
async function fetchRosterOnce(token: string, get: typeof membershipRequest, now: number): Promise<Roster> {
    const keys = new Map<string, number>(), accounts = new Map<number, Membership>(), seen = new Set<number>();
    let total: number | undefined;
    for (let page = 1; page <= 1000; page++) {
        const data = pageSchema.parse(await get('/secure/communities/' + communityId + '/members?limit=100&order=date_asc&page=' + page, token));
        const p = data.pagination;
        if (p.page !== page || (total !== undefined && p.total !== total) || p.limit > 100 ||
            p.totalPages !== Math.ceil(p.total / p.limit) ||
            data.records.length !== Math.min(p.limit, Math.max(0, p.total - (page - 1) * p.limit))) throw new RosterReadError('Incomplete Satlantis roster');
        total = p.total;
        for (let offset=0; offset<data.records.length; offset+=8) {
            const batch = await Promise.all(data.records.slice(offset,offset+8).map(row => rosterMember(row,token,get,now)));
            for (const {row:record,info} of batch) {
                if (record.communityId !== communityId || seen.has(record.accountId)) throw new RosterReadError('Inconsistent Satlantis roster');
                seen.add(record.accountId);
                if (!info) continue;
                accounts.set(record.accountId, info);
                const identity = account.safeParse(record.account);
                if (identity.success && identity.data.id === record.accountId) {
                    const key = identity.data.pubKey.toLowerCase();
                    if (keys.has(key) && keys.get(key) !== record.accountId) throw new Error('Conflicting member identity');
                    keys.set(key,record.accountId);
                }
            }
        }
        if (seen.size === total) return { keys, accounts, organizers:await readOrganizers(token,get,keys), freshUntil:now+maxAge };
    }
    throw new RosterReadError('Incomplete Satlantis roster');
}

type SelfSession = {token: string; accountId: number; expires: number; checked: number; info?: Membership};
const self = new Map<string, SelfSession>();
async function checkSelf(s: SelfSession) {
    const now = Date.now();
    try {
        const record = await membershipRequest('/secure/user/permissions/communities/' + communityId, s.token);
        s.info = readMembership(record, s.accountId, now);
        s.checked = now;
    } catch (err) {
        if (err instanceof ProviderError && [401, 403, 404].includes(err.status)) {
            s.info = undefined; s.checked = now;
            if (err.status === 401) s.expires = 0;
        } else throw err;
    }
}
export async function verifyPersonalMembership(key: string, accountId: number, token: string) {
    const s:SelfSession = {token, accountId, expires: Date.now() + 60 * refreshMs, checked: 0};
    await checkSelf(s);
    self.set(key, s);
    return satlantisAccess(key, Date.now());
}

function rosterUsable(now:number): Roster | undefined {
    return roster && roster.freshUntil - maxAge + staleMs > now ? roster : undefined;
}
/** The member's own proof (verifyPersonalMembership), while it's recent: checked in the last few minutes. */
function freshProof(key:string, now:number): SelfSession | undefined {
    const s = self.get(key);
    return s && s.expires > now && s.checked + maxAge > now ? s : undefined;
}
export function membershipForKey(key:string, now:number): Membership | undefined {
    const roster = rosterUsable(now);
    if (roster) {
        const direct = roster.accounts.get(ownAccount(roster.keys, key) ?? 0);
        const linked = roster.accounts.get(linkedKeys.get(key) ?? 0);
        const listed = accessDeadline(direct,now) ? direct : linked ?? direct;
        // A stale roster (Satlantis couldn't be read for a while) doesn't
        // know who paid since. Their own fresh proof counts then, as long as
        // no other BIES account holds that Satlantis account.
        if (roster.freshUntil <= now && !accessDeadline(listed,now)) {
            const proof = freshProof(key,now);
            const holder = proof && linkedAccounts.get(proof.accountId);
            if (proof && (!holder || holder === key) && accessDeadline(proof.info,now)) return proof.info;
        }
        return listed;
    }
    return freshProof(key,now)?.info;
}
export function organizerForKey(key:string, now:number) {
    const roster = rosterUsable(now);
    if (!roster) return;
    for (const id of [linkedKeys.get(key),ownAccount(roster.keys, key)]) {
        if (id !== undefined && roster.organizers.has(id) && roster.accounts.get(id)?.status !== 'suspended')
            return roster.organizers.get(id);
    }
}
// A failed organizer refresh gives no evidence that a member left the community.
export function membershipSourceUnavailable(key: string, now: number) {
    if (rosterUsable(now)) return false;
    if (freshProof(key,now)) return false;
    return Boolean(roster || process.env.SATLANTIS_ROSTER_KEY_FILE || process.env.SATLANTIS_MEMBERS_TOKEN || organizer);
}
export function satlantisAccess(key:string, now:number) {
    return !!organizerForKey(key,now) || accessDeadline(membershipForKey(key,now),now) > now;
}
export function adminMembership(key:string, now=Date.now()) {
    const m = membershipForKey(key,now);
    const organizer = organizerForKey(key,now);
    if (!m) return {organizer,status:organizer ? 'organizer' : rosterUsable(now) ? 'unmatched' : 'unavailable'};
    return {tier:m.tier, organizer,status:membershipStatus(m,now), joinedAt:m.joinedAt,period:m.period,
        expiresAt:m.expiresAt, graceEndsAt:m.graceEndsAt};
}

// Bind sign-in and invitation acceptance to the configured BIES identity and community.
const rosterIdentity = { id:3443293, pubkey:'bcfd740eeef5411734e2348a547a150be0109853dad5067c555f99766df80d37' };
type ReaderSession = { token: string; pubkey: string; expires: number };
export function createRosterReader(keyFile: string, get = membershipRequest, loadKey: (file: string) => Promise<Buffer> = file => readFile(file), identity = rosterIdentity) {
    let session: ReaderSession | undefined;
    async function login() {
        const secret = await loadKey(keyFile);
        let proof;
        try {
            if (secret.length !== 32 || getPublicKey(secret) !== identity.pubkey) throw new Error('Invalid roster reader key');
            proof = finalizeEvent({ kind: 27236, created_at: Math.floor(Date.now() / 1000),
                tags: [['auth', 'satlantis']], content: '{}' }, secret);
        } finally { secret.fill(0); }
        const auth = z.object({ account, token: z.string().min(1), success: z.boolean().optional() })
            .parse(await get('/login/nostr', undefined, proof));
        if (auth.success === false || auth.account.id !== identity.id || auth.account.pubKey.toLowerCase() !== proof.pubkey)
            throw new Error('Unexpected Satlantis reader identity');
        return {token:auth.token, pubkey:proof.pubkey, expires:Date.now() + 45 * refreshMs};
    }
    const communityPath = '/communities/' + communityId;
    const isListed = async (pubkey: string) => {
        const info = z.object({id:z.literal(communityId), admins:z.array(account)}).parse(await get(communityPath));
        return info.admins.some(admin => admin.id === identity.id && admin.pubKey.toLowerCase() === pubkey);
    };
    return async function read(acceptInvitation = false) {
        if (!session || session.expires <= Date.now()) session = await login();
        try {
            if (!await isListed(session.pubkey)) {
                if (!acceptInvitation) throw new NotOrganizerError();
                const inbox = z.object({notifications:z.array(z.object({
                    type:z.string(), payload:z.record(z.string(), z.unknown()).nullish(),
                })).nullish()}).parse(await get('/secure/getNotifications?page=1&limit=100', session.token));
                const invited = inbox.notifications?.some(n => n.type === 'community_admin_invitation'
                    && Number(n.payload?.communityId) === communityId);
                if (!invited) throw new ProviderError(403);
                await get('/secure' + communityPath + '/admins/accept-invitation', session.token, undefined, 'PUT');
                if (!await isListed(session.pubkey)) throw new ProviderError(403);
            }
            return await fetchRoster(session.token, get);
        } catch (error) {
            if (error instanceof ProviderError && error.status === 401) session = undefined;
            throw error;
        }
    };
}

let organizer: { token: string; expires: number } | undefined;
let revision = 0;
let source: 'service' | 'organizer' | null = null;
export function rosterStatus() {
    const connected = !!roster && roster.freshUntil > Date.now();
    return { connected, automatic:connected && source === 'service', lastChecked:roster ? roster.freshUntil - maxAge : null };
}
export async function connectOrganizer(token: string) {
    const version = ++revision;
    const verified = await fetchRoster(token);
    if (version !== revision) throw new Error('Connection changed');
    organizer = {token, expires: Date.now() + 24 * 60 * refreshMs};
    if (!rosterStatus().automatic) { roster = verified; source = 'organizer'; }
    return rosterStatus();
}
export function disconnectOrganizer() {
    revision++;
    organizer = undefined;
    if (source !== 'service') { roster = undefined; source = null; }
}
export function startMembershipChecks(onRoster?: (accounts:Map<number,Membership>) => Promise<void>) {
    const keyFile = process.env.SATLANTIS_ROSTER_KEY_FILE;
    const readService = keyFile ? createRosterReader(keyFile) : undefined;
    let reading = false;
    const refreshRoster = async () => {
        if (reading) return;
        if (organizer && organizer.expires <= Date.now()) disconnectOrganizer();
        const version = revision;
        reading = true;
        try {
            if (readService) {
                try {
                    const verified = await readService();
                    if (revision === version) {
                        if (source !== 'service') console.info('[Membership] Automatic Satlantis roster verified');
                        roster = verified; source = 'service';
                    }
                    return;
                } catch (error) {
                    if (revision !== version) return;
                    // Only losing the organizer role discards the roster. A 401 (expired
                    // session, signed in again next time), a 404 for one member, or a
                    // timeout keeps the last complete roster (rosterUsable).
                    if (error instanceof NotOrganizerError && source === 'service') {
                        roster = undefined; source = null;
                    }
                    console.warn('[Membership] Automatic Satlantis roster unavailable');
                }
            }
            const token = organizer?.token || process.env.SATLANTIS_MEMBERS_TOKEN;
            if (!token) return;
            const verified = await fetchRoster(token);
            if (revision === version) { roster = verified; source = 'organizer'; }
        } catch (e) {
            if (revision === version && e instanceof ProviderError && [401, 403].includes(e.status)) disconnectOrganizer();
            console.warn('[Membership] Satlantis roster refresh failed');
        } finally { reading = false; }
    };
    const pending = new Set<SelfSession>();
    const refresh = () => {
        void refreshRoster().then(() => {
            if (onRoster && roster && rosterStatus().connected) return onRoster(roster.accounts);
        }).catch(() => console.warn('[Membership] Renewal reminder check failed'));
        for (const [key, s] of self) {
            if (s.expires <= Date.now()) self.delete(key);
            else if ((!roster || roster.freshUntil <= Date.now()) && !pending.has(s)) {
                pending.add(s);
                void checkSelf(s).catch(() => { /* the prior proof expires */ }).finally(() => pending.delete(s));
            }
        }
    };
    refresh();
    setInterval(refresh, refreshMs).unref();
}
