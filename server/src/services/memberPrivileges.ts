/**
 * What an account gets once it has app access (a paid Satlantis membership,
 * a verified link to one, admin status or an admin's grant): relay access for
 * the Feed, its NIP-65 relay list, and a profile that shows in Members unless
 * the member chose to hide it.
 *
 * Access often arrives after sign-up (a member links Satlantis, an admin
 * grants it, a payment lands), so this runs on start, every minute, and right
 * after a link or a grant. Losing access does not remove relay access here.
 */
import fs from 'node:fs';
import prisma from '../lib/prisma';
import { hasMembership, liveMemberServer, memberTestServer } from './memberAccess';
import { addToRelayWhitelist, HEX_PUBKEY_RE, WHITELIST_PATH } from './relayWhitelist.service';
import { publishRelayList } from './nostr.service';

function listedKeys(): Set<string> {
    try { return new Set(fs.readFileSync(WHITELIST_PATH, 'utf8').split('\n').map(line => line.trim()).filter(Boolean)); }
    catch { return new Set(); }
}

export async function grantMemberPrivileges(onlyUserId?: string): Promise<void> {
    if (!memberTestServer()) return;
    const users = await prisma.user.findMany({
        where: { isBanned: false, deletedAt: null, termsAcceptedAt: { not: null }, ...(onlyUserId ? { id: onlyUserId } : {}) },
        select: { id: true, email: true, nostrPubkey: true, isAdmin: true, encryptedPrivkey: true,
            profile: { select: { id: true, isPublic: true, visibilityChosen: true } } },
    });
    // Staging rebuilds its relay list from the roster itself (startMemberTestRelay).
    const listed = liveMemberServer() ? listedKeys() : undefined;
    for (const user of users) {
        if (!hasMembership(user)) continue;
        if (listed && HEX_PUBKEY_RE.test(user.nostrPubkey) && !listed.has(user.nostrPubkey) && addToRelayWhitelist(user.nostrPubkey)) {
            listed.add(user.nostrPubkey);
            if (user.encryptedPrivkey) publishRelayList(user.id).catch(() => console.warn('[Membership] Relay list publish failed'));
        }
        if (user.profile && !user.profile.isPublic && !user.profile.visibilityChosen) {
            await prisma.profile.update({ where: { id: user.profile.id }, data: { isPublic: true } });
        }
    }
}

export function startMemberPrivilegeSync(): void {
    const run = () => grantMemberPrivileges().catch(() => console.warn('[Membership] Member privilege sync failed'));
    setTimeout(run, 15_000).unref();
    setInterval(run, 60_000).unref();
}
