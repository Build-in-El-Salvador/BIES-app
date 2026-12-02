import type { Prisma } from '@prisma/client';
import fs from 'node:fs';
import prisma from '../lib/prisma';
import { membershipSourceUnavailable, satlantisAccess } from './satlantisMemberships';
import { config } from '../config';
import { isReviewAddress } from './reviewLogin';
export function liveMemberServer(): boolean { return process.env.BIES_MEMBER_LIVE === '1'; }
export function memberTestServer(): boolean { return liveMemberServer() || process.env.BIES_MEMBER_TEST === '1'; }

type Identity = { nostrPubkey: string; email?: string | null; isAdmin?: boolean };

// App access without a Satlantis membership: BIES admins and moderators (staff
// must be able to moderate chat), anyone an admin grants by hand (Admin → Users),
// and App Review's demo account (REVIEW_LOGIN_EMAIL), as granted: a reviewer who
// deletes it and signs in again gets in again. Kept in memory so the many synchronous
// checks stay cheap; refreshed every minute and right after an admin change.
type Exception = 'admin' | 'moderator' | 'granted';
let accessExceptions = new Map<string, Exception>();
let exceptionsLoaded = false;
export async function refreshAccessExceptions(): Promise<void> {
    const review = isReviewAddress(config.reviewLogin.email) ? [{ email: config.reviewLogin.email }] : [];
    const rows = await prisma.user.findMany({
        where: { deletedAt: null, isBanned: false, OR: [{ isAdmin: true }, { role: 'MOD' }, { appAccessGrantedAt: { not: null } }, ...review] },
        select: { nostrPubkey: true, isAdmin: true, role: true },
    });
    accessExceptions = new Map(rows.map(row => [row.nostrPubkey, row.isAdmin ? 'admin' : row.role === 'MOD' ? 'moderator' : 'granted']));
    exceptionsLoaded = true;
}
/** Whether the exceptions above have loaded at least once (before that, nobody reads as an exception). */
export function accessExceptionsLoaded(): boolean { return exceptionsLoaded; }
export function startAccessExceptionRefresh(): void {
    const load = () => refreshAccessExceptions().catch(() => console.error('[Membership] Could not load app access exceptions'));
    void load();
    setInterval(load, 60_000).unref();
}
/** Why this person has app access without a membership, if they do. */
export function accessException(user: Identity): Exception | undefined {
    if (user.isAdmin === true) return 'admin';
    const known = accessExceptions.get(user.nostrPubkey);
    if (known) return known;
    // The review account from the moment it's made again, not a minute later.
    if (user.email && isReviewAddress(user.email.trim().toLowerCase())) return 'granted';
}
type Grant = { email?: string; pubkey?: string; kind: string; until?: string; communityAdmin?: boolean; displayName?: string };

// The staging operator supplies a roster, separate from app roles and login credentials.
function readGrants(): Grant[] | null {
    const file = process.env.BIES_MEMBER_GRANTS_FILE;
    if (!file || liveMemberServer() || !memberTestServer()) return [];
    try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        return Array.isArray(data) && data.every(g => g && typeof g.kind === 'string') ? data : null;
    } catch { return null; }
}

function membershipGrant(user: Identity, now: number, communityAdmin = false, grants = readGrants()): Grant | undefined {
    const email = user.email?.toLowerCase();
    return grants?.find(g => {
        if (communityAdmin && (g.communityAdmin !== true || !g.pubkey || g.pubkey !== user.nostrPubkey)) return false;
        if (!['paid', 'grandfathered', 'granted'].includes(g.kind)) return false;
        if (g.kind === 'paid' && !g.until) return false;
        if (g.until && !(Date.parse(g.until) > now)) return false;
        if (g.pubkey) return g.pubkey === user.nostrPubkey;
        return !!email && typeof g.email === 'string' && g.email.toLowerCase() === email;
    });
}

export function hasMembership(user: Identity, now = Date.now(), communityAdmin = false): boolean {
    if (!memberTestServer()) return !communityAdmin;
    if (!communityAdmin && accessException(user)) return true;
    return Boolean(membershipGrant(user, now, communityAdmin)) || (!communityAdmin && satlantisAccess(user.nostrPubkey, now));
}

export type CommunityMember = Identity & { isAdmin: boolean; role: string };

export function communityPermissions(user: CommunityMember) {
    const manage = user.isAdmin || hasMembership(user, Date.now(), true);
    return { manage, moderate: manage || user.role === 'MOD' };
}

export function visibleChannels(user: CommunityMember) {
    return { archived: false, ...(communityPermissions(user).moderate ? {} : { staffOnly: false }) };
}

// null means the roster cannot currently confirm or deny access.
export function verifiedCommunityAccess(user: Identity, now = Date.now()): boolean | null {
    if (!memberTestServer()) return true;
    if (accessException(user)) return true;
    const grants = readGrants();
    if (membershipGrant(user, now, false, grants) || satlantisAccess(user.nostrPubkey, now)) return true;
    return !grants || membershipSourceUnavailable(user.nostrPubkey, now) ? null : false;
}

/**
 * Not refused: access, or a roster that can't say yet (verifiedCommunityAccess
 * null, as after every restart until Satlantis is read). Pushes and live
 * connections wait for a definite no rather than drop a paying member.
 */
export function accessNotRefused(user: Identity, now = Date.now()): boolean {
    return verifiedCommunityAccess(user, now) !== false;
}

/** Why access does not come from a paid membership, or false. */
export function hasMembershipException(user: Identity): Exception | false {
    const exception = accessException(user);
    if (exception) return exception;
    const grant = membershipGrant(user, Date.now());
    return grant?.kind === 'granted' || grant?.kind === 'grandfathered' ? 'granted' : false;
}

export function grantedDisplayName(user: Identity): string {
    const grant = membershipGrant(user, Date.now());
    return grant?.pubkey === user.nostrPubkey && typeof grant?.displayName === 'string'
        ? grant.displayName.trim().slice(0, 100) : '';
}

export function directVisibility(userId: string): Prisma.UserWhereInput {
    return {
        blocksMade: { none: { blockedId: userId } },
        blocksReceived: { none: { blockerId: userId } },
    };
}

export function mutualFriend(userId: string): Prisma.UserWhereInput {
    return {
        ...directVisibility(userId),
        followers: { some: { followerId: userId } },
        following: { some: { followingId: userId } },
    };
}
