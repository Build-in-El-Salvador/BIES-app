import type { Prisma } from '@prisma/client';
import fs from 'node:fs';
import { membershipSourceUnavailable, satlantisAccess } from './satlantisMemberships';
export function liveMemberServer(): boolean { return process.env.BIES_MEMBER_LIVE === '1'; }
export function memberTestServer(): boolean { return liveMemberServer() || process.env.BIES_MEMBER_TEST === '1'; }

type Identity = { nostrPubkey: string; email?: string | null };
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
    const grants = readGrants();
    if (membershipGrant(user, now, false, grants) || satlantisAccess(user.nostrPubkey, now)) return true;
    return !grants || membershipSourceUnavailable(user.nostrPubkey, now) ? null : false;
}

export function hasMembershipException(user: Identity) {
    const grant = membershipGrant(user, Date.now());
    return grant?.kind === 'granted' || grant?.kind === 'grandfathered';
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
