/**
 * Signing with the Nostr keys BIES holds for email accounts.
 *
 * The only place a hosted key is decrypted. Other code asks for a signature,
 * for a message to be wrapped or for envelopes to be opened, and never sees
 * the key. It is wiped as soon as the work is done, and every signature is
 * recorded in hosted_signatures before it is handed out (except relay sign-in
 * challenges, see the schema), so members can see what was signed in their
 * name.
 *
 * Two callers:
 * - the server, publishing on a member's behalf (nostr.service.ts), and
 * - the member's own app, through POST /api/signer/sign. The app may only ask
 *   for what checkAppSignRequest() allows.
 *
 * The key itself leaves the server once, when its owner takes it
 * (exportHostedKey, after an email code; see account.service.ts).
 */

import crypto from 'node:crypto';
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event as NostrEvent, type EventTemplate } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import prisma from '../lib/prisma';
import { config } from '../config';
import { validWrap, type Rumor } from '../utils/giftWrap';
import { HOSTED_FIELDS, isHosted } from '../utils/hostedAccount';
import { decryptPrivateKeyAsync } from './crypto.service';

export type SignatureSource = 'app' | 'server';

const RELAY_AUTH_KIND = 22242;

// What the server may still sign for a banned or deleted account: retracting
// its events. Kind 5 is a NIP-09 deletion request, kind 62 a NIP-62 request
// to vanish.
const RETRACTION_KINDS = new Set([5, 62]);

/**
 * Sign an event with the member's hosted key. Returns null when BIES holds
 * no key for them (Nostr sign-in: they sign on their own device), and for
 * banned or deleted accounts, except that the server can still retract their
 * events (RETRACTION_KINDS). Pass a function to build the template from the
 * member's pubkey.
 */
export async function signAsHostedUser(
    userId: string,
    template: EventTemplate | ((pubkey: string) => EventTemplate),
    source: SignatureSource,
): Promise<NostrEvent | null> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { ...HOSTED_FIELDS, nostrPubkey: true, isBanned: true, deletedAt: true },
    });
    if (!user || !isHosted(user)) return null;

    const unsigned = typeof template === 'function' ? template(user.nostrPubkey) : template;

    // Suspended accounts can't sign, with one exception: the server
    // retracting their events. When an admin deletes a banned member's event
    // or course, or a member deletes their account, the events must still
    // disappear from relays, and only this key can retract them.
    if ((user.isBanned || user.deletedAt) && !(source === 'server' && RETRACTION_KINDS.has(unsigned.kind))) {
        console.warn(`[Signer] Refused to sign kind ${unsigned.kind} for banned or deleted user ${userId}`);
        return null;
    }

    const signed = await withKey(userId, user, (secretKey) => finalizeEvent({ ...unsigned }, secretKey));

    // No record, no signature: if this write fails, the event is never released.
    if (signed.kind !== RELAY_AUTH_KIND) {
        await prisma.hostedSignature.create({
            data: { userId, kind: signed.kind, eventId: signed.id, source },
        });
        pruneOldSignatures();
    }
    return signed;
}

// The signature log keeps 90 days (Settings shows the recent ones); pruned at
// most once an hour, as signatures come in.
const SIGNATURE_LOG_DAYS = 90;
let lastPrune = 0;
function pruneOldSignatures(): void {
    if (Date.now() - lastPrune < 60 * 60 * 1000) return;
    lastPrune = Date.now();
    // Detached: pruning never holds up or fails a signature.
    Promise.resolve()
        .then(() => prisma.hostedSignature.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - SIGNATURE_LOG_DAYS * 24 * 60 * 60 * 1000) } } }))
        .catch((err) => console.error('[Signer] Pruning the signature log failed:', err instanceof Error ? err.message : err));
}

/** The member's secret key for the length of `work`, checked against their pubkey and wiped after. */
async function withKey<T>(
    userId: string,
    user: { encryptedPrivkey: string | null; nostrPubkey: string },
    work: (secretKey: Uint8Array) => T,
): Promise<T> {
    const secretKey = hexToBytes(await decryptPrivateKeyAsync(user.encryptedPrivkey!));
    try {
        if (getPublicKey(secretKey) !== user.nostrPubkey) {
            throw new Error(`Hosted key of user ${userId} does not match their pubkey`);
        }
        return work(secretKey);
    } finally {
        secretKey.fill(0);
    }
}

/** The account, if BIES may use its key for direct messages: hosted, and not banned or deleted. */
async function messagingAccount(userId: string) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { ...HOSTED_FIELDS, nostrPubkey: true, isBanned: true, deletedAt: true },
    });
    return user && isHosted(user) && !user.isBanned && !user.deletedAt ? user : null;
}

/**
 * A direct message from the member, sealed with their key and gift-wrapped
 * for each recipient (NIP-17, NIP-59), in the order given. Null when BIES
 * can't send for this account: it holds no key, or the account is banned or
 * deleted.
 */
export async function wrapAsHostedUser(userId: string, rumor: Rumor, recipients: string[]): Promise<NostrEvent[] | null> {
    const user = await messagingAccount(userId);
    if (!user) return null;

    const text = JSON.stringify(rumor);
    const sealed = await withKey(userId, user, (secretKey) =>
        recipients.map((to) => nip44.encrypt(text, nip44.utils.getConversationKey(secretKey, to))));

    const wraps: NostrEvent[] = [];
    for (const [i, to] of recipients.entries()) {
        const seal = await signAsHostedUser(userId, { kind: 13, tags: [], created_at: rumor.created_at, content: sealed[i] }, 'server');
        if (!seal) throw new Error('Signing unavailable');
        const ephemeral = generateSecretKey();
        try {
            wraps.push(finalizeEvent({
                kind: 1059,
                tags: [['p', to]],
                created_at: rumor.created_at - crypto.randomInt(172800),
                content: nip44.encrypt(JSON.stringify(seal), nip44.utils.getConversationKey(ephemeral, to)),
            }, ephemeral));
        } finally {
            ephemeral.fill(0);
        }
    }
    return wraps;
}

/** An opened gift wrap. `sender` signed the seal; nothing else about the rumor has been checked. */
export interface OpenedMessage {
    sender: string;
    rumor: Rumor;
}

/**
 * Open gift wraps sent to the member: one result per envelope, in order, null
 * for one that isn't theirs, is damaged or has a forged seal. Null instead of
 * a list when BIES can't read for this account (see wrapAsHostedUser).
 */
export async function openAsHostedUser(userId: string, wraps: (NostrEvent | null | undefined)[]): Promise<(OpenedMessage | null)[] | null> {
    const user = await messagingAccount(userId);
    if (!user) return null;

    return withKey(userId, user, (secretKey) => wraps.map((wrap) => {
        try {
            if (!wrap || !validWrap(wrap, user.nostrPubkey)) return null;
            const seal = JSON.parse(nip44.decrypt(wrap.content, nip44.utils.getConversationKey(secretKey, wrap.pubkey)));
            if (seal.kind !== 13 || !verifyEvent(seal)) return null;
            const rumor = JSON.parse(nip44.decrypt(seal.content, nip44.utils.getConversationKey(secretKey, seal.pubkey)));
            return { sender: seal.pubkey, rumor };
        } catch {
            return null;
        }
    }));
}

/**
 * The member's secret key, for them to take (account.service.ts): hex, or
 * null when BIES holds no key for the account. Throws if the key doesn't
 * match the account's pubkey. The caller sends it to the member's device
 * once and keeps no copy.
 */
export async function exportHostedKey(userId: string): Promise<string | null> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { ...HOSTED_FIELDS, nostrPubkey: true },
    });
    if (!user || !isHosted(user)) return null;
    return withKey(userId, user, (secretKey) => Buffer.from(secretKey).toString('hex'));
}

/** Delete BIES's copy of the member's key. False if there was none (already taken). */
export async function forgetHostedKey(userId: string): Promise<boolean> {
    const { count } = await prisma.user.updateMany({
        where: { id: userId, encryptedPrivkey: { not: null } },
        data: { encryptedPrivkey: null },
    });
    return count > 0;
}

// ─── What the app may ask for ─────────────────────────────────────────────────

/**
 * The kinds the app asks remote signers to approve (AMBER_PERMISSIONS and
 * NIP46_PERMS in the client's src/services), minus:
 * - 13, DM seals: they need NIP-44 encryption with the hosted key, which
 *   isn't built yet (DMs aren't in the first store release);
 * - 27235, HTTP auth: email accounts never need it to sign in to BIES, and
 *   it would let a stolen session sign in to other services as the member.
 *   The QR remote login (account.controller remoteLogin) signs it only after
 *   a fresh emailed code, and never for a BIES address (shared/remoteLogin.ts);
 * - 31777, passkey key backups: there is no key on the device to back up.
 */
export const APP_SIGNABLE_KINDS = new Set([
    0, 1, 3, 5, 6, 7, 1063, 1984, 9734, 10002, 22242, 24242, 30402, 31923, 31925,
]);

const MAX_PAST_SECONDS = 60 * 60;
// A future-dated replaceable event (profile, contact list, listing) would
// block every later update to it until that date.
const MAX_FUTURE_SECONDS = 10 * 60;
const MAX_CONTENT_BYTES = 64 * 1024;
const MAX_TAGS = 10_000; // contact lists can be long
const MAX_EVENT_BYTES = 1024 * 1024;
const MAX_BLOSSOM_TOKEN_SECONDS = 24 * 60 * 60;
const MAX_CHALLENGE_LENGTH = 256;

export type SignRefusal = 'kind_not_allowed' | 'bad_time' | 'too_large' | 'bad_relay' | 'bad_upload_token';

/** A relay address as one form (ws or wss, no credentials, query or fragment, no trailing slash), or null. */
export function normalizeRelayUrl(url: string): string | null {
    try {
        const u = new URL(url);
        if (u.protocol !== 'wss:' && u.protocol !== 'ws:') return null;
        if (u.username || u.password || u.search || u.hash) return null;
        return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
    } catch {
        return null;
    }
}

/** The value of the only `name` tag, or null if there are none, several, or extra fields. */
function onlyTag(tags: string[][], name: string): string | null {
    const found = tags.filter((t) => t[0] === name);
    return found.length === 1 && found[0].length === 2 ? found[0][1] : null;
}

/**
 * A NIP-42 sign-in for BIES's own relay, and nothing more: exactly one relay
 * tag and one challenge tag, no content. Relays disagree about which relay
 * tag counts (strfry accepts any match, nostr-rs-relay takes the last), so a
 * second one could carry another relay's URL.
 */
function isBiesRelayAuth(template: EventTemplate): boolean {
    if (template.content !== '' || template.tags.length !== 2) return false;
    const challenge = onlyTag(template.tags, 'challenge');
    if (!challenge || challenge.length > MAX_CHALLENGE_LENGTH) return false;
    const relay = normalizeRelayUrl(onlyTag(template.tags, 'relay') ?? '');
    return !!relay && config.signer.authRelays.map(normalizeRelayUrl).includes(relay);
}

/**
 * A Blossom upload permission (BUD-02) for one file, expiring within a day:
 * exactly one `t=upload`, one sha256 `x` and one decimal `expiration`. No
 * delete or list permissions.
 */
function isBlossomUploadToken(template: EventTemplate, nowSeconds: number): boolean {
    if (onlyTag(template.tags, 't') !== 'upload') return false;
    if (!/^[0-9a-f]{64}$/.test(onlyTag(template.tags, 'x') ?? '')) return false;
    const expiration = onlyTag(template.tags, 'expiration') ?? '';
    if (!/^\d{1,12}$/.test(expiration)) return false;
    const expiresAt = Number(expiration);
    return expiresAt > nowSeconds && expiresAt <= nowSeconds + MAX_BLOSSOM_TOKEN_SECONDS;
}

/**
 * Why the app can't have this event signed, or null if it can.
 */
export function checkAppSignRequest(template: EventTemplate, nowSeconds = Math.floor(Date.now() / 1000)): SignRefusal | null {
    if (!APP_SIGNABLE_KINDS.has(template.kind)) return 'kind_not_allowed';

    if (template.created_at < nowSeconds - MAX_PAST_SECONDS || template.created_at > nowSeconds + MAX_FUTURE_SECONDS) {
        return 'bad_time';
    }

    if (
        Buffer.byteLength(template.content, 'utf8') > MAX_CONTENT_BYTES ||
        template.tags.length > MAX_TAGS ||
        Buffer.byteLength(JSON.stringify(template), 'utf8') > MAX_EVENT_BYTES
    ) {
        return 'too_large';
    }

    // Relay sign-in (NIP-42): only for BIES's own relay, so a stolen session
    // can't use it to sign in to other relays as the member.
    if (template.kind === RELAY_AUTH_KIND && !isBiesRelayAuth(template)) return 'bad_relay';

    // Blossom: short-lived upload permissions only.
    if (template.kind === 24242 && !isBlossomUploadToken(template, nowSeconds)) return 'bad_upload_token';

    return null;
}

function hexToBytes(hex: string): Uint8Array {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2) {
        bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
    }
    return bytes;
}
