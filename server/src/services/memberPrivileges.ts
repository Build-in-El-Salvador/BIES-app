/**
 * What an account gets once it has app access (a paid Satlantis membership,
 * a verified link to one, admin status or an admin's grant): relay access for
 * the Feed, its NIP-65 relay list, and a profile that shows in Members unless
 * the member chose to hide it.
 *
 * Access often arrives after sign-up (a member links Satlantis, an admin
 * grants it, a payment lands), so this runs on start, every minute, and right
 * after a link or a grant. Losing access removes relay access only once the
 * old app's paths are gated too (revokeLapsedRelayAccess).
 */
import fs from 'node:fs';
import prisma from '../lib/prisma';
import { accessExceptionsLoaded, hasMembership, liveMemberServer, memberTestServer, verifiedCommunityAccess } from './memberAccess';
import { addToRelayWhitelist, HEX_PUBKEY_RE, removeFromRelayWhitelist, WHITELIST_PATH } from './relayWhitelist.service';
import { membershipLinksLoaded, rosterStatus } from './satlantisMemberships';
import { publishRelayList } from './nostr.service';
import { HOSTED_FIELDS, isHosted } from '../utils/hostedAccount';

function listedKeys(): Set<string> {
    try { return new Set(fs.readFileSync(WHITELIST_PATH, 'utf8').split('\n').map(line => line.trim()).filter(Boolean)); }
    catch { return new Set(); }
}

export async function grantMemberPrivileges(onlyUserId?: string): Promise<void> {
    if (!memberTestServer()) return;
    const users = await prisma.user.findMany({
        where: { isBanned: false, deletedAt: null, termsAcceptedAt: { not: null }, ...(onlyUserId ? { id: onlyUserId } : {}) },
        select: { id: true, email: true, nostrPubkey: true, isAdmin: true, ...HOSTED_FIELDS,
            profile: { select: { id: true, isPublic: true, visibilityChosen: true } } },
    });
    // Staging rebuilds its relay list from the roster itself (startMemberTestRelay).
    const listed = liveMemberServer() ? listedKeys() : undefined;
    for (const user of users) {
        if (!hasMembership(user)) continue;
        if (listed && HEX_PUBKEY_RE.test(user.nostrPubkey) && !listed.has(user.nostrPubkey) && addToRelayWhitelist(user.nostrPubkey)) {
            listed.add(user.nostrPubkey);
            if (isHosted(user)) publishRelayList(user.id).catch(() => console.warn('[Membership] Relay list publish failed'));
        }
        if (user.profile && !user.profile.isPublic && !user.profile.visibilityChosen) {
            await prisma.profile.update({ where: { id: user.profile.id }, data: { isPublic: true } });
        }
    }
}

type Access = (user: { nostrPubkey: string; email: string | null; isAdmin: boolean }) => boolean | null;

/**
 * Relay access follows app access once the old app and website are gated by
 * membership too (BIES_GATE_LEGACY_API=1, set when the member app ships: Mike's
 * decision of 2026-12-01). Until then the old app's Feed still needs it.
 *
 * Only a definite "no" removes anyone, and only while a fresh Satlantis roster,
 * the stored membership links and the admin/moderator/grant exceptions are
 * all loaded: an outage or a
 * misconfiguration never empties the list. Keys that aren't BIES accounts
 * (Buildy, the ticket issuer) are never touched.
 */
export async function revokeLapsedRelayAccess(
    ready: () => boolean = () => rosterStatus().connected && accessExceptionsLoaded() && membershipLinksLoaded(),
    access: Access = verifiedCommunityAccess,
): Promise<string[]> {
    if (!liveMemberServer() || process.env.BIES_GATE_LEGACY_API !== '1' || !ready()) return [];
    const listed = [...listedKeys()].filter(key => HEX_PUBKEY_RE.test(key));
    if (!listed.length) return [];
    const users = await prisma.user.findMany({
        where: { nostrPubkey: { in: listed }, deletedAt: null },
        select: { nostrPubkey: true, email: true, isAdmin: true },
    });
    const lapsed = users.filter(user => access(user) === false).map(user => user.nostrPubkey);
    for (const key of lapsed) removeFromRelayWhitelist(key);
    return lapsed;
}

export function startMemberPrivilegeSync(): void {
    const run = () => grantMemberPrivileges().then(() => revokeLapsedRelayAccess())
        .catch(() => console.warn('[Membership] Member privilege sync failed'));
    setTimeout(run, 15_000).unref();
    setInterval(run, 60_000).unref();
}
