import { Router } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { validate } from '../middleware/validate';
import { requireTerms } from '../middleware/contentRules';
import { route } from './chatValidation';
import { directVisibility, hasMembership, mutualFriend } from '../services/memberAccess';
import { isEnabled } from '../services/featureFlags.service';
import { sectionsOff } from '../services/directorySections';
import { memberContactProfile } from '../services/memberPreviewProfile';

const router = Router();
const target = z.object({
    kind: z.enum(['event', 'listing', 'talent', 'opportunity', 'course']),
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
});
type Target = z.infer<typeof target>;
const fields = { id: true, profile: { select: { name: true, avatar: true } } } as const;
const asKey = (t: Target) => t.kind + ':' + t.id;

// Only return social data for entries this member can actually browse.
async function visibleTargets(items: Target[], userId: string) {
    const ids = (kind: Target['kind']) => items.filter((x) => x.kind === kind).map((x) => x.id);
    const person = { isBanned: false, deletedAt: null, ...directVisibility(userId) };
    const [events, places, talent, projects, courses] = await Promise.all(
        (['events', 'directories', 'talent', 'projects', 'courses'] as const).map(isEnabled),
    );
    const [a, b, c, d, courseRows] = await Promise.all([
        events && ids('event').length
            ? prisma.event.findMany({
                  where: {
                      id: { in: ids('event') },
                      isPublished: true,
                      calledOffAt: null,
                      visibility: { notIn: ['PRIVATE', 'DRAFT'] },
                      host: person,
                  },
                  select: { id: true },
              })
            : [],
        places && ids('listing').length
            ? prisma.directoryListing.findMany({
                  where: {
                      id: { in: ids('listing') },
                      status: 'active',
                      isPublished: true,
                      OR: [{ memberUserId: null, owner: person }, { memberUser: person }],
                      // Not in a section that's switched off (Services, Dining, Farms).
                      AND: await sectionsOff(),
                  },
                  select: { id: true },
              })
            : [],
        talent && ids('talent').length
            ? prisma.talentListing.findMany({
                  where: { id: { in: ids('talent') }, user: person },
                  select: { id: true },
              })
            : [],
        projects && ids('opportunity').length
            ? prisma.project.findMany({
                  where: { id: { in: ids('opportunity') }, isPublished: true, owner: person },
                  select: { id: true },
              })
            : [],
        courses && ids('course').length
            ? prisma.course.findMany({
                where: {id:{in:ids('course')}, status:'active',isPublished:true,author:person},
                select:{id:true},
            }) : [],
    ]);
    const kinds = ['event', 'listing', 'talent', 'opportunity','course'];
    const allowed = new Set([a, b, c, d, courseRows].flatMap((rows, i) => rows.map((x) => kinds[i] + ':' + x.id)));
    // Satlantis entries have public numeric provider IDs; no member identity is inferred from that calendar.
    if (events)
        for (const id of ids('event')) if (/^satlantis-[1-9]\d{0,18}$/.test(id)) allowed.add('event:' + id);
    return items.filter((x) => allowed.has(asKey(x)));
}

async function closeFriends(userId: string, pubkey: string) {
    const candidates = await prisma.user.findMany({
        where: { isBanned: false, deletedAt: null, ...mutualFriend(userId) },
        select: { ...fields, nostrPubkey: true, email: true },
    });
    const friends = candidates.filter((p) => hasMembership(p));
    if (!friends.length) return [];
    const keys = friends.map((p) => p.nostrPubkey);
    const counts = await prisma.communityMessage.groupBy({
        by: ['author', 'recipient'],
        where: {
            channel: 'direct',
            removedAt: null,
            createdAt: { gte: new Date(Date.now() - 90 * 86400000) },
            OR: [
                { author: pubkey, recipient: { in: keys } },
                { recipient: pubkey, author: { in: keys } },
            ],
        },
        _count: { _all: true },
    });
    const activity = new Map(counts.map((x) => [x.author + ':' + x.recipient, x._count._all]));
    const ranked = friends.map((user) => ({
        user,
        score: Math.min(
            activity.get(pubkey + ':' + user.nostrPubkey) || 0,
            activity.get(user.nostrPubkey + ':' + pubkey) || 0,
        ),
    }));
    return ranked
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.user.id.localeCompare(b.user.id))
        .slice(0, 8)
        .map((x) => x.user);
}
router.post(
    '/state',
    validate(z.object({ items: z.array(target).max(80) })),
    route(async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        const me = req.user!;
        const items = await visibleTargets(req.body.items, me.id);
        const state: Record<
            string,
            {
                followed: boolean;
                saved: boolean;
                friends: { id: string; name: string; avatar: string }[];
                people: unknown[];
            }
        > = {};
        for (const t of items) state[asKey(t)] = { followed: false, saved: false, friends: [], people: [] };
        if (!items.length) {
            res.json({ items: state });
            return;
        }
        const places = items.filter((t) => t.kind === 'listing').map((t) => t.id);
        const projects = items.filter((t) => t.kind === 'opportunity').map((t) => t.id);
        // Following, and the friends and reviewers shown with each entry, are
        // Directory's: while it's switched off, only what the member saved
        // (Event, Talent and Course pages bookmark through here too).
        const directory = await isEnabled('directory');
        const friends = directory ? await closeFriends(me.id, me.nostrPubkey) : [];
        const [marks, saves, watchlist, reviews] = await Promise.all([
            prisma.discoveryMark.findMany({
                where: {
                    AND: [
                        { OR: items.map((t) => ({ kind: t.kind, target: t.id })) },
                        {
                            OR: [
                                directory ? { userId: me.id } : { userId: me.id, field: 'saved' },
                                { userId: { in: friends.map((x) => x.id) }, field: 'followed' },
                            ],
                        },
                    ],
                },
            }),
            prisma.savedListing.findMany({
                where: { userId: me.id, listingId: { in: places } },
                select: { listingId: true },
            }),
            prisma.watchlistItem.findMany({
                where: { userId: me.id, projectId: { in: projects } },
                select: { projectId: true },
            }),
            !directory ? [] : prisma.directoryEndorsement.findMany({
                where: {
                    listingId: { in: places },
                    vote: 1,
                    user: { isBanned: false, deletedAt: null, ...directVisibility(me.id) },
                },
                orderBy: { createdAt: 'asc' },
                select: { listingId: true, user: { select: fields } },
            }),
        ]);
        const names = new Map(
            await Promise.all(
                friends.map(async (f) => [f.id, { id: f.id, ...(await memberContactProfile(f, false)) }] as const),
            ),
        );
        for (const m of marks) {
            const s = state[m.kind + ':' + m.target];
            if (m.userId === me.id) {
                if (m.field === 'followed') s.followed = true;
                else if (m.field === 'saved') s.saved = true;
            } else if (names.has(m.userId)) s.friends.push(names.get(m.userId)!);
        }
        for (const s of saves) state['listing:' + s.listingId].saved = true;
        for (const s of watchlist) state['opportunity:' + s.projectId].saved = true;
        for (const r of reviews) state['listing:' + r.listingId].people.push(r.user);
        res.json({ items: state });
    }),
);
router.put(
    '/mark',
    requireTerms,
    validate(target.extend({ field: z.enum(['followed', 'saved']), on: z.boolean() })),
    route(async (req, res) => {
        const { id, kind, field, on } = req.body;
        if (field === 'followed' && !(await isEnabled('directory'))) {
            res.status(404).json({ error: 'Feature disabled' });
            return;
        }
        if (field === 'saved' && kind !== 'talent' && kind !== 'event' && kind !== 'course') {
            res.status(400).json({ error: 'Use the listing bookmark.' });
            return;
        }
        const key = { userId: req.user!.id, kind, target: id, field };
        if (on) {
            if (!(await visibleTargets([{ kind, id }], req.user!.id)).length) {
                res.status(404).json({ error: 'Listing unavailable' });
                return;
            }
            await prisma.discoveryMark.upsert({
                where: { userId_kind_target_field: key },
                create: key,
                update: {},
            });
        } else await prisma.discoveryMark.deleteMany({ where: key });
        res.json({ [field]: on });
    }),
);
export default router;
