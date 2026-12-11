import { NextFunction, Request, Response } from 'express';
import prisma from '../lib/prisma';
import { DINING_CATEGORIES, HEALTH_CATEGORIES, sectionOn, sectionsOff } from '../services/directorySections';
import { cache } from '../services/redis.service';
import { satlantisAccess } from '../services/satlantisMemberships';
import { recomputeListingScore, TRUSTED_THRESHOLD } from '../services/directoryReputation.service';
import { publishDirectoryListing } from '../services/nostr.service';
import { blockedEitherWay, blockedIds, hasBlocked, hiddenFromIds } from '../services/moderation.service';
import { transfersFor } from './listingTransfer.controller';
import { z } from 'zod';
import { discardUploads } from '../services/uploads.service';
import { nestedProfileForViewer, privacyOf } from '../services/profilePrivacy';
import { alphabetical, inIdOrder, inOrder, missingLast, newestFirst, pageIds, priceLevel } from '../utils/listOrder';
import { nameSimilarity, SIMILAR } from '../utils/similarNames';
import { coverFrameSchema, frameNewCover } from '../utils/coverFrame';
import { ADDED_AS_STAFF, runByWhere, runnerId, worksAtWhere } from './listingTeam.controller';

// ─── Validation ───────────────────────────────────────────────────────────────

// Digits and what people write between them, several numbers too ("7000-0000 / 2222-3333").
const phoneRegex = /^[+0-9\s()\-/,.]*$/;

/**
 * Kinds of business in BIES Trusted (labels: directory.categories.* in the
 * app). The health kinds after "other" are the Health section's
 * (directorySections.ts), with "health" itself.
 */
export const DIRECTORY_CATEGORIES = [
    'restaurant', 'cafe', 'bar', 'food', 'home', 'construction', 'legal', 'finance', 'real-estate', 'health', 'beauty',
    'auto', 'tech', 'education', 'travel', 'transport', 'shopping', 'professional', 'other',
    'doctor', 'dentist', 'hospital', 'clinic', 'chiropractor', 'physiotherapy', 'mental-health', 'pharmacy',
    'laboratory', 'eye-care', 'fitness', 'spa',
] as const;

/** A downvote must say why, in at least this many characters. */
export const DOWNVOTE_REASON_MIN = 20;

/** A link to the place on a map app (Google, Apple, Waze, OpenStreetMap), for Directions. */
const MAPS_URL = /^https:\/\/((www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+\/|maps\.app\.goo\.gl\/|goo\.gl\/maps|maps\.apple\.com\/|(www\.)?waze\.com\/|(www\.)?openstreetmap\.org\/)/i;

export const createDirectoryListingSchema = z.object({
    type: z.enum(['FARM', 'PROVIDER']),
    name: z.string().min(1).max(120),
    category: z.enum(DIRECTORY_CATEGORIES).optional().or(z.literal('')),
    hours: z.string().max(200).optional(),
    // The business's own listing: the member adding it runs it or works there.
    isOwnBusiness: z.boolean().optional(),
    // "STAFF": the member adding it works there (with isOwnBusiness), so
    // they go on its team rather than run it. "": they run it, or recommend it.
    addedAs: z.enum(['', ADDED_AS_STAFF]).optional(),
    // Create only: the member's own review, their vouch. Not a listing column.
    review: z.string().max(1000).optional(),
    // Create only: the member saw the listings with a name like this one
    // ("Did you mean…?") and says it's a different place. Not a column.
    notADuplicate: z.boolean().optional(),
    about: z.string().max(5000).optional(),
    photo: z.string().max(500).optional().or(z.literal('')),
    coverFrame: coverFrameSchema.optional(),
    // The cover's square in lists, chosen with the banner (src/components/PhotoCrops.jsx).
    thumbFrame: coverFrameSchema.optional(),
    logo: z.string().max(500).optional().or(z.literal('')),
    photos: z.array(z.string().max(500)).max(10).optional(),
    location: z.string().max(200).optional(),
    phone: z.string().max(30).regex(phoneRegex).optional().or(z.literal('')),
    whatsapp: z.string().max(30).regex(phoneRegex).optional().or(z.literal('')),
    email: z.string().email().max(254).optional().or(z.literal('')),
    // http(s) only — never allow javascript:/data: etc. to be stored as a link
    website: z.string().url().max(300).regex(/^https?:\/\//i).optional().or(z.literal('')),
    instagram: z.string().max(100).optional().or(z.literal('')),
    languages: z.array(z.string().max(20)).max(20).optional(),
    btcAccepted: z.boolean().optional(),
    products: z.array(z.object({
        label: z.string().min(1).max(60),
        icon: z.string().max(30).optional(),
    })).max(20).optional(),
    practices: z.array(z.enum(['regenerative', 'rotational-grazing', 'no-gmo-feed', 'animal-welfare'])).max(10).optional(),
    skills: z.array(z.string().max(60)).max(20).optional(),
    bestFor: z.string().max(200).optional(),
    pricing: z.string().max(200).optional(),
    comment: z.string().max(500).optional(),
    mapUrl: z.string().max(500).regex(MAPS_URL, 'Use a Google Maps, Apple Maps, Waze or OpenStreetMap link').optional().or(z.literal('')),
    memberUserId: z.string().max(64).optional().or(z.literal('')),
});

export const updateDirectoryListingSchema = createDirectoryListingSchema.omit({ review: true, notADuplicate: true }).partial();

/** A member's review: a vouch (1) or a downvote (-1), which needs a reason. */
export const endorseSchema = z.object({
    vote: z.union([z.literal(1), z.literal(-1)]).default(1),
    comment: z.string().max(1000).optional(),
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Fields writable by owners — never status/isFeatured/baseScore/reputationScore/
// the vote counts/isCertified/nostrListingEventId (admin- or system-controlled).
// memberUserId only by staff: a linked member's key signs the listing's Nostr
// event, so members can't link someone else (STAFF_FIELDS).
const ALLOWED_FIELDS = [
    'type', 'name', 'category', 'hours', 'isOwnBusiness', 'addedAs', 'about', 'photo', 'coverFrame', 'thumbFrame', 'logo', 'photos', 'location',
    'phone', 'whatsapp', 'email', 'website', 'instagram', 'languages',
    'btcAccepted', 'products', 'practices', 'skills', 'bestFor',
    'pricing', 'comment', 'mapUrl',
];
const STAFF_FIELDS = ['memberUserId'];

const isStaff = (req: Request) => !!req.user && (req.user.isAdmin || req.user.role === 'MOD');

const JSON_ARRAY_FIELDS = ['photos', 'languages', 'products', 'practices', 'skills'] as const;

// Not their role: who is staff isn't for every member to read.
const ownerSelect = {
    select: {
        id: true, nostrPubkey: true,
        profile: { select: { name: true, avatar: true } },
    },
};

// Detail-page memberUser include — adds the lightning fields the frontend
// ZapButton passes as lud16/bolt12Offer (same shape Discover's cards use).
const memberUserSelect = {
    select: {
        id: true, nostrPubkey: true,
        profile: { select: { name: true, avatar: true, lightningAddress: true, bolt12Offer: true, privacy: true, hiddenSections: true } },
    },
};

/**
 * The member a listing belongs to: its linked member when staff entered it
 * for them, otherwise whoever created it. Blocks and reports go by this.
 */
/** A where clause: the member who runs the listing (listingMember) isn't suspended or deleted. */
const ACTIVE = { isBanned: false, deletedAt: null };
const ACTIVE_MEMBER_RUNS_IT = { OR: [{ memberUserId: null, owner: ACTIVE }, { memberUser: ACTIVE }] };

export function listingMember(listing: { ownerId: string; memberUserId: string | null }): string {
    return listing.memberUserId ?? listing.ownerId;
}

function parseListing(listing: any): any {
    const linkedOwner = listing.memberUser || (listing.isOwnBusiness && listing.addedAs !== ADDED_AS_STAFF ? listing.owner : null);
    return {
        ...listing,
        verifiedOwner: !!linkedOwner?.nostrPubkey && satlantisAccess(linkedOwner.nostrPubkey, Date.now()),
        photos: JSON.parse(listing.photos || '[]'),
        languages: JSON.parse(listing.languages || '[]'),
        products: JSON.parse(listing.products || '[]'),
        practices: JSON.parse(listing.practices || '[]'),
        skills: JSON.parse(listing.skills || '[]'),
    };
}

function pickAllowedFields(body: any, staff: boolean): any {
    const data: any = {};
    for (const field of staff ? [...ALLOWED_FIELDS, ...STAFF_FIELDS] : ALLOWED_FIELDS) {
        if (body[field] !== undefined) data[field] = body[field];
    }
    for (const field of JSON_ARRAY_FIELDS) {
        if (data[field]) data[field] = JSON.stringify(data[field]);
    }
    return data;
}

/**
 * Mirror a live listing to the BIES relay as a NIP-99 classified (replaceable
 * kind:30402 keyed by d-tag = listing id), signed by the owner's key, or by
 * the linked member's when they are the one editing it: never someone else's
 * key for another member's words. Doesn't wait; members who sign on their
 * own device mirror from the app instead.
 */
export function mirrorToNostr(listing: any, editorId?: string): void {
    if (listing.status !== 'active') return;
    const signer = listing.memberUserId && editorId === listing.memberUserId ? listing.memberUserId : listing.ownerId;
    publishDirectoryListing(signer, listing)
        .then(async (eventId) => {
            if (eventId) {
                await prisma.directoryListing.update({
                    where: { id: listing.id },
                    data: { nostrListingEventId: eventId },
                });
            }
        })
        .catch((err) => console.error('[Nostr] Directory listing sync failed:', err));
}

// ─── Controllers ─────────────────────────────────────────────────────────────

// The directory's orders (?sort=). Each ends with the id, so listings that tie
// keep one order from page to page (none shown twice, none skipped).
const DIRECTORY_ORDERS: Record<string, any> = {
    newest: [{ createdAt: 'desc' }, { id: 'asc' }],
    // Top rated: the BIES Trust Score, then the most vouches.
    score: [{ reputationScore: 'desc' }, { vouchCount: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
    // Most recommended: the most members vouching.
    vouches: [{ vouchCount: 'desc' }, { reputationScore: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
};
// A–Z and price, sorted in code (utils/listOrder.ts); at the same price, the top rated first.
type ListingSortKeys = { id: string; name: string; pricing: string; reputationScore: number; vouchCount: number; createdAt: Date };
const newestListing = newestFirst<ListingSortKeys>((l) => l.createdAt);
const topRated = (a: ListingSortKeys, b: ListingSortKeys) =>
    b.reputationScore - a.reputationScore || b.vouchCount - a.vouchCount || newestListing(a, b);
const DIRECTORY_ORDERS_IN_CODE: Record<string, (a: ListingSortKeys, b: ListingSortKeys) => number> = {
    name: inOrder(alphabetical((l) => l.name)),
    'price-low': inOrder(missingLast((l) => priceLevel(l.pricing), 1), topRated),
    'price-high': inOrder(missingLast((l) => priceLevel(l.pricing), -1), topRated),
};

/**
 * Whether `userId` answers for a listing, and so deletes it: the member staff
 * linked to it, or else the member who added it. Once staff link the member
 * who runs it, whoever added it can still edit its details, not delete it.
 */
export function answersFor(listing: { ownerId: string; memberUserId: string | null }, userId: string): boolean {
    return (listing.memberUserId ?? listing.ownerId) === userId;
}

/**
 * Whether the viewer may see which businesses `userId` runs and works at
 * ("Runs" and "Works at" on their profile), as they may see that profile's
 * details (services/profilePrivacy.ts): members only; not a member blocked
 * either way, suspended or deleted; and, when their Settings → Privacy →
 * Details is "Only me", the member themselves alone.
 */
async function showsWorkOf(req: Request, userId: string): Promise<boolean> {
    if (!req.user) return false;
    if (req.user.id === userId) return true;
    const member = await prisma.user.findUnique({
        where: { id: userId },
        select: { isBanned: true, deletedAt: true, profile: { select: { privacy: true } } },
    });
    if (!member || member.isBanned || member.deletedAt) return false;
    if ((await hiddenFromIds(req.user.id, { staff: isStaff(req) })).includes(userId)) return false;
    return privacyOf(member.profile?.privacy).details !== 'ONLY_ME';
}

/**
 * GET /directory
 * List directory listings with filtering, sorting (?sort=newest|score|vouches|
 * name|price-low|price-high), and pagination.
 * Public scope: active + published. Owners see all statuses of their own.
 * ?runBy= and ?worksAt=: the live ones a member runs, and the ones they say
 * they work at ("Runs" and "Works at" on their profile), to viewers who can
 * see that profile's details (showsWorkOf).
 */
// Which directory section a listing belongs to, for its feature switch:
// services/directorySections.ts.

/**
 * For the routes on one listing (/directory/:id/...): a listing in a
 * switched-off section isn't there, but for admins. After `authenticate`.
 */
export async function listingSectionOpen(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        if (!req.user?.isAdmin) {
            const listing = await prisma.directoryListing.findUnique({ where: { id: req.params.id }, select: { type: true, category: true } });
            if (listing && !(await sectionOn(listing))) {
                res.status(404).json({ error: 'Listing not found' });
                return;
            }
        }
        next();
    } catch (error) {
        console.error('Directory section check error:', error);
        res.status(503).json({ error: 'Please try again in a moment' });
    }
}

export async function listListings(req: Request, res: Response): Promise<void> {
    try {
        const {
            type, search, certified, btc, language, ownerId, category, saved, runBy, worksAt,
            page = '1', limit = '20',
            sort = 'newest',
        } = req.query;

        // Pages of up to 50; page N starts after N-1 of them.
        const take = Math.min(Math.max(parseInt(String(limit), 10) || 20, 1), 50);
        const pageNumber = Math.max(parseInt(String(page), 10) || 1, 1);
        const skip = (pageNumber - 1) * take;
        const reply = (listings: any[], total: number) => res.json({
            data: listings.map(parseListing),
            trustedThreshold: TRUSTED_THRESHOLD,
            pagination: { page: pageNumber, limit: take, total, totalPages: Math.ceil(total / take) },
        });

        const where: any = { status: 'active', isPublished: true };
        const and: any[] = [];

        const runner = typeof runBy === 'string' && runBy ? runBy : null;
        const worker = typeof worksAt === 'string' && worksAt ? worksAt : null;
        for (const member of new Set([runner, worker].filter((id): id is string => !!id))) {
            if (!(await showsWorkOf(req, member))) { reply([], 0); return; }
        }
        if (runner) and.push({ OR: runByWhere(runner) });
        if (worker) and.push(worksAtWhere(worker));

        if (type && typeof type === 'string') where.type = type.toUpperCase();
        if (ownerId && typeof ownerId === 'string') {
            // Someone else's listings say which businesses they run: only to
            // whoever may see their profile's details, like ?runBy=.
            if (ownerId !== req.user?.id && !(await showsWorkOf(req, ownerId))) { reply([], 0); return; }
            where.ownerId = ownerId;
            // When viewing own listings, show all statuses
            if (req.user && req.user.id === ownerId) {
                delete where.isPublished;
                delete where.status;
            }
        }
        if (certified === 'true') where.isCertified = true;
        // The viewer's saved listings (signed out: none).
        if (saved === 'true') where.saves = { some: { userId: req.user?.id ?? '' } };
        // Sections switched off (Services, Dining, Health, Farms) aren't listed.
        and.push(...(await sectionsOff()));
        // A client from before Health (index.ts) has its places in Services.
        const ownSection = res.locals.legacyHealth ? DINING_CATEGORIES : [...DINING_CATEGORIES, ...HEALTH_CATEGORIES];
        if (req.query.section === 'dining') and.push({ category: { in: DINING_CATEGORIES } });
        if (req.query.section === 'health') and.push({ category: { in: HEALTH_CATEGORIES } });
        if (req.query.section === 'services') and.push({ category: { notIn: ownSection } });
        if (category && typeof category === 'string') {
            // Older clients' "food" still means every place to eat, and their
            // "health" every health place (index.ts).
            where.category = category === 'food' && res.locals.legacyCategories ? { in: ['food', ...DINING_CATEGORIES] }
                : category === 'health' && res.locals.legacyHealth ? { in: HEALTH_CATEGORIES } : category;
        }
        if (btc === 'true') where.btcAccepted = true;
        if (language && typeof language === 'string') {
            where.languages = { contains: language };
        }
        if (search && typeof search === 'string') {
            where.OR = [
                { name: { contains: search } },
                { about: { contains: search } },
                { location: { contains: search } },
                { products: { contains: search } },
                { skills: { contains: search } },
            ];
        }
        // Not while the member who runs it is suspended or deleted (their own list aside).
        if (!(req.user && where.ownerId === req.user.id)) and.push(ACTIVE_MEMBER_RUNS_IT);
        if (and.length) where.AND = and;

        const include = {
            owner: ownerSelect,
            memberUser: ownerSelect,
            _count: { select: { endorsements: true } },
        };
        const inCode = typeof sort === 'string' ? DIRECTORY_ORDERS_IN_CODE[sort] : undefined;
        let listings: any[];
        let total: number;
        if (inCode) {
            const keys = await prisma.directoryListing.findMany({
                where,
                select: { id: true, name: true, pricing: true, reputationScore: true, vouchCount: true, createdAt: true },
            });
            const ids = pageIds(keys, inCode, skip, take);
            listings = inIdOrder(ids, await prisma.directoryListing.findMany({ where: { id: { in: ids } }, include }));
            total = keys.length;
        } else {
            const orderBy = (typeof sort === 'string' && DIRECTORY_ORDERS[sort]) || DIRECTORY_ORDERS.newest;
            [listings, total] = await Promise.all([
                prisma.directoryListing.findMany({ where, include, skip, take, orderBy }),
                prisma.directoryListing.count({ where }),
            ]);
        }

        // Listings run by a member the viewer blocked, or who blocked the
        // viewer, are left out.
        const hidden = new Set(await hiddenFromIds(req.user?.id, { staff: isStaff(req) }));
        const visible = hidden.size ? listings.filter((l) => !hidden.has(listingMember(l))) : listings;

        reply(visible, total);
    } catch (error) {
        console.error('List directory listings error:', error);
        res.status(500).json({ error: 'Failed to list directory listings' });
    }
}

/**
 * The live listings, farms and businesses both, whose names are probably the
 * same place as `name` (utils/similarNames.ts), most alike first: what a
 * member adding a listing is asked about ("Did you mean…?"). Not those the
 * viewer can't see (blocked either way, or run by a suspended member).
 */
async function similarListings(name: unknown, req: Request) {
    if (typeof name !== 'string' || name.trim().length < 3) return [];
    // A name's first 60 letters say which place it is; comparing more words
    // costs more than the square of their number (similarNames.ts).
    const typed = name.trim().slice(0, 60);
    const listings = await prisma.directoryListing.findMany({
        where: { status: 'active', isPublished: true, AND: [ACTIVE_MEMBER_RUNS_IT, ...(await sectionsOff())] },
        select: { id: true, name: true, type: true, location: true, photo: true, coverFrame: true, ownerId: true, memberUserId: true },
    });
    const hidden = new Set(await hiddenFromIds(req.user?.id, { staff: isStaff(req) }));
    return listings
        .filter((l) => !hidden.has(listingMember(l)))
        .map((l) => ({ listing: l, score: nameSimilarity(typed, l.name) }))
        .filter(({ score }) => score >= SIMILAR)
        .sort((a, b) => b.score - a.score || a.listing.name.localeCompare(b.listing.name))
        .slice(0, 5)
        .map(({ listing: { id, name: listingName, type, location, photo, coverFrame } }) => ({ id, name: listingName, type, location, photo, coverFrame }));
}

/**
 * GET /directory/similar?name=
 * Listings already on BIES with a name like this one, for "Did you mean…?"
 * while a member types the name of the one they're adding.
 */
export async function listSimilar(req: Request, res: Response): Promise<void> {
    try {
        res.json({ data: await similarListings(req.query.name, req) });
    } catch (error) {
        console.error('Similar directory listings error:', error);
        res.status(500).json({ error: 'Failed to look for similar listings' });
    }
}

/**
 * GET /directory/recommended-by/:userId
 * The businesses and farms a member recommends (vouched for), their newest
 * recommendation first: the Recommendations on their profile. Members only,
 * as reviews are; nothing for a member blocked either way, suspended or
 * deleted. The listings follow the directory's rules: live, and not run by a
 * member who is suspended, deleted or blocked either way.
 */
export async function listRecommendedBy(req: Request, res: Response): Promise<void> {
    try {
        const { userId } = req.params;
        const page = Math.max(parseInt(String(req.query.page ?? '1'), 10) || 1, 1);
        const take = Math.min(Math.max(parseInt(String(req.query.limit ?? '20'), 10) || 20, 1), 50);
        const reply = (data: any[], total: number) => res.json({
            data,
            trustedThreshold: TRUSTED_THRESHOLD,
            pagination: { page, limit: take, total, totalPages: Math.ceil(total / take) },
        });

        const hidden = new Set(await hiddenFromIds(req.user!.id, { staff: isStaff(req) }));
        const recommender = await prisma.user.findUnique({ where: { id: userId }, select: { isBanned: true, deletedAt: true } });
        if (!recommender || recommender.isBanned || recommender.deletedAt || hidden.has(userId)) {
            reply([], 0);
            return;
        }

        const where = {
            userId,
            vote: 1,
            // Not in a section that's switched off (Services, Dining, Farms).
            listing: { status: 'active', isPublished: true, AND: [ACTIVE_MEMBER_RUNS_IT, ...(await sectionsOff())] },
        };
        const [rows, total] = await Promise.all([
            prisma.directoryEndorsement.findMany({
                where,
                include: {
                    listing: {
                        include: { owner: ownerSelect, memberUser: ownerSelect, _count: { select: { endorsements: true } } },
                    },
                },
                orderBy: { createdAt: 'desc' },
                skip: (page - 1) * take,
                take,
            }),
            prisma.directoryEndorsement.count({ where }),
        ]);

        const visible = rows.filter((r) => !hidden.has(listingMember(r.listing)));
        reply(visible.map((r) => ({ ...parseListing(r.listing), recommendedAt: r.createdAt })), total);
    } catch (error) {
        console.error('List recommended listings error:', error);
        res.status(500).json({ error: 'Failed to list recommendations' });
    }
}

/**
 * GET /directory/:id
 * Get a single listing. Non-active/unpublished listings are only visible
 * to the owner or an admin.
 */
export async function getListing(req: Request, res: Response): Promise<void> {
    try {
        const listing = await prisma.directoryListing.findUnique({
            where: { id: req.params.id },
            include: {
                owner: ownerSelect,
                memberUser: memberUserSelect,
                endorsements: {
                    // None by suspended or deleted members.
                    where: { user: ACTIVE },
                    orderBy: { createdAt: 'desc' },
                    include: { user: ownerSelect },
                },
                team: {
                    where: { user: ACTIVE },
                    orderBy: { createdAt: 'asc' },
                    select: { id: true, userId: true, createdAt: true, user: ownerSelect },
                },
                _count: { select: { endorsements: true } },
            },
        });

        if (!listing || (!req.user?.isAdmin && !(await sectionOn(listing)))) {
            res.status(404).json({ error: 'Listing not found' });
            return;
        }

        // Only allow owner/admin to view non-active or unpublished listings
        if (listing.status !== 'active' || !listing.isPublished) {
            const isOwner = req.user && listing.ownerId === req.user.id;
            const isAdmin = req.user && req.user.isAdmin;
            if (!isOwner && !isAdmin) {
                res.status(404).json({ error: 'Listing not found' });
                return;
            }
        }

        // While the member who runs it is suspended or deleted, it's gone
        // (to all but its owner and staff).
        const member = listingMember(listing);
        if (!isStaff(req) && listing.ownerId !== req.user?.id) {
            const runner = await prisma.user.findUnique({ where: { id: member }, select: { isBanned: true, deletedAt: true } });
            if (!runner || runner.isBanned || runner.deletedAt) {
                res.status(404).json({ error: 'Listing not found' });
                return;
            }
        }
        // A member the viewer blocked: their listing is gone for the viewer.
        if ((await blockedIds(req.user?.id)).includes(member)) {
            res.status(404).json({ error: 'You blocked the member who runs this listing', reason: 'blocked' });
            return;
        }
        // The member who runs it blocked the viewer: it isn't there for them.
        if (req.user && member && member !== req.user.id && !isStaff(req) && await hasBlocked(member, { id: req.user.id })) {
            res.status(404).json({ error: 'Listing not found' });
            return;
        }
        // Reviews are for members: signed out, only the counts; none by
        // members blocked either way.
        const hidden = new Set(await hiddenFromIds(req.user?.id, { staff: isStaff(req) }));
        const reviews = req.user ? listing.endorsements.filter((e) => !hidden.has(e.userId)) : [];
        // Its team, by name: for members too.
        const team = req.user ? listing.team.filter((m) => !hidden.has(m.userId)) : [];
        const savedByMe = req.user
            ? !!(await prisma.savedListing.findUnique({
                where: { userId_listingId: { userId: req.user.id, listingId: listing.id } },
                select: { id: true },
            }))
            : false;
        // Open ownership requests the viewer can see or answer.
        const transfers = await transfersFor(listing, req);
        // The linked member's Lightning details as their Settings → Privacy allows.
        const memberUser = nestedProfileForViewer(listing.memberUser, req.user?.id);
        const shown = { ...listing, memberUser, endorsements: reviews, team, trustedThreshold: TRUSTED_THRESHOLD, savedByMe, transfers };

        // Fire-and-forget view count, at most one per viewer per listing per
        // hour — a reload loop must not inflate the discovery signal.
        const viewerKey = req.user?.id ?? req.ip ?? 'anon';
        const viewKey = `dview:${listing.id}:${viewerKey}`;
        cache.get(viewKey).then((seen) => {
            if (seen) return;
            cache.set(viewKey, '1', 3600).catch(() => {});
            prisma.directoryListing.update({
                where: { id: listing.id },
                data: { viewCount: { increment: 1 } },
            }).catch(() => {});
        }).catch(() => {});

        res.json(parseListing(shown));
    } catch (error) {
        console.error('Get directory listing error:', error);
        res.status(500).json({ error: 'Failed to get directory listing' });
    }
}

/**
 * POST /directory
 * Create a listing. Allow-listed fields only. It goes live at once, and its
 * Trust Score tells members how far to trust it — unless
 * DIRECTORY_REQUIRE_APPROVAL holds members' listings for staff to approve.
 */
export async function createListing(req: Request, res: Response): Promise<void> {
    try {
        // Not into a section that's switched off (a farm while Farms is off).
        if (!req.user!.isAdmin && !(await sectionOn(req.body))) {
            res.status(404).json({ error: 'Feature disabled' });
            return;
        }
        // A name like one already on BIES: "Did you mean…?" first, unless the
        // member has said it's a different place.
        if (req.body.notADuplicate !== true) {
            const similar = await similarListings(req.body.name, req);
            if (similar.length) {
                res.status(409).json({ error: 'A listing with a name like this is already on BIES', reason: 'similar', similar });
                return;
            }
        }

        const data = pickAllowedFields(req.body, isStaff(req));
        if (data.memberUserId === '') delete data.memberUserId;
        if (data.addedAs === ADDED_AS_STAFF && !data.isOwnBusiness) {
            res.status(400).json({ error: 'Someone who works there adds it as the business\'s own listing', reason: 'staff_not_own' });
            return;
        }

        if (data.memberUserId) {
            const memberUser = await prisma.user.findUnique({
                where: { id: data.memberUserId },
                select: { id: true },
            });
            if (!memberUser) {
                res.status(400).json({ error: 'Linked member user not found' });
                return;
            }
        }

        const status = 'active';

        // A member recommending a business vouches for it with their review;
        // one adding their own business doesn't. One who works there goes on
        // its team, by their own doing, while nobody runs it (staff linking
        // the member who runs it leaves the team to that member).
        const me = req.user!.id;
        const listing = await prisma.directoryListing.create({
            data: {
                ...data, ownerId: me, status,
                ...(data.isOwnBusiness ? {} : {
                    endorsements: { create: { userId: me, vote: 1, comment: (req.body.review || '').trim() } },
                }),
                ...(data.addedAs === ADDED_AS_STAFF && !data.memberUserId
                    ? { team: { create: { userId: me, addedById: me } } }
                    : {}),
            },
            include: {
                owner: ownerSelect,
                memberUser: ownerSelect,
            },
        });

        await recomputeListingScore(listing.id).catch((err) =>
            console.error('[Directory] Score recompute failed:', err)
        );
        mirrorToNostr(listing, me);

        res.status(201).json(parseListing(listing));
    } catch (error) {
        console.error('Create directory listing error:', error);
        res.status(500).json({ error: 'Failed to create directory listing' });
    }
}

/**
 * PUT /directory/:id
 * Update a listing (owner or admin). Allow-listed fields only.
 */
export async function updateListing(req: Request, res: Response): Promise<void> {
    try {
        const existing = await prisma.directoryListing.findUnique({
            where: { id: req.params.id },
            select: { ownerId: true, photo: true, logo: true, photos: true, isOwnBusiness: true, addedAs: true, memberUserId: true, category: true, type: true },
        });

        if (!existing) { res.status(404).json({ error: 'Listing not found' }); return; }
        // Whoever added it keeps its details up to date ("I work there"), and
        // so does the member staff linked as its runner.
        if (existing.ownerId !== req.user!.id && !answersFor(existing, req.user!.id) && !req.user!.isAdmin) {
            res.status(403).json({ error: 'Not authorized to update this listing' }); return;
        }

        const data = pickAllowedFields(req.body, isStaff(req));
        if (data.memberUserId === '') data.memberUserId = null;
        // An older client (build 19) shows a restaurant, café or bar as "food"
        // and sends that back with any edit: keep the listing's real category.
        if (res.locals.legacyCategories && data.category === 'food' && DINING_CATEGORIES.includes(existing.category ?? '')) delete data.category;
        // As one from before Health does a doctor, dentist… as "health".
        if (res.locals.legacyHealth && data.category === 'health' && HEALTH_CATEGORIES.includes(existing.category ?? '')) delete data.category;
        // Nor moved into a section that's switched off (listingSectionOpen
        // checked the one it's in).
        if (!req.user!.isAdmin && !(await sectionOn({ type: data.type ?? existing.type, category: data.category ?? existing.category }))) {
            res.status(404).json({ error: 'Feature disabled' });
            return;
        }
        frameNewCover(data, 'photo', existing.photo, ['coverFrame', 'thumbFrame']);

        // A recommendation becomes the business's own page through a claim or
        // a hand-over (or staff), not by its recommender saying so: running it
        // means hosting events as it and choosing its team.
        if (data.isOwnBusiness === true && !existing.isOwnBusiness && !isStaff(req)) {
            res.status(403).json({ error: 'Only the business itself can make this its own page: it can claim it from the ⋯ menu', reason: 'own_business' });
            return;
        }
        // Its own page either way: the member who added it switches between
        // "It's my business" and "I work there". A recommendation has neither.
        const ownAfter = data.isOwnBusiness ?? existing.isOwnBusiness;
        if (data.addedAs === ADDED_AS_STAFF && !ownAfter) {
            res.status(400).json({ error: 'Someone who works there adds it as the business\'s own listing', reason: 'staff_not_own' });
            return;
        }
        if (!ownAfter) data.addedAs = '';
        // While another member runs it (staff linked them), its team is
        // theirs to choose: whoever added it doesn't switch themselves onto
        // it, or off running it, by changing how they're connected to it.
        if (!isStaff(req) && data.addedAs !== undefined && data.addedAs !== existing.addedAs
            && existing.memberUserId && existing.memberUserId !== req.user!.id) {
            res.status(403).json({ error: 'Another member runs this business now: ask them to add you to its team', reason: 'runner_linked' });
            return;
        }

        if (data.memberUserId) {
            const memberUser = await prisma.user.findUnique({
                where: { id: data.memberUserId },
                select: { id: true },
            });
            if (!memberUser) {
                res.status(400).json({ error: 'Linked member user not found' });
                return;
            }
        }

        const listing = await prisma.directoryListing.update({
            where: { id: req.params.id },
            data,
            include: {
                owner: ownerSelect,
                memberUser: ownerSelect,
            },
        });

        // Photos taken off it go, if the owner or this editor uploaded them.
        const removed = listingPhotos(existing).filter((url) => !listingPhotos(listing).includes(url));
        if (removed.length) await discardUploads(removed, { uploadedBy: [existing.ownerId, req.user!.id] });

        await cache.delPattern('preview:events:'); // events hosted as it show its new name, or none
        // Someone else runs it now: the team was the old runner's. One nobody
        // ran (added by someone who works there) keeps its team. Switching
        // between "It's my business" and "I work there" keeps it too.
        const runnerBefore = runnerId(existing);
        const runnerAfter = runnerId(listing);
        const linkChanged = (data.memberUserId !== undefined && data.memberUserId !== existing.memberUserId)
            || (data.isOwnBusiness !== undefined && data.isOwnBusiness !== existing.isOwnBusiness);
        const teamCleared = linkChanged && !!runnerBefore && runnerBefore !== runnerAfter;
        if (teamCleared) {
            await prisma.listingTeamMember.deleteMany({ where: { listingId: listing.id } });
        }
        // Who added it works there now, and nobody runs it: on its team, by
        // their own doing (so it's "Works at" on their profile). Also when
        // the team was just cleared because the member who ran it went.
        // While someone runs it, its team is theirs to choose. Not working
        // there any more (they run it, or recommend it): off it. Whoever runs
        // it shows as its owner, not on the team as well.
        const creator = listing.ownerId;
        if (listing.addedAs === ADDED_AS_STAFF && !runnerAfter && (existing.addedAs !== ADDED_AS_STAFF || teamCleared)) {
            await prisma.listingTeamMember.upsert({
                where: { listingId_userId: { listingId: listing.id, userId: creator } },
                create: { listingId: listing.id, userId: creator, addedById: creator },
                update: {},
            });
        }
        if (existing.addedAs === ADDED_AS_STAFF && listing.addedAs !== ADDED_AS_STAFF) {
            await prisma.listingTeamMember.deleteMany({ where: { listingId: listing.id, userId: creator } });
        }
        if (runnerAfter && runnerAfter !== runnerBefore) {
            await prisma.listingTeamMember.deleteMany({ where: { listingId: listing.id, userId: runnerAfter } });
        }

        // Now marked as their own business: their vouch goes.
        if (data.isOwnBusiness === true) {
            await prisma.directoryEndorsement.deleteMany({ where: { listingId: listing.id, userId: listing.ownerId } });
        }

        await recomputeListingScore(listing.id).catch((err) =>
            console.error('[Directory] Score recompute failed:', err)
        );

        mirrorToNostr(listing, req.user!.id);

        res.json(parseListing(listing));
    } catch (error) {
        console.error('Update directory listing error:', error);
        res.status(500).json({ error: 'Failed to update directory listing' });
    }
}

/**
 * DELETE /directory/:id
 * Delete a listing (the member who answers for it, or an admin).
 */
export async function deleteListing(req: Request, res: Response): Promise<void> {
    try {
        const existing = await prisma.directoryListing.findUnique({
            where: { id: req.params.id },
            select: { ownerId: true, memberUserId: true },
        });

        if (!existing) { res.status(404).json({ error: 'Listing not found' }); return; }
        if (!answersFor(existing, req.user!.id) && !req.user!.isAdmin) {
            res.status(403).json({ error: 'Not authorized to delete this listing' }); return;
        }

        await deleteListingAndFiles(req.params.id, req.user!.id);

        res.json({ message: 'Listing deleted' });
    } catch (error) {
        console.error('Delete directory listing error:', error);
        res.status(500).json({ error: 'Failed to delete directory listing' });
    }
}

/** A listing's photo, logo and gallery, as stored. */
function listingPhotos(listing: { photo: string; logo: string; photos: string }): string[] {
    let gallery: unknown = [];
    try { gallery = JSON.parse(listing.photos || '[]'); } catch { /* not JSON: no gallery */ }
    return [listing.photo, listing.logo, ...(Array.isArray(gallery) ? gallery : [])]
        .filter((url): url is string => typeof url === 'string' && !!url);
}

/**
 * Delete a listing, and the files that showed only on it: its photos (when
 * its owner or `actorId` uploaded them) and its albums' photos. Admins'
 * deletes come here too (admin.controller.ts deleteDirectoryListing).
 */
export async function deleteListingAndFiles(id: string, actorId: string): Promise<void> {
    const listing = await prisma.directoryListing.findUnique({
        where: { id },
        select: { ownerId: true, photo: true, logo: true, photos: true, albums: { select: { photos: { select: { url: true } } } } },
    });
    if (!listing) return;
    await prisma.directoryListing.delete({ where: { id } });
    await cache.delPattern('preview:events:');
    await discardUploads(listingPhotos(listing), { uploadedBy: [listing.ownerId, actorId] });
    await discardUploads(listing.albums.flatMap((a) => a.photos.map((p) => p.url)));
}

/** The new counts and status of a listing, for the review endpoints' answers. */
async function trustOf(listingId: string) {
    return prisma.directoryListing.findUnique({
        where: { id: listingId },
        select: { reputationScore: true, vouchCount: true, downvoteCount: true, isCertified: true },
    });
}

/**
 * POST /directory/:id/endorse
 * Review a listing: { vote: 1 | -1, comment }. One review per member per
 * listing; posting again changes it. A downvote needs a reason. Whoever runs
 * the business can't review it, nor the member who added it as its own
 * (they run it or work there), nor anyone on its team, and only live
 * listings can be reviewed.
 */
export async function endorseListing(req: Request, res: Response): Promise<void> {
    try {
        const userId = req.user!.id;
        const listing = await prisma.directoryListing.findUnique({
            where: { id: req.params.id },
            select: {
                id: true, ownerId: true, memberUserId: true, isOwnBusiness: true, status: true,
                team: { where: { userId }, select: { id: true } },
            },
        });

        if (!listing) { res.status(404).json({ error: 'Listing not found' }); return; }
        if (listing.status !== 'active') {
            res.status(409).json({ error: 'This listing is not live yet', reason: 'not_live' });
            return;
        }
        if (listing.memberUserId === userId || (listing.isOwnBusiness && listing.ownerId === userId)) {
            res.status(403).json({ error: "You can't review your own business", reason: 'own_business' });
            return;
        }
        if (listing.team.length) {
            res.status(403).json({ error: "You're on its team, so you can't review it", reason: 'team' });
            return;
        }
        if (await blockedEitherWay(userId, listingMember(listing))) {
            res.status(403).json({ error: "You can't recommend this listing", reason: 'blocked' });
            return;
        }

        const vote: number = req.body.vote;
        const comment = (req.body.comment || '').trim();
        if (vote < 0 && comment.length < DOWNVOTE_REASON_MIN) {
            res.status(400).json({
                error: `Say why you don't recommend them (at least ${DOWNVOTE_REASON_MIN} characters)`,
                reason: 'reason_required',
                min: DOWNVOTE_REASON_MIN,
            });
            return;
        }

        // A changed vote dates from the change: "Recommended by" lists members
        // in the order they came to recommend it.
        const before = await prisma.directoryEndorsement.findUnique({
            where: { listingId_userId: { listingId: listing.id, userId } },
            select: { vote: true },
        });
        const endorsement = await prisma.directoryEndorsement.upsert({
            where: { listingId_userId: { listingId: listing.id, userId } },
            create: { listingId: listing.id, userId, vote, comment },
            update: { vote, comment, ...(before && before.vote !== vote ? { createdAt: new Date() } : {}) },
        });

        await recomputeListingScore(listing.id);

        res.status(201).json({ ...endorsement, listing: await trustOf(listing.id) });
    } catch (error) {
        console.error('Endorse listing error:', error);
        res.status(500).json({ error: 'Failed to endorse listing' });
    }
}

/**
 * DELETE /directory/:id/endorse
 * Remove own endorsement.
 */
export async function removeEndorsement(req: Request, res: Response): Promise<void> {
    try {
        const deleted = await prisma.directoryEndorsement.deleteMany({
            where: { listingId: req.params.id, userId: req.user!.id },
        });

        if (deleted.count === 0) {
            res.status(404).json({ error: 'Endorsement not found' });
            return;
        }

        await recomputeListingScore(req.params.id).catch((err) =>
            console.error('[Directory] Score recompute failed:', err)
        );

        res.json({ message: 'Endorsement removed', listing: await trustOf(req.params.id) });
    } catch (error) {
        console.error('Remove endorsement error:', error);
        res.status(500).json({ error: 'Failed to remove endorsement' });
    }
}

/**
 * POST /directory/:id/save — keep a listing for later (Google Maps "Save").
 * DELETE /directory/:id/save — forget it. Both answer { saved }.
 */
export async function saveListing(req: Request, res: Response): Promise<void> {
    try {
        const listing = await prisma.directoryListing.findUnique({ where: { id: req.params.id }, select: { id: true } });
        if (!listing) { res.status(404).json({ error: 'Listing not found' }); return; }
        await prisma.savedListing.upsert({
            where: { userId_listingId: { userId: req.user!.id, listingId: listing.id } },
            create: { userId: req.user!.id, listingId: listing.id },
            update: {},
        });
        res.json({ saved: true });
    } catch (error) {
        console.error('Save directory listing error:', error);
        res.status(500).json({ error: 'Failed to save listing' });
    }
}

export async function unsaveListing(req: Request, res: Response): Promise<void> {
    try {
        await prisma.savedListing.deleteMany({ where: { userId: req.user!.id, listingId: req.params.id } });
        res.json({ saved: false });
    } catch (error) {
        console.error('Unsave directory listing error:', error);
        res.status(500).json({ error: 'Failed to unsave listing' });
    }
}
