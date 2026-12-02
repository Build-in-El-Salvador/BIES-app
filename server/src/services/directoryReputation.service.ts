/**
 * The BIES Trust Score of a directory listing: members' vouches minus their
 * downvotes. At TRUSTED_THRESHOLD or more, a live listing is BIES Trusted
 * (isCertified); certifiedAt is set when it gets there and cleared if it
 * drops back.
 *
 * Votes that don't count: those of whoever runs the business (the linked
 * member, or the member who added it as their own business, or as someone
 * who works there), of anyone on its team, and of banned or deleted
 * accounts. The controller refuses the first two kinds; they are left out
 * here too, for a listing that changed hands or a member who joined its
 * team after voting.
 */

import prisma from '../lib/prisma';
import { accessExceptionsLoaded, memberTestServer, verifiedCommunityAccess } from './memberAccess';

export const TRUSTED_THRESHOLD = 5;

/** Recompute one listing's counts, score and BIES Trusted status. Missing listings are ignored. */
export async function recomputeListingScore(listingId: string): Promise<void> {
    const listing = await prisma.directoryListing.findUnique({
        where: { id: listingId },
        select: {
            status: true, isCertified: true, ownerId: true, memberUserId: true, isOwnBusiness: true,
            endorsements: {
                where: { user: { isBanned: false, deletedAt: null } },
                select: { userId: true, vote: true, user: { select: { nostrPubkey: true, email: true, isAdmin: true } } },
            },
            team: { select: { userId: true } },
        },
    });
    if (!listing) return;

    const itsOwn = new Set([
        listing.memberUserId, listing.isOwnBusiness ? listing.ownerId : null, ...listing.team.map((m) => m.userId),
    ].filter(Boolean));
    // Its own people can't vouch for it. Their downvotes still count: adding
    // a critic to the team mustn't make their downvote go away.
    // On the member server only members' vouches count, so a handful of new
    // accounts can't make a listing Trusted (Mike, 1 Dec 2026: back to
    // vouches minus downvotes, at 5).
    const vouches = listing.endorsements.filter((e) => e.vote > 0 && !itsOwn.has(e.userId));
    const access = vouches.map((e) => verifiedCommunityAccess(e.user));
    // Membership unknown (the Satlantis roster or the access exceptions not
    // loaded yet, e.g. right after a restart): keep the stored score rather
    // than read every voucher as a non-member and take BIES Trusted away.
    if (access.includes(null) || (memberTestServer() && vouches.length > 0 && !accessExceptionsLoaded())) {
        console.warn(`[DirectoryReputation] Membership unknown; kept the score of listing ${listingId}`);
        return;
    }
    const vouchCount = access.filter(Boolean).length;
    const downvoteCount = listing.endorsements.filter((e) => e.vote < 0).length;
    const score = vouchCount - downvoteCount;

    const isCertified = listing.status === 'active' && score >= TRUSTED_THRESHOLD;
    const data: {
        reputationScore: number; vouchCount: number; downvoteCount: number;
        isCertified: boolean; certifiedAt?: Date | null;
    } = { reputationScore: score, vouchCount, downvoteCount, isCertified };
    if (isCertified && !listing.isCertified) data.certifiedAt = new Date();
    if (!isCertified && listing.isCertified) data.certifiedAt = null;

    await prisma.directoryListing.update({ where: { id: listingId }, data });
}

/**
 * Recompute every listing (sequential). Per-listing failures are logged and
 * do not abort the run.
 */
export async function recomputeAllScores(): Promise<void> {
    const listings = await prisma.directoryListing.findMany({ select: { id: true } });
    for (const { id } of listings) {
        try {
            await recomputeListingScore(id);
        } catch (error) {
            console.error(`[DirectoryReputation] Failed to recompute listing ${id}:`, error);
        }
    }
}
