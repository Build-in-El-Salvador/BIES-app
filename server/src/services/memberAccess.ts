import type { Prisma } from '@prisma/client';
import fs from 'node:fs';
import { satlantisAccess } from './satlantisMemberships';
export function memberTestServer(): boolean { return process.env.BIES_MEMBER_TEST === '1'; }

type Identity = { nostrPubkey: string; email?: string | null };
type Grant = { email?: string; pubkey?: string; kind: string; until?: string; communityAdmin?: boolean; displayName?: string };

// The staging operator supplies a roster, separate from app roles and login credentials.
function membershipGrant(user: Identity, now: number, communityAdmin = false): Grant | undefined {
    if (!memberTestServer()) return undefined;
    const file = process.env.BIES_MEMBER_GRANTS_FILE;
    if (!file) return undefined;
    try {
        const grants: Grant[] = JSON.parse(fs.readFileSync(file, 'utf8'));
        const email = user.email?.toLowerCase();
        return grants.find(g => {
            if (communityAdmin && (g.communityAdmin !== true || !g.pubkey || g.pubkey !== user.nostrPubkey)) return false;
            if (!['paid', 'grandfathered', 'granted'].includes(g.kind)) return false;
            if (g.kind === 'paid' && !g.until) return false;
            if (g.until && !(Date.parse(g.until) > now)) return false;
            if (g.pubkey) return g.pubkey === user.nostrPubkey;
            return !!email && g.email?.toLowerCase() === email;
        });
    } catch { return undefined; }
}

export function hasMembership(user: Identity, now = Date.now(), communityAdmin = false): boolean {
    if (!memberTestServer()) return !communityAdmin;
    return Boolean(membershipGrant(user, now, communityAdmin)) || (!communityAdmin && satlantisAccess(user.nostrPubkey, now));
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
