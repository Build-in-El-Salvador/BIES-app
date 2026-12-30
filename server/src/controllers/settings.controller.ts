import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { z } from 'zod';
import { cache, cacheKey } from '../services/redis.service';
import { nostrProfileFor, privacyOf, PRIVACY_CHOICES } from '../services/profilePrivacy';
import { publishProfileUpdate } from '../services/nostr.service';
import { hiddenByPrivacy, publicNostrOf } from '../services/publicNostrProfile';
import { followPublicProfile, hideFromPublicProfile, isFollowing } from './publicNostr.controller';
import { HOSTED_FIELDS, isHosted } from '../utils/hostedAccount';

export const updateNotificationSettingsSchema = z.object({
    emailNotifications: z.boolean().optional(),
    pushNotifications: z.boolean().optional(),
    marketingEmails: z.boolean().optional(),
    notifyMessages: z.boolean().optional(),
    notifyInvestments: z.boolean().optional(),
    notifyFollows: z.boolean().optional(),
    notifyProjectUpdates: z.boolean().optional(),
    notifyLikes: z.boolean().optional(),
    notifyComments: z.boolean().optional(),
    notifyProfileViews: z.boolean().optional(),
    notifyZaps: z.boolean().optional(),
    notifyEvents: z.boolean().optional(),
});

export const updatePrivacySchema = z.object({
    showInDirectory: z.boolean().optional(),
    browsePrivately: z.boolean().optional(),
    postsOnProfile: z.boolean().optional(),
    bio: z.enum(PRIVACY_CHOICES.bio).optional(),
    location: z.enum(PRIVACY_CHOICES.location).optional(),
    links: z.enum(PRIVACY_CHOICES.links).optional(),
    details: z.enum(PRIVACY_CHOICES.details).optional(),
    network: z.enum(PRIVACY_CHOICES.network).optional(),
    emailLookup: z.enum(PRIVACY_CHOICES.emailLookup).optional(),
});

export const updateRelaysSchema = z.object({
    relays: z.array(z.string().url()).min(0).max(20),
});

/**
 * GET /settings
 * Return current user's settings (auto-creates if not yet existing).
 */
export async function getSettings(req: Request, res: Response): Promise<void> {
    try {
        let settings = await prisma.userSettings.findUnique({
            where: { userId: req.user!.id },
        });

        if (!settings) {
            // Two requests at once (two screens asking) can both find none:
            // the second one reads the row the first made.
            settings = await prisma.userSettings.create({
                data: { userId: req.user!.id },
            }).catch(async (error) => {
                if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
                    return prisma.userSettings.findUniqueOrThrow({ where: { userId: req.user!.id } });
                }
                throw error;
            });
        }

        res.json({
            ...settings,
            relays: JSON.parse(settings.relays || '[]'),
            preferences: JSON.parse(settings.preferences || '{}'),
        });
    } catch (error) {
        console.error('Get settings error:', error);
        res.status(500).json({ error: 'Failed to get settings' });
    }
}

/**
 * PUT /settings/notifications
 * Update notification preferences.
 */
export async function updateNotificationSettings(req: Request, res: Response): Promise<void> {
    try {
        // Explicitly pick allowed fields to prevent mass assignment
        const allowedFields = Object.keys(updateNotificationSettingsSchema.shape);
        const data: any = {};
        for (const field of allowedFields) {
            if (req.body[field] !== undefined) data[field] = req.body[field];
        }

        const settings = await prisma.userSettings.upsert({
            where: { userId: req.user!.id },
            update: data,
            create: { userId: req.user!.id, ...data },
        });

        res.json({
            ...settings,
            relays: JSON.parse(settings.relays || '[]'),
        });
    } catch (error) {
        console.error('Update notification settings error:', error);
        res.status(500).json({ error: 'Failed to update notification settings' });
    }
}

/**
 * PUT /settings/relays
 * Update connected Nostr relay list.
 */
export async function updateRelays(req: Request, res: Response): Promise<void> {
    try {
        const { relays } = req.body;

        const settings = await prisma.userSettings.upsert({
            where: { userId: req.user!.id },
            update: { relays: JSON.stringify(relays) },
            create: { userId: req.user!.id, relays: JSON.stringify(relays) },
        });

        res.json({
            ...settings,
            relays: JSON.parse(settings.relays || '[]'),
        });
    } catch (error) {
        console.error('Update relays error:', error);
        res.status(500).json({ error: 'Failed to update relays' });
    }
}

const mediaItemId = z.string().min(1).max(500);

export const updateMediaReadSchema = z.object({
    watched: z.array(mediaItemId).max(5000).optional(),
    read: z.array(mediaItemId).max(5000).optional(),
});

export const toggleMediaReadSchema = z.object({
    itemId: mediaItemId,
    itemType: z.enum(['watched', 'read']),
    value: z.boolean(),
});

const mediaReadDeltaSchema = z.object({
    watched: z.array(mediaItemId).max(5000).optional().default([]),
    read: z.array(mediaItemId).max(5000).optional().default([]),
}).optional().default(() => ({ watched: [], read: [] }));

export const bulkMediaReadSchema = z.object({
    add: mediaReadDeltaSchema,
    remove: mediaReadDeltaSchema,
}).refine(
    (body) =>
        body.add.watched.length + body.add.read.length +
        body.remove.watched.length + body.remove.read.length <= 5000,
    { message: 'Too many items (max 5000 per request)' }
);

/**
 * Run a read-modify-write of the mediaReadItems blob in a SERIALIZABLE
 * transaction, retrying on write conflicts (Prisma P2034: Postgres
 * serialization failures, SQLite busy/locked). Plain READ COMMITTED
 * transactions do not serialize concurrent read-modify-writes, so without
 * this two overlapping toggles silently lose one of the updates.
 */
async function mediaReadTransaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
    const MAX_RETRIES = 3;
    for (let attempt = 0; ; attempt++) {
        try {
            return await prisma.$transaction(fn, {
                isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
            });
        } catch (error) {
            const isWriteConflict =
                error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034';
            if (!isWriteConflict || attempt >= MAX_RETRIES) throw error;
            await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
        }
    }
}

// The most items kept in each list: the newest ones, so a member's row can't
// grow without end (1,000 of up to 500 characters is about 0.5 MB a list).
const MAX_STORED_ITEMS = 1000;

/** The lists as they're stored: the newest MAX_STORED_ITEMS of each. */
function capped(lists: { watched: string[]; read: string[] }): { watched: string[]; read: string[] } {
    return { watched: lists.watched.slice(-MAX_STORED_ITEMS), read: lists.read.slice(-MAX_STORED_ITEMS) };
}

/** Safely parse the mediaReadItems JSON blob into { watched, read } arrays. */
function parseMediaRead(raw: string | null | undefined): { watched: string[]; read: string[] } {
    try {
        const data = JSON.parse(raw || '{}');
        return {
            watched: Array.isArray(data.watched) ? data.watched : [],
            read: Array.isArray(data.read) ? data.read : [],
        };
    } catch {
        return { watched: [], read: [] };
    }
}

/**
 * GET /settings/media-read
 */
export async function getMediaRead(req: Request, res: Response): Promise<void> {
    try {
        const settings = await prisma.userSettings.findUnique({ where: { userId: req.user!.id } });
        res.json(parseMediaRead(settings?.mediaReadItems));
    } catch (error) {
        console.error('Get media read error:', error);
        res.status(500).json({ error: 'Failed to get media read state' });
    }
}

/**
 * PUT /settings/media-read
 * Legacy full-array replace — kept for older clients. New clients should use
 * the atomic toggle/bulk endpoints below.
 */
export async function updateMediaRead(req: Request, res: Response): Promise<void> {
    try {
        const { watched, read } = req.body;
        const userId = req.user!.id;

        const updated = await mediaReadTransaction(async (tx) => {
            const settings = await tx.userSettings.findUnique({ where: { userId } });
            const current = parseMediaRead(settings?.mediaReadItems);

            const next = capped({
                watched: watched !== undefined ? watched : current.watched,
                read: read !== undefined ? read : current.read,
            });

            await tx.userSettings.upsert({
                where: { userId },
                update: { mediaReadItems: JSON.stringify(next) },
                create: { userId, mediaReadItems: JSON.stringify(next) },
            });

            return next;
        });

        res.json(updated);
    } catch (error) {
        console.error('Update media read error:', error);
        res.status(500).json({ error: 'Failed to update media read state' });
    }
}

/**
 * POST /settings/media-read/toggle
 * Atomically add or remove a single item. The read-modify-write of the JSON
 * blob runs inside a transaction so concurrent devices can't clobber each other.
 */
export async function toggleMediaRead(req: Request, res: Response): Promise<void> {
    try {
        const { itemId, itemType, value } = req.body as {
            itemId: string;
            itemType: 'watched' | 'read';
            value: boolean;
        };
        const userId = req.user!.id;

        const updated = await mediaReadTransaction(async (tx) => {
            const settings = await tx.userSettings.findUnique({ where: { userId } });
            const current = parseMediaRead(settings?.mediaReadItems);

            const items = new Set(current[itemType]);
            if (value) items.add(itemId); else items.delete(itemId);
            const next = capped({ ...current, [itemType]: [...items] });

            await tx.userSettings.upsert({
                where: { userId },
                update: { mediaReadItems: JSON.stringify(next) },
                create: { userId, mediaReadItems: JSON.stringify(next) },
            });

            return next;
        });

        res.json(updated);
    } catch (error) {
        console.error('Toggle media read error:', error);
        res.status(500).json({ error: 'Failed to update media read state' });
    }
}

/**
 * POST /settings/media-read/bulk
 * Apply add/remove deltas as a server-side merge inside a transaction —
 * never a full replace, so items marked on other devices are preserved.
 */
export async function bulkMediaRead(req: Request, res: Response): Promise<void> {
    try {
        const { add, remove } = req.body as {
            add: { watched: string[]; read: string[] };
            remove: { watched: string[]; read: string[] };
        };
        const userId = req.user!.id;

        const updated = await mediaReadTransaction(async (tx) => {
            const settings = await tx.userSettings.findUnique({ where: { userId } });
            const current = parseMediaRead(settings?.mediaReadItems);

            const watched = new Set(current.watched);
            const read = new Set(current.read);
            add.watched.forEach((id) => watched.add(id));
            add.read.forEach((id) => read.add(id));
            remove.watched.forEach((id) => watched.delete(id));
            remove.read.forEach((id) => read.delete(id));
            const next = capped({ watched: [...watched], read: [...read] });

            await tx.userSettings.upsert({
                where: { userId },
                update: { mediaReadItems: JSON.stringify(next) },
                create: { userId, mediaReadItems: JSON.stringify(next) },
            });

            return next;
        });

        res.json(updated);
    } catch (error) {
        console.error('Bulk media read error:', error);
        res.status(500).json({ error: 'Failed to update media read state' });
    }
}

// The preferences the app keeps; anything else sent is dropped (strip), so a
// member's row stays a few hundred bytes.
const preference = z.string().max(32);
export const updatePreferencesSchema = z.object({
    theme: preference.optional(),
    language: preference.optional(),
    projectsView: preference.optional(),
    membersView: preference.optional(),
    eventsView: preference.optional(),
    mediaView: preference.optional(),
    defaultView: preference.optional(),
    bottomNavTabs: z.array(z.string().max(64)).max(12).optional(),
}).strip();
const PREFERENCE_KEYS = Object.keys(updatePreferencesSchema.shape);

/**
 * GET /settings/preferences
 */
export async function getPreferences(req: Request, res: Response): Promise<void> {
    try {
        const settings = await prisma.userSettings.findUnique({ where: { userId: req.user!.id } });
        res.json(JSON.parse(settings?.preferences || '{}'));
    } catch (error) {
        console.error('Get preferences error:', error);
        res.status(500).json({ error: 'Failed to get preferences' });
    }
}

/**
 * PUT /settings/preferences
 */
export async function updatePreferences(req: Request, res: Response): Promise<void> {
    try {
        const settings = await prisma.userSettings.findUnique({ where: { userId: req.user!.id } });
        const current = JSON.parse(settings?.preferences || '{}');
        // Only known keys, also from what's stored (rows saved before the schema was strict).
        const merged = Object.fromEntries(Object.entries({ ...current, ...req.body }).filter(([key]) => PREFERENCE_KEYS.includes(key)));

        await prisma.userSettings.upsert({
            where: { userId: req.user!.id },
            update: { preferences: JSON.stringify(merged) },
            create: { userId: req.user!.id, preferences: JSON.stringify(merged) },
        });

        res.json(merged);
    } catch (error) {
        console.error('Update preferences error:', error);
        res.status(500).json({ error: 'Failed to update preferences' });
    }
}

/** Settings → Privacy, as the app shows it. */
async function privacySettings(userId: string) {
    const [profile, settings] = await Promise.all([
        prisma.profile.findUnique({ where: { userId }, select: { isPublic: true, nostrFeedMode: true, privacy: true } }),
        prisma.userSettings.findUnique({ where: { userId }, select: { browsePrivately: true } }),
    ]);
    return {
        showInDirectory: profile?.isPublic ?? true,
        browsePrivately: settings?.browsePrivately ?? false,
        postsOnProfile: (profile?.nostrFeedMode ?? 'combined') !== 'off',
        ...privacyOf(profile?.privacy),
    };
}

/**
 * GET /settings/privacy
 * Who sees what on your profile (services/profilePrivacy.ts), whether you're
 * in the Members directory, whether your posts show on your profile, and
 * whether you browse profiles privately.
 */
export async function getPrivacy(req: Request, res: Response): Promise<void> {
    try {
        res.json(await privacySettings(req.user!.id));
    } catch (error) {
        console.error('Get privacy error:', error);
        res.status(500).json({ error: 'Failed to get privacy settings' });
    }
}

/**
 * PUT /settings/privacy
 * Change any of them. The profile's caches are cleared, so the change shows
 * at once.
 */
export async function updatePrivacy(req: Request, res: Response): Promise<void> {
    try {
        await oneSaveAtATime(req.user!.id, () => savePrivacy(req, res));
    } catch (error) {
        console.error('Update privacy error:', error);
        if (!res.headersSent) res.status(500).json({ error: 'Failed to update privacy settings' });
    }
}

// Each save reads the whole setting, changes some fields and writes it back,
// so a member's saves go one at a time: two quick changes can't undo each
// other. (One server process: an in-process queue per member is enough.)
const privacySaves = new Map<string, Promise<unknown>>();
function oneSaveAtATime<T>(userId: string, task: () => Promise<T>): Promise<T> {
    const run = (privacySaves.get(userId) ?? Promise.resolve()).then(task, task);
    const tail = run.catch(() => undefined);
    privacySaves.set(userId, tail);
    tail.then(() => { if (privacySaves.get(userId) === tail) privacySaves.delete(userId); });
    return run;
}

async function savePrivacy(req: Request, res: Response): Promise<void> {
    const userId = req.user!.id;
    const body = req.body as z.infer<typeof updatePrivacySchema>;
    const profile = await prisma.profile.findUnique({
        where: { userId },
        select: {
            id: true, privacy: true, name: true, bio: true, avatar: true, banner: true, isPublic: true,
            website: true, nip05Name: true, lightningAddress: true, bolt12Offer: true, publicNostr: true, hiddenSections: true,
        },
    });
    if (!profile) { res.status(404).json({ error: 'Profile not found' }); return; }

    const before = privacyOf(profile.privacy);
    const privacy = privacyOf(profile.privacy);
    for (const key of Object.keys(PRIVACY_CHOICES) as (keyof typeof PRIVACY_CHOICES)[]) {
        if (body[key] !== undefined) (privacy as Record<string, string>)[key] = body[key]!;
    }
    const data: Prisma.ProfileUpdateInput = { privacy: JSON.stringify(privacy) };
    if (body.showInDirectory !== undefined) {
        data.isPublic = body.showInDirectory;
        if (body.showInDirectory !== profile.isPublic) data.visibilityChosen = true;
    }
    if (body.postsOnProfile !== undefined) data.nostrFeedMode = body.postsOnProfile ? 'private' : 'off';
    await prisma.profile.update({ where: { userId }, data });

    if (body.browsePrivately !== undefined) {
        await prisma.userSettings.upsert({
            where: { userId },
            update: { browsePrivately: body.browsePrivately },
            create: { userId, browsePrivately: body.browsePrivately },
        });
    }

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { nostrPubkey: true, ...HOSTED_FIELDS } });
    await Promise.all([
        cache.del(cacheKey.profileDetail(userId)),
        cache.del(cacheKey.profileDetail(profile.id)),
        user?.nostrPubkey ? cache.del(cacheKey.profileDetail(user.nostrPubkey)) : Promise.resolve(),
        cache.delPattern('profiles:'),
        cache.delPattern('search:'),
        cache.delPattern('suggestions:'),
    ]);

    // Links shown or hidden: the Nostr profile BIES publishes on its
    // members' relay follows (for keys BIES holds; the app does it for
    // keys on the member's device).
    if (body.links !== undefined) {
        publishProfileUpdate(userId, nostrProfileFor(profile, privacy))
            .catch((err) => console.error('[Nostr] Profile sync failed:', err));
    }

    // Links or bio hidden: a public Nostr profile that follows changes
    // (Settings → Nostr) loses what BIES published for them. BIES does it
    // for keys it holds; for a key on the member's device the answer says
    // so (`publicNostrStale`) and the app does it. Shown again, they come
    // back only with the member's next Publish.
    const newlyHidden = hiddenByPrivacy(privacy).filter((p) => !hiddenByPrivacy(before).includes(p));
    let publicNostrStale = false;
    if (newlyHidden.length && isFollowing(publicNostrOf(profile.publicNostr))
        && await hideFromPublicProfile(userId, newlyHidden)) {
        if (user && isHosted(user)) followPublicProfile(userId);
        else publicNostrStale = true;
    }

    res.json({ ...await privacySettings(userId), ...(publicNostrStale ? { publicNostrStale } : {}) });
}
