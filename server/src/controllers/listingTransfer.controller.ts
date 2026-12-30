import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { recomputeListingScore } from '../services/directoryReputation.service';
import { createNotification } from '../services/notification.service';
import { blockedEitherWay, moderatorsOwn } from '../services/moderation.service';
import { cache } from '../services/redis.service';
import { mirrorToNostr } from './directory.controller';
import { ADDED_AS_STAFF, runnerId } from './listingTeam.controller';
import { z } from 'zod';

/**
 * Handing a farm or business listing to the member who runs it (Google
 * Maps' "Own this business?"). Three ways in:
 *
 * - a claim: the member who runs it asks; the listing's owner hands it over,
 *   or, when the owner can't or won't, staff decide;
 * - an offer: the owner picks the member who runs it, who accepts;
 * - staff move it outright (POST /admin/directory/:id/owner).
 *
 * Once moved, it's the new owner's own business: they can edit it, and
 * their own review of it goes, since it can't count. Its team starts again
 * with them: when nobody ran it, only the member who added it as someone
 * who works there stays on it (and the new owner is told).
 */

export const claimSchema = z.object({
    message: z.string().max(500).optional(),
});

export const offerSchema = z.object({
    toUserId: z.string().min(1),
    message: z.string().max(500).optional(),
});

export const staffMoveSchema = z.object({
    userId: z.string().min(1),
});

const isStaff = (req: Request) => !!req.user && (req.user.isAdmin || req.user.role === 'MOD');

/**
 * BIES's own page (its events are BIES events) and a listing an admin runs
 * change hands, or go, only through an admin: a moderator, or a member who
 * was given BIES's page, can't pass them on.
 */
export async function adminsOnlyListing(listing: { isOfficial: boolean; ownerId: string }, req: Request): Promise<boolean> {
    if (req.user?.isAdmin) return false;
    if (listing.isOfficial) return true;
    const owner = await prisma.user.findUnique({ where: { id: listing.ownerId }, select: { isAdmin: true } });
    return !!owner?.isAdmin;
}
const ADMINS_ONLY = { error: 'Only an admin can hand over or remove this listing', reason: 'admins_only' };

const personSelect = {
    select: { id: true, nostrPubkey: true, profile: { select: { name: true, avatar: true } } },
};

/** Where a listing lives in the app; notifications open it. */
const listingLink = (listing: { id: string; type: string }) =>
    `${listing.type === 'FARM' ? '/farms' : '/trusted'}/${listing.id}`;

const nameOf = async (userId: string): Promise<string> => {
    const profile = await prisma.profile.findUnique({ where: { userId }, select: { name: true } });
    const name = (profile?.name || '').trim();
    return name && !name.startsWith('nostr:') ? name : 'A member';
};

/** A member who can own a listing: signed up, not banned, not deleted. */
const activeMember = (userId: string) =>
    prisma.user.findFirst({ where: { id: userId, isBanned: false, deletedAt: null }, select: { id: true } });

/**
 * Give the listing to `toUserId`: it's their own business from now on. Any
 * other open request on it closes; `transferId` is the one this grants.
 * Conditional on the listing still being owned by `expectedOwnerId` and the
 * transfer still pending — concurrent accepts (owner + staff, or two staff)
 * cannot both win.
 *
 * Its team: the member who ran it keeps theirs when it's them taking it
 * over; a new runner starts with none (the old one's people go with it).
 * When nobody ran it, only the member who added it as someone who works
 * there stays (they said so themselves), and the new owner hears about it.
 */
async function moveListing(listingId: string, toUserId: string, decidedById: string, expectedOwnerId: string, transferId?: string): Promise<void> {
    const now = new Date();
    const kept = await prisma.$transaction(async (tx) => {
        // Claim the listing atomically: only if it is still owned by the
        // person the caller validated against.
        const before = await tx.directoryListing.findUnique({
            where: { id: listingId },
            select: { ownerId: true, memberUserId: true, isOwnBusiness: true, addedAs: true },
        });
        if (!before || before.ownerId !== expectedOwnerId) {
            const err: any = new Error('The listing changed hands while this was being transferred');
            err.statusCode = 409;
            err.reason = 'stale';
            throw err;
        }
        if (transferId) {
            // Claim the transfer itself: only the first acceptor wins.
            const transferClaim = await tx.listingTransfer.updateMany({
                where: { id: transferId, status: 'pending' },
                data: { status: 'accepted', decidedById, decidedAt: now },
            });
            if (transferClaim.count !== 1) {
                const err: any = new Error('This request was already answered');
                err.statusCode = 409;
                err.reason = 'answered';
                throw err;
            }
        }
        const oldRunner = runnerId(before);
        const adder = before && !oldRunner && before.addedAs === ADDED_AS_STAFF && before.ownerId !== toUserId ? before.ownerId : null;
        const stays = adder
            ? await tx.listingTeamMember.findUnique({ where: { listingId_userId: { listingId, userId: adder } }, select: { userId: true } })
            : null;
        const claimed = await tx.directoryListing.updateMany({
            where: { id: listingId, ownerId: expectedOwnerId },
            data: { ownerId: toUserId, isOwnBusiness: true, addedAs: '', memberUserId: null },
        });
        if (claimed.count !== 1) {
            const err: any = new Error('The listing changed hands while this was being transferred');
            err.statusCode = 409;
            err.reason = 'stale';
            throw err;
        }
        await tx.directoryEndorsement.deleteMany({ where: { listingId, userId: toUserId } });
        await tx.listingTeamMember.deleteMany({
            where: oldRunner && oldRunner === toUserId ? { listingId, userId: toUserId }
                : stays ? { listingId, userId: { not: stays.userId } }
                    : { listingId },
        });
        // Any other open requests on the listing are moot now.
        await tx.listingTransfer.updateMany({
            where: { listingId, status: 'pending', ...(transferId ? { id: { not: transferId } } : {}) },
            data: { status: 'cancelled', decidedById, decidedAt: now },
        });
        return stays?.userId ?? null;
    });
    await recomputeListingScore(listingId).catch((err) =>
        console.error('[Directory] Score recompute failed:', err)
    );
    const listing = await prisma.directoryListing.findUnique({ where: { id: listingId } });
    if (listing) mirrorToNostr(listing);
    if (listing && kept) {
        const name = await nameOf(kept);
        await createNotification({
            userId: toUserId,
            type: 'SYSTEM',
            title: `${name} is on ${listing.name}'s team`,
            body: `They added it as someone who works there, so they can host events as ${listing.name}. You can take them off its team from its page.`,
            data: { link: listingLink(listing), listingId: listing.id, actorId: kept },
        }).catch((err) => console.error('[Directory] Team notification failed:', err));
    }
}

/** Staff who should hear about claims (not the two members involved). */
async function staffIds(except: string[]): Promise<string[]> {
    const staff = await prisma.user.findMany({
        where: { OR: [{ isAdmin: true }, { role: 'MOD' }], isBanned: false, deletedAt: null, id: { notIn: except } },
        select: { id: true },
    });
    return staff.map((s) => s.id);
}

/**
 * The open requests on a listing that the viewer can see or answer: staff
 * see all of them; the owner, those about their listing; anyone else, their
 * own. For GET /directory/:id.
 */
export async function transfersFor(listing: { id: string; ownerId: string }, req: Request) {
    if (!req.user) return [];
    const me = req.user.id;
    const where: any = { listingId: listing.id, status: 'pending' };
    if (!isStaff(req)) {
        where.OR = listing.ownerId === me ? [{ fromUserId: me }] : [{ toUserId: me }];
    }
    return prisma.listingTransfer.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        include: { fromUser: personSelect, toUser: personSelect },
    });
}

/**
 * POST /directory/:id/claim { message? }
 * "I run this": ask the listing's owner to hand it over. Staff hear about it
 * too, and decide if the owner doesn't.
 */
export async function claimListing(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!.id;
        const listing = await prisma.directoryListing.findUnique({
            where: { id: req.params.id },
            select: { id: true, name: true, type: true, status: true, ownerId: true, memberUserId: true },
        });
        if (!listing || listing.status !== 'active') { res.status(404).json({ error: 'Listing not found' }); return; }
        if (listing.ownerId === me) { res.status(400).json({ error: 'This listing is already yours', reason: 'already_owner' }); return; }
        // Blocked either way: the listing isn't there for them (getListing).
        for (const other of [listing.ownerId, listing.memberUserId]) {
            if (other && other !== me && await blockedEitherWay(me, other)) { res.status(404).json({ error: 'Listing not found' }); return; }
        }

        const open = await prisma.listingTransfer.findFirst({
            where: { listingId: listing.id, toUserId: me, status: 'pending' },
            include: { fromUser: personSelect, toUser: personSelect },
        });
        if (open) { res.json(open); return; }

        const transfer = await prisma.listingTransfer.create({
            data: {
                listingId: listing.id, fromUserId: listing.ownerId, toUserId: me,
                kind: 'claim', message: (req.body.message || '').trim(),
            },
            include: { fromUser: personSelect, toUser: personSelect },
        });

        const name = await nameOf(me);
        const data = { link: listingLink(listing), listingId: listing.id, transferId: transfer.id, actorId: me };
        await createNotification({
            userId: listing.ownerId,
            type: 'SYSTEM',
            title: `${name} says they run ${listing.name}`,
            body: 'Open the listing to hand it over to them, or say no.',
            data,
        });
        // Staff hear about one member's request for a listing once an hour: a
        // claim → cancel → claim loop must not page every moderator each time.
        // Someone else's request for it is news. The admin queue shows them all.
        const staffKey = `staff-notify:${listing.id}:${me}`;
        if (!(await cache.get(staffKey))) {
            await cache.set(staffKey, '1', 3600);
            for (const id of await staffIds([me, listing.ownerId])) {
                await createNotification({
                    userId: id,
                    type: 'SYSTEM',
                    title: `Ownership request: ${listing.name}`,
                    body: `${name} asked to take over this listing. Its owner has been asked first.`,
                    data,
                });
            }
        }

        res.status(201).json(transfer);
    } catch (error) {
        console.error('Claim directory listing error:', error);
        res.status(500).json({ error: 'Failed to send the request' });
    }
}

/**
 * POST /directory/:id/transfer { toUserId, message? }
 * The owner offers the listing to the member who runs it, who accepts it.
 * If that member already asked for it, it moves at once.
 */
export async function offerListing(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!.id;
        const { toUserId } = req.body;
        const listing = await prisma.directoryListing.findUnique({
            where: { id: req.params.id },
            select: { id: true, name: true, type: true, ownerId: true, memberUserId: true, isOfficial: true },
        });
        if (!listing) { res.status(404).json({ error: 'Listing not found' }); return; }
        // Not once staff linked the member who runs it: it's theirs to answer for.
        if (listing.ownerId !== me || (listing.memberUserId && listing.memberUserId !== me)) {
            res.status(403).json({ error: 'Only the listing\'s owner can hand it over' }); return;
        }
        if (await adminsOnlyListing(listing, req)) { res.status(403).json(ADMINS_ONLY); return; }
        if (toUserId === me) { res.status(400).json({ error: 'This listing is already yours', reason: 'already_owner' }); return; }
        if (!(await activeMember(toUserId))) { res.status(400).json({ error: 'Member not found', reason: 'no_member' }); return; }
        if (await blockedEitherWay(me, toUserId)) { res.status(403).json({ error: 'You can\'t hand it to this member', reason: 'blocked' }); return; }

        const myName = await nameOf(me);
        const asked = await prisma.listingTransfer.findFirst({
            where: { listingId: listing.id, toUserId, kind: 'claim', status: 'pending' },
        });
        if (asked) {
            await moveListing(listing.id, toUserId, me, listing.ownerId, asked.id);
            await createNotification({
                userId: toUserId,
                type: 'SYSTEM',
                title: `${listing.name} is yours now`,
                body: `${myName} handed it over. You can edit it now.`,
                data: { link: listingLink(listing), listingId: listing.id, actorId: me },
            });
            res.json({ moved: true, ownerId: toUserId });
            return;
        }

        const now = new Date();
        await prisma.listingTransfer.updateMany({
            where: { listingId: listing.id, kind: 'offer', status: 'pending' },
            data: { status: 'cancelled', decidedById: me, decidedAt: now },
        });
        const transfer = await prisma.listingTransfer.create({
            data: {
                listingId: listing.id, fromUserId: me, toUserId,
                kind: 'offer', message: (req.body.message || '').trim(),
            },
            include: { fromUser: personSelect, toUser: personSelect },
        });
        await createNotification({
            userId: toUserId,
            type: 'SYSTEM',
            title: `${myName} wants to hand ${listing.name} over to you`,
            body: 'Open the listing to accept it, or say no.',
            data: { link: listingLink(listing), listingId: listing.id, transferId: transfer.id, actorId: me },
        });

        res.status(201).json(transfer);
    } catch (error: any) {
        if (error?.statusCode) { res.status(error.statusCode).json({ error: error.message, reason: error.reason }); return; }
        console.error('Offer directory listing error:', error);
        res.status(500).json({ error: 'Failed to hand the listing over' });
    }
}

/** A pending request and its listing, or an answer already sent. */
async function openTransfer(req: Request, res: Response) {
    const transfer = await prisma.listingTransfer.findUnique({
        where: { id: req.params.transferId },
        include: { listing: { select: { id: true, name: true, type: true, ownerId: true, memberUserId: true, isOfficial: true } } },
    });
    if (!transfer) { res.status(404).json({ error: 'Request not found' }); return null; }
    if (transfer.status !== 'pending') {
        res.status(409).json({ error: 'This request was already answered', reason: 'answered', status: transfer.status });
        return null;
    }
    // The listing changed hands since: the request no longer applies.
    if (transfer.listing.ownerId !== transfer.fromUserId) {
        await prisma.listingTransfer.update({
            where: { id: transfer.id },
            data: { status: 'cancelled', decidedAt: new Date() },
        });
        res.status(409).json({ error: 'This listing has a new owner since', reason: 'stale' });
        return null;
    }
    return transfer;
}

/**
 * POST /directory/transfers/:transferId/accept
 * A claim: the owner, or staff, hand the listing over. An offer: the member
 * it's for takes it.
 */
export async function acceptTransfer(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!.id;
        const transfer = await openTransfer(req, res);
        if (!transfer) return;
        const { listing } = transfer;
        const byOwner = transfer.kind === 'claim' && transfer.fromUserId === me;
        const byStaff = transfer.kind === 'claim' && !byOwner && isStaff(req);
        const byRecipient = transfer.kind === 'offer' && transfer.toUserId === me;
        if (!byOwner && !byStaff && !byRecipient) { res.status(403).json({ error: 'Not your request to answer' }); return; }
        if (byStaff && moderatorsOwn(req.user, listing.ownerId, listing.memberUserId, transfer.toUserId)) { res.status(403).json({ error: 'Another moderator or an admin has to decide on your own listing', reason: 'own_listing' }); return; }
        if (!byRecipient && await adminsOnlyListing(listing, req)) { res.status(403).json(ADMINS_ONLY); return; }
        if (!(await activeMember(transfer.toUserId))) { res.status(400).json({ error: 'Member not found', reason: 'no_member' }); return; }

        await moveListing(listing.id, transfer.toUserId, me, listing.ownerId, transfer.id);

        const data = { link: listingLink(listing), listingId: listing.id, actorId: me };
        if (byRecipient) {
            await createNotification({
                userId: transfer.fromUserId,
                type: 'SYSTEM',
                title: `${await nameOf(me)} took over ${listing.name}`,
                body: 'The listing is theirs now.',
                data,
            });
        } else {
            await createNotification({
                userId: transfer.toUserId,
                type: 'SYSTEM',
                title: `${listing.name} is yours now`,
                body: byStaff ? 'BIES staff handed it over to you. You can edit it now.' : `${await nameOf(me)} handed it over. You can edit it now.`,
                data,
            });
            if (byStaff) {
                await createNotification({
                    userId: transfer.fromUserId,
                    type: 'SYSTEM',
                    title: `${listing.name} has a new owner`,
                    body: `BIES staff handed it over to ${await nameOf(transfer.toUserId)}, who runs it.`,
                    data: { link: listingLink(listing), listingId: listing.id },
                });
                await prisma.auditLog.create({
                    data: {
                        userId: me,
                        action: 'DIRECTORY_LISTING_TRANSFERRED',
                        resource: `directory:${listing.id}`,
                        metadata: JSON.stringify({ listingName: listing.name, from: transfer.fromUserId, to: transfer.toUserId, transferId: transfer.id }),
                    },
                });
            }
        }

        res.json({ moved: true, ownerId: transfer.toUserId });
    } catch (error: any) {
        if (error?.statusCode) { res.status(error.statusCode).json({ error: error.message, reason: error.reason }); return; }
        console.error('Accept listing transfer error:', error);
        res.status(500).json({ error: 'Failed to hand the listing over' });
    }
}

/**
 * POST /directory/transfers/:transferId/decline
 * An offer: the member it's for says no, and that's the end of it. A claim:
 * staff close it; the owner saying no leaves it open for staff to decide.
 */
export async function declineTransfer(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!.id;
        const transfer = await openTransfer(req, res);
        if (!transfer) return;
        const { listing } = transfer;
        const data = { link: listingLink(listing), listingId: listing.id };

        if (transfer.kind === 'offer') {
            if (transfer.toUserId !== me) { res.status(403).json({ error: 'Not your request to answer' }); return; }
            await prisma.listingTransfer.update({
                where: { id: transfer.id },
                data: { status: 'declined', decidedById: me, decidedAt: new Date() },
            });
            await createNotification({
                userId: transfer.fromUserId,
                type: 'SYSTEM',
                title: `${await nameOf(me)} said no to ${listing.name}`,
                body: 'The listing stays yours.',
                data: { ...data, actorId: me },
            });
            res.json({ status: 'declined' });
            return;
        }

        // A claim. Staff decide it for good.
        if (isStaff(req) && transfer.fromUserId !== me) {
            await prisma.listingTransfer.update({
                where: { id: transfer.id },
                data: { status: 'declined', decidedById: me, decidedAt: new Date() },
            });
            await createNotification({
                userId: transfer.toUserId,
                type: 'SYSTEM',
                title: `Your request for ${listing.name} was declined`,
                body: 'BIES staff looked into it and the listing stays with its owner.',
                data,
            });
            res.json({ status: 'declined' });
            return;
        }
        if (transfer.fromUserId !== me) { res.status(403).json({ error: 'Not your request to answer' }); return; }

        // The owner says no: staff decide.
        await prisma.listingTransfer.update({ where: { id: transfer.id }, data: { ownerDeclinedAt: new Date() } });
        const staffKey = `staff-notify:${listing.id}:${transfer.toUserId}:ownerdeclined`;
        if (!(await cache.get(staffKey))) {
            await cache.set(staffKey, '1', 3600);
            for (const id of await staffIds([transfer.fromUserId, transfer.toUserId])) {
                await createNotification({
                    userId: id,
                    type: 'SYSTEM',
                    title: `Ownership request needs you: ${listing.name}`,
                    body: `The listing's owner said no to ${await nameOf(transfer.toUserId)}'s request.`,
                    data: { ...data, transferId: transfer.id },
                });
            }
        }
        res.json({ status: 'pending', ownerDeclined: true });
    } catch (error) {
        console.error('Decline listing transfer error:', error);
        res.status(500).json({ error: 'Failed to answer the request' });
    }
}

/**
 * POST /directory/transfers/:transferId/cancel
 * Whoever asked takes it back: the claimant, or the owner who offered.
 */
export async function cancelTransfer(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!.id;
        const transfer = await prisma.listingTransfer.findUnique({ where: { id: req.params.transferId } });
        if (!transfer) { res.status(404).json({ error: 'Request not found' }); return; }
        const asker = transfer.kind === 'claim' ? transfer.toUserId : transfer.fromUserId;
        if (asker !== me) { res.status(403).json({ error: 'Not your request' }); return; }
        if (transfer.status === 'pending') {
            await prisma.listingTransfer.update({
                where: { id: transfer.id },
                data: { status: 'cancelled', decidedById: me, decidedAt: new Date() },
            });
        }
        res.json({ status: 'cancelled' });
    } catch (error) {
        console.error('Cancel listing transfer error:', error);
        res.status(500).json({ error: 'Failed to cancel the request' });
    }
}

/**
 * GET /admin/directory/transfers
 * Open ownership requests, oldest first: the ones staff may need to decide.
 */
export async function listOpenTransfers(_req: Request, res: Response): Promise<void> {
    try {
        const transfers = await prisma.listingTransfer.findMany({
            where: { status: 'pending', kind: 'claim' },
            orderBy: { createdAt: 'asc' },
            include: {
                listing: { select: { id: true, name: true, type: true } },
                fromUser: personSelect,
                toUser: personSelect,
            },
        });
        res.json({ data: transfers });
    } catch (error) {
        console.error('List listing transfers error:', error);
        res.status(500).json({ error: 'Failed to list ownership requests' });
    }
}

/**
 * POST /admin/directory/:id/owner { userId }
 * Staff move a listing to the member who runs it, at once.
 */
export async function staffMoveListing(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!.id;
        const { userId } = req.body;
        const listing = await prisma.directoryListing.findUnique({
            where: { id: req.params.id },
            select: { id: true, name: true, type: true, ownerId: true, memberUserId: true, isOfficial: true },
        });
        if (!listing) { res.status(404).json({ error: 'Listing not found' }); return; }
        if (moderatorsOwn(req.user, listing.ownerId, listing.memberUserId, userId)) { res.status(403).json({ error: 'Another moderator or an admin has to decide on your own listing', reason: 'own_listing' }); return; }
        if (await adminsOnlyListing(listing, req)) { res.status(403).json(ADMINS_ONLY); return; }
        if (listing.ownerId === userId) { res.status(400).json({ error: 'They already own it', reason: 'already_owner' }); return; }
        if (!(await activeMember(userId))) { res.status(400).json({ error: 'Member not found', reason: 'no_member' }); return; }

        const record = await prisma.listingTransfer.create({
            data: { listingId: listing.id, fromUserId: listing.ownerId, toUserId: userId, kind: 'staff' },
        });
        await moveListing(listing.id, userId, me, listing.ownerId, record.id);

        const data = { link: listingLink(listing), listingId: listing.id };
        await createNotification({
            userId,
            type: 'SYSTEM',
            title: `${listing.name} is yours now`,
            body: 'BIES staff handed it over to you. You can edit it now.',
            data,
        });
        await createNotification({
            userId: listing.ownerId,
            type: 'SYSTEM',
            title: `${listing.name} has a new owner`,
            body: `BIES staff handed it over to ${await nameOf(userId)}, who runs it.`,
            data,
        });
        await prisma.auditLog.create({
            data: {
                userId: me,
                action: 'DIRECTORY_LISTING_TRANSFERRED',
                resource: `directory:${listing.id}`,
                metadata: JSON.stringify({ listingName: listing.name, from: listing.ownerId, to: userId, transferId: record.id }),
            },
        });

        res.json({ moved: true, ownerId: userId });
    } catch (error: any) {
        if (error?.statusCode) { res.status(error.statusCode).json({ error: error.message, reason: error.reason }); return; }
        console.error('Staff move directory listing error:', error);
        res.status(500).json({ error: 'Failed to move the listing' });
    }
}
