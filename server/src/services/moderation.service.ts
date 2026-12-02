/**
 * Reports and blocks: what App Store guideline 1.2 asks of an app whose
 * members publish things, and what the terms of use promise (§4, §6): Report
 * any profile, listing or recommendation, reviewed within 24 hours; Block to
 * stop seeing someone.
 *
 * Reports go into the queue moderators work in Admin → Reports, every
 * moderator and admin gets a notification, and an email goes to the
 * moderation address: at most 20 emails a day, so a flood of reports can't
 * use up the email quota sign-in codes depend on. One open
 * report per member per thing, at most 20 a day per member. A moderator
 * doesn't see reports about themselves; an admin does. Closed reports are
 * deleted after 12 months, as the privacy notice says.
 *
 * Blocks work both ways: neither member sees the other's profile, network,
 * listings, recommendations, albums or posts. Neither can follow, message or
 * claim from the other, and a follow between them ends. A member's block
 * doesn't hide them from moderators and admins (isStaffUser).
 */

import prisma from '../lib/prisma';
import { config } from '../config';
import { sendEmail } from './email.service';
import { cache, cacheKey } from './redis.service';
import { createNotification } from './notification.service';
import { nip19 } from 'nostr-tools';
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure';
import { linksIn, uploadNameOf } from './uploads.service';
import { hasMembership, visibleChannels } from './memberAccess';
import { getFlags } from './featureFlags.service';
import { readRoom } from './communityChat';

export const REPORT_TARGETS = ['course', 'marketplace', 'group', 'channel_message', 'user', 'listing', 'endorsement', 'event', 'note', 'album', 'photo', 'talent', 'opportunity'] as const;
export const REPORT_REASONS = [
    'harassment',
    'sexual',
    'violence_illegal',
    'scam_spam',
    'impersonation',
    'private_info',
    'fake_recommendation',
    'inaccurate_listing',
    'not_their_work',
    'other',
] as const;
export const REPORT_STATUSES = ['OPEN', 'ACTIONED', 'DISMISSED'] as const;

export type ReportTarget = (typeof REPORT_TARGETS)[number];
export type ReportReason = (typeof REPORT_REASONS)[number];
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const REASON_LABELS: Record<ReportReason, string> = {
    harassment: 'Harassment, threats or hate',
    sexual: 'Sexual content or nudity',
    violence_illegal: 'Violence or something illegal',
    scam_spam: 'Scam, fraud or spam',
    impersonation: 'Impersonation',
    private_info: "Someone's personal data shared without permission",
    fake_recommendation: 'Fake, paid or traded recommendation',
    inaccurate_listing: 'Listing is wrong, or listed without permission',
    not_their_work: "Shows work that isn't theirs",
    other: 'Something else',
};

const MAX_REPORTS_PER_DAY = 20;
const MAX_MODERATION_EMAILS_PER_DAY = 20;
const MAX_DETAILS = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLOSED_REPORT_RETENTION_MS = 365 * DAY_MS;

// ─── Reports ──────────────────────────────────────────────────────────────────

function satlantisEventUrl(id: string): string | null {
    const match = /^satlantis-([1-9]\d{0,15})$/.exec(id);
    return match ? 'https://www.satlantis.io/events/' + match[1] : null;
}

/** A BIES member ID, null for externally owned content, or undefined for a missing local target. */
async function responsibleMember(type: ReportTarget, id: string, pubkey: string | null | undefined, reporterId:string): Promise<string | null | undefined> {
    switch (type) {
        case 'user':
            if (/^[0-9a-f]{64}$/.test(id)) {
                const sender = await prisma.user.findFirst({ where: { nostrPubkey: id, deletedAt: null }, select: { id: true } });
                return sender?.id ?? null;
            }
            return (await prisma.user.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))?.id;
        case 'group':
            return await prisma.privateChatMember.count({where:{groupId:id,userId:reporterId,state:{not:'left'}}}) ? null : undefined;
        case 'channel_message': {
            const reporter = await prisma.user.findUnique({ where: { id: reporterId }, select: { isAdmin: true, role: true, nostrPubkey: true, email: true } });
            if (!reporter || !hasMembership(reporter) || !(await getFlags()).community) return undefined;
            const post = await prisma.communityMessage.findFirst({ where: { id, recipient: null, removedAt: null }, select: { author: true, channel: true } });
            if (!post || !await prisma.communityChannel.count({ where: { id: post.channel, ...visibleChannels(reporter) } })) return undefined;
            const sender = await prisma.user.findUnique({ where: { nostrPubkey: post.author }, select: { id: true } });
            if (sender && await blockedEitherWay(reporterId, sender.id)) return undefined;
            return sender?.id ?? null;
        }
        case 'course':
            return (await prisma.course.findFirst({where:{id,isPublished:true,status:'active'},select:{authorId:true}}))?.authorId;
        case 'listing': {
            // Its linked member when staff entered it for them (directory.controller.ts listingMember).
            const listing = await prisma.directoryListing.findUnique({ where: { id }, select: { ownerId: true, memberUserId: true } });
            return listing ? listing.memberUserId ?? listing.ownerId : undefined;
        }
        case 'endorsement':
            return (await prisma.directoryEndorsement.findUnique({ where: { id }, select: { userId: true } }))?.userId;
        case 'talent':
            return (await prisma.talentListing.findUnique({ where: { id }, select: { userId: true } }))?.userId;
        case 'opportunity': // a project, by its model's name
            return (await prisma.project.findUnique({ where: { id }, select: { ownerId: true } }))?.ownerId;
        case 'event':
            // The provider owns the event. Accept a canonical reference even if it has left the calendar.
            if (satlantisEventUrl(id)) return null;
            return (await prisma.event.findUnique({ where: { id }, select: { hostId: true } }))?.hostId;
        case 'marketplace':
        case 'note': {
            if (!pubkey) return null;
            const author = await prisma.user.findUnique({ where: { nostrPubkey: pubkey }, select: { id: true } });
            return author?.id ?? null;
        }
        case 'album':
        case 'photo': {
            // An album's member, or its listing's (album.controller.ts albumMember).
            const albumId = type === 'album' ? id : (await prisma.albumPhoto.findUnique({ where: { id }, select: { albumId: true } }))?.albumId;
            const album = albumId ? await prisma.album.findUnique({
                where: { id: albumId },
                select: { userId: true, listing: { select: { ownerId: true, memberUserId: true } } },
            }) : null;
            if (!album) return undefined;
            return album.userId ?? album.listing?.memberUserId ?? album.listing?.ownerId ?? null;
        }
    }
}

export type ReportInput = {
    targetType: ReportTarget;
    targetId: string;
    /**
     * For a note: the signed event itself, which proves who wrote it and
     * keeps its text for moderators (it may be deleted later).
     */
    event?: NostrEvent;
    reason: ReportReason;
    details?: string;
    /**
     * For a member or private group reported from a message in Messages:
     * that message (the reporter's copy), so staff can find it. It stays
     * encrypted: only its id and room are kept, never its words.
     */
    messageId?: string;
};

/**
 * The message a report from Messages points at: one the reporter received
 * (their own copy), from the member reported, or in the group reported.
 * Null when there's no such message.
 */
async function reportedMessage(reporterId: string, input: ReportInput) {
    if (input.targetType !== 'user' && input.targetType !== 'group') return null;
    const reporter = await prisma.user.findUnique({ where: { id: reporterId }, select: { nostrPubkey: true } });
    if (!reporter) return null;
    const row = await prisma.communityMessage.findFirst({
        where: { id: input.messageId, recipient: reporter.nostrPubkey },
        select: { id: true, channel: true, author: true },
    });
    if (!row) return null;
    if (input.targetType === 'group') {
        if (row.channel !== input.targetId) return null;
    } else {
        const sender = /^[0-9a-f]{64}$/.test(input.targetId) ? input.targetId
            : (await prisma.user.findUnique({ where: { id: input.targetId }, select: { nostrPubkey: true } }))?.nostrPubkey;
        if (row.author !== sender) return null;
    }
    const authorId = (await prisma.user.findUnique({ where: { nostrPubkey: row.author }, select: { id: true } }))?.id ?? null;
    return { id: row.id, room: row.channel, author: row.author, authorId };
}

/** The message a report from Messages points at, as stored in its snapshot (reportedMessage), or null. */
export function reportedMessageOf(snapshot: string): { id: string; room: string } | null {
    if (!snapshot.startsWith('{')) return null;
    try {
        const { messageId, room } = JSON.parse(snapshot);
        return typeof messageId === 'string' && typeof room === 'string' ? { id: messageId, room } : null;
    } catch { return null; }
}

/** Where staff find a reported message: " · message <id> in a direct conversation". */
function messageReference(snapshot: string): string {
    const message = reportedMessageOf(snapshot);
    if (!message) return '';
    return ` · message ${message.id} in ${message.room === 'direct' ? 'a direct conversation' : `the private group ${message.room}`}`;
}

export type ReportResult =
    | { ok: true; reportId: string; duplicate: boolean }
    | { ok: false; reason: 'not_found' | 'own_content' | 'too_many' | 'bad_event' };

export async function createReport(reporterId: string, input: ReportInput): Promise<ReportResult> {
    let author: string | null = null;
    let snapshot = '';
    if (input.targetType === 'note' || input.targetType === 'marketplace') {
        const event = input.event;
        if (!event || event.id !== input.targetId || event.kind !== (input.targetType === 'marketplace' ? 30402 : 1) || !verifyEvent(event)) {
            return { ok: false, reason: 'bad_event' };
        }
        author = event.pubkey;
        snapshot = event.content.slice(0, MAX_DETAILS);
        // Its photos' links too, when the text was cut or they're only in
        // imeta tags: they're how removing it deletes its photos
        // (moderation.controller.ts adminRemoveReportedNote).
        const media = [...linksIn(event.content), ...event.tags
            .filter((t) => Array.isArray(t) && t[0] === 'imeta')
            .flatMap((t) => t.slice(1).filter((v) => typeof v === 'string' && v.startsWith('url ')).map((v) => v.slice(4)))]
            .filter((url) => uploadNameOf(url) && !snapshot.includes(url));
        if (media.length) snapshot = `${snapshot}\n${[...new Set(media)].join('\n')}`;
    }

    let targetUserId = await responsibleMember(input.targetType, input.targetId, author, reporterId);
    if (targetUserId === undefined) return { ok: false, reason: 'not_found' };
    if (input.messageId) {
        const message = await reportedMessage(reporterId, input);
        if (!message) return { ok: false, reason: 'not_found' };
        snapshot = JSON.stringify({ messageId: message.id, room: message.room });
        // In a group, the member who sent it answers for it.
        if (input.targetType === 'group') { targetUserId = message.authorId; author = message.author; }
    }
    if (targetUserId === reporterId) return { ok: false, reason: 'own_content' };
    // A private conversation identifies its sender by public key. Keep one
    // canonical staff record for the same member across profiles and DMs.
    const targetId = input.targetType === 'user' && targetUserId ? targetUserId : input.targetId;
    if (input.targetType === 'user' && !targetUserId) author = input.targetId;

    const open = await prisma.report.findFirst({
        where: { reporterId, targetType: input.targetType, targetId, status: 'OPEN' },
        select: { id: true },
    });
    if (open) return { ok: true, reportId: open.id, duplicate: true };

    const today = await prisma.report.count({ where: { reporterId, createdAt: { gte: new Date(Date.now() - DAY_MS) } } });
    if (today >= MAX_REPORTS_PER_DAY) return { ok: false, reason: 'too_many' };

    const report = await prisma.report.create({
        data: {
            reporterId,
            targetType: input.targetType,
            targetId,
            targetUserId,
            targetPubkey: author,
            reason: input.reason,
            details: (input.details ?? '').trim().slice(0, MAX_DETAILS),
            snapshot,
        },
    });

    // Email the moderators, up to a daily cap; past it, reports wait in the queue.
    const reportsToday = await prisma.report.count({ where: { createdAt: { gte: new Date(Date.now() - DAY_MS) } } });
    if (reportsToday <= MAX_MODERATION_EMAILS_PER_DAY) {
        emailModerators(report.id, reportsToday === MAX_MODERATION_EMAILS_PER_DAY).catch((err) =>
            console.error('[Moderation] Report email failed:', err instanceof Error ? err.message : err));
    }
    // And every moderator and admin in the app, with no cap.
    await alertStaff(report).catch((err) =>
        console.error('[Moderation] Staff alert failed:', err instanceof Error ? err.message : err));
    return { ok: true, reportId: report.id, duplicate: false };
}

/** What was reported, in a notification: "A post was reported." */
const TARGET_NOUNS: Record<ReportTarget, string> = {
    course: 'course',
    marketplace: 'marketplace listing',
    group: 'private group',
    channel_message: 'channel message',
    user: 'profile',
    listing: 'listing',
    endorsement: 'recommendation',
    event: 'event',
    note: 'post',
    album: 'photo album',
    photo: 'photo',
    talent: 'talent',
    opportunity: 'opportunity',
};

/**
 * A new report in every moderator's and admin's notifications, opening
 * Admin → Reports: on their phone too, when they allow push (Settings →
 * Notifications; createNotification checks). Not to whoever sent it, nor a
 * moderator it's about (they don't see those, visibleTo). It names the
 * reason and the kind of thing only: the reported words stay off lock
 * screens.
 */
async function alertStaff(report: { id: string; reporterId: string | null; targetType: string; targetUserId: string | null; reason: string }): Promise<void> {
    const staff = await prisma.user.findMany({
        where: { OR: [{ isAdmin: true }, { role: 'MOD' }], isBanned: false, deletedAt: null, ...(report.reporterId ? { id: { not: report.reporterId } } : {}) },
        select: { id: true, isAdmin: true },
    });
    const label = REASON_LABELS[report.reason as ReportReason] ?? report.reason;
    const noun = TARGET_NOUNS[report.targetType as ReportTarget] ?? 'post';
    await Promise.all(staff
        .filter((s) => s.isAdmin || s.id !== report.targetUserId)
        .map((s) => createNotification({
            userId: s.id,
            type: 'SYSTEM',
            title: `New report: ${label}`,
            body: `A ${noun} was reported. Please review it within 24 hours.`,
            data: { link: '/admin/reports', reportId: report.id },
        })));
}

/** Where a directory listing lives in the app. */
const listingPath = (type: string, id: string) => `/${type === 'FARM' ? 'farms' : 'trusted'}/${id}`;

/**
 * What was reported, for people: a line, and where it is in the app (a path,
 * or a web link for a note). No link when it has been removed.
 */
async function describeTarget(type: string, id: string, pubkey: string | null, snapshot = ''): Promise<{ text: string; link: string | null }> {
    switch (type) {
        case 'channel_message': {
            const post = await prisma.communityMessage.findFirst({ where: { id, recipient: null, removedAt: null }, select: { channel: true, envelope: true, attachmentId: true } });
            if (!post) return { text: 'Channel message (removed)', link: null };
            let excerpt = post.attachmentId ? 'Attachment' : '';
            if (!post.attachmentId) {
                try { excerpt = readRoom(post.channel, post.envelope).content.slice(0, 240); } catch { /* Staff can still remove an unreadable message. */ }
            }
            return { text: 'Channel message in #' + post.channel + (excerpt ? ' · ' + excerpt : ''), link: '/community?channel=' + encodeURIComponent(post.channel) };
        }
        case 'user': {
            if (pubkey && pubkey === id) return { text: 'Nostr account: ' + nip19.npubEncode(pubkey) + messageReference(snapshot), link: null };
            const profile = await prisma.profile.findUnique({ where: { userId: id }, select: { name: true } });
            return { text: `Member profile: ${profile?.name || '(no name)'}${messageReference(snapshot)}`, link: profile ? `/builder/${id}` : null };
        }
        case 'group': {
            // Private: staff can't open it, so no link. Its name, and the message reported in it.
            const group = await prisma.privateChatGroup.findUnique({ where: { id }, select: { name: true } });
            return { text: `Private group: ${group?.name ?? '(deleted)'} (${id})${messageReference(snapshot)}`, link: null };
        }
        case 'course': {
            const course=await prisma.course.findUnique({where:{id},select:{title:true}});
            return {text:course?.title || 'Course',link:course ? '/courses/'+id : null};
        }
        case 'listing': {
            const listing = await prisma.directoryListing.findUnique({ where: { id }, select: { name: true, type: true } });
            return { text: `Directory listing: ${listing?.name ?? '(deleted)'}`, link: listing ? listingPath(listing.type, id) : null };
        }
        case 'endorsement': {
            const e = await prisma.directoryEndorsement.findUnique({
                where: { id },
                select: { comment: true, vote: true, listingId: true, listing: { select: { name: true, type: true } } },
            });
            const kind = e && e.vote < 0 ? 'Downvote' : 'Vouch';
            return e
                ? { text: `${kind} on ${e.listing.name}: "${e.comment}"`, link: listingPath(e.listing.type, e.listingId) }
                : { text: 'Review (deleted)', link: null };
        }
        case 'talent': {
            const talent = await prisma.talentListing.findUnique({ where: { id }, select: { title: true } });
            return { text: `Talent: ${talent?.title ?? '(deleted)'}`, link: talent ? `/talents/${id}` : null };
        }
        case 'opportunity': {
            const project = await prisma.project.findUnique({ where: { id }, select: { title: true } });
            return { text: `Opportunity: ${project?.title ?? '(deleted)'}`, link: project ? `/opportunities/${id}` : null };
        }
        case 'event': {
            const link = satlantisEventUrl(id);
            if (link) return { text: 'Satlantis event #' + id.slice('satlantis-'.length), link };
            const event = await prisma.event.findUnique({ where: { id }, select: { title: true } });
            return { text: `Event: ${event?.title ?? '(deleted)'}`, link: event ? `/events/${id}` : null };
        }
        case 'album': {
            const album = await prisma.album.findUnique({ where: { id }, select: { title: true } });
            return { text: `Photo album: ${album?.title ?? '(deleted)'}`, link: album ? `/albums/${id}` : null };
        }
        case 'photo': {
            const photo = await prisma.albumPhoto.findUnique({ where: { id }, select: { caption: true, albumId: true, album: { select: { title: true } } } });
            return photo
                ? { text: `Photo in the album "${photo.album.title}"${photo.caption ? `: "${photo.caption}"` : ''}`, link: `/albums/${photo.albumId}` }
                : { text: 'Photo (deleted)', link: null };
        }
        default: {
            let link: string | null = null;
            try { link = `https://njump.me/${nip19.noteEncode(id)}`; } catch { /* not a note id */ }
            const quoted = snapshot ? `: "${snapshot.length > 280 ? `${snapshot.slice(0, 280)}…` : snapshot}"` : '';
            return { text: `Post${pubkey ? ` by ${nip19.npubEncode(pubkey).slice(0, 16)}…` : ''}${quoted}`, link };
        }
    }
}

async function emailModerators(reportId: string, lastToday = false): Promise<void> {
    const report = await prisma.report.findUnique({
        where: { id: reportId },
        include: { reporter: { select: { profile: { select: { name: true } } } } },
    });
    if (!report) return;
    const label = REASON_LABELS[report.reason as ReportReason] ?? report.reason;
    const what = (await describeTarget(report.targetType, report.targetId, report.targetPubkey, report.snapshot)).text;
    const link = `${config.appPublicUrl}/admin/reports`;
    const lines = [
        `New report on BIES: ${label}.`,
        what,
        `Details: ${report.details || '(none)'}`,
        `Reported by: ${report.reporter?.profile?.name || 'a member'}`,
        `Review it within 24 hours (terms of use §6): ${link}`,
        ...(lastToday ? [`That's ${MAX_MODERATION_EMAILS_PER_DAY} reports in 24 hours: no more emails today. New ones wait in the queue.`] : []),
    ];
    const escape = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    await sendEmail({
        to: config.email.moderationAddress,
        subject: `BIES report: ${label}`,
        text: lines.join('\n\n') + '\n',
        html: `<!doctype html><html><body style="font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1a1a1a;background:#ffffff;padding:24px;">${lines
            .map((l) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.5;">${escape(l)}</p>`)
            .join('')}</body></html>`,
    });
}

type Moderator = { id: string; isAdmin: boolean };

/**
 * A moderator never handles reports about themselves; an admin may. A review
 * of a listing the moderator answers for counts as about them too: they
 * mustn't be the one to take down a review of their own business.
 */
async function visibleTo(viewer: Moderator) {
    if (viewer.isAdmin) return {};
    const notThem = { OR: [{ targetUserId: null }, { targetUserId: { not: viewer.id } }] };
    const reviewsOfTheirs = await prisma.directoryEndorsement.findMany({
        where: { listing: { OR: [{ memberUserId: viewer.id }, { memberUserId: null, ownerId: viewer.id }] } },
        select: { id: true },
    });
    if (!reviewsOfTheirs.length) return notThem;
    return { AND: [notThem, { NOT: { targetType: 'endorsement', targetId: { in: reviewsOfTheirs.map((r) => r.id) } } }] };
}

export async function listReports({ status, page = 1, limit = 20, viewer }: { status?: ReportStatus; page?: number; limit?: number; viewer: Moderator }) {
    const where = { ...(status ? { status } : {}), ...(await visibleTo(viewer)) };
    const [rows, total, open] = await Promise.all([
        prisma.report.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit,
            include: {
                reporter: { select: { id: true, nostrPubkey: true, profile: { select: { name: true } } } },
                handledBy: { select: { id: true, profile: { select: { name: true } } } },
            },
        }),
        prisma.report.count({ where }),
        prisma.report.count({ where: { status: 'OPEN', ...(await visibleTo(viewer)) } }),
    ]);
    const targetUserIds = [...new Set(rows.map((r) => r.targetUserId).filter((id): id is string => !!id))];
    const targetUsers = await prisma.user.findMany({
        where: { id: { in: targetUserIds } },
        select: { id: true, isBanned: true, deletedAt: true, nostrPubkey: true, profile: { select: { name: true } } },
    });
    const byId = new Map(targetUsers.map((u) => [u.id, u]));
    const targetUser = (id: string | null) => {
        if (!id) return null;
        const u = byId.get(id);
        return u
            ? { id: u.id, name: u.profile?.name ?? '', nostrPubkey: u.nostrPubkey, isBanned: u.isBanned, deleted: !!u.deletedAt }
            : { id, name: '', nostrPubkey: null, isBanned: false, deleted: true };
    };
    const reports = await Promise.all(rows.map(async (r) => {
        const { text, link } = await describeTarget(r.targetType, r.targetId, r.targetPubkey, r.snapshot);
        return {
            id: r.id,
            targetType: r.targetType,
            targetId: r.targetId,
            targetPubkey: r.targetPubkey,
            target: text,
            link,
            targetUser: targetUser(r.targetUserId),
            // A message reported from Messages: its id and room (it stays encrypted).
            message: r.targetType === 'user' || r.targetType === 'group' ? reportedMessageOf(r.snapshot) : null,
            reason: r.reason,
            reasonLabel: REASON_LABELS[r.reason as ReportReason] ?? r.reason,
            details: r.details,
            status: r.status,
            resolution: r.resolution,
            reporter: r.reporter ? { id: r.reporter.id, name: r.reporter.profile?.name ?? '', nostrPubkey: r.reporter.nostrPubkey } : null,
            handledBy: r.handledBy ? { id: r.handledBy.id, name: r.handledBy.profile?.name ?? '' } : null,
            handledAt: r.handledAt,
            createdAt: r.createdAt,
        };
    }));
    return { reports, total, open, page, limit };
}

/** A moderator closes (or reopens) a report, with a note on what was done. */
export async function resolveReport(id: string, moderator: Moderator, status: ReportStatus, resolution: string): Promise<boolean> {
    const closing = status !== 'OPEN';
    const { count } = await prisma.report.updateMany({
        where: { id, ...(await visibleTo(moderator)) },
        data: {
            status,
            resolution: resolution.trim().slice(0, MAX_DETAILS),
            handledById: closing ? moderator.id : null,
            handledAt: closing ? new Date() : null,
        },
    });
    return count > 0;
}

/** Whether a moderator may act on this report (not one about themselves, unless an admin). */
export async function canHandleReport(id: string, moderator: Moderator): Promise<boolean> {
    return !!(await prisma.report.findFirst({ where: { id, ...(await visibleTo(moderator)) }, select: { id: true } }));
}

/** Closed reports leave after 12 months (privacy notice). */
export async function deleteOldReports(): Promise<number> {
    const { count } = await prisma.report.deleteMany({
        where: { status: { not: 'OPEN' }, handledAt: { lt: new Date(Date.now() - CLOSED_REPORT_RETENTION_MS) } },
    });
    return count;
}

// ─── Blocks ───────────────────────────────────────────────────────────────────

export type BlockResult = 'ok' | 'self' | 'not_found';

export async function blockMember(blockerId: string, blockedId: string): Promise<BlockResult> {
    if (blockerId === blockedId) return 'self';
    const target = await prisma.user.findFirst({ where: { id: blockedId, deletedAt: null }, select: { id: true } });
    if (!target) return 'not_found';
    await prisma.$transaction([
        prisma.block.upsert({
            where: { blockerId_blockedId: { blockerId, blockedId } },
            create: { blockerId, blockedId },
            update: {},
        }),
        // A follow between them ends, both ways.
        prisma.follow.deleteMany({
            where: {
                OR: [
                    { followerId: blockerId, followingId: blockedId },
                    { followerId: blockedId, followingId: blockerId },
                ],
            },
        }),
    ]);
    // The follower lists of both (follow.controller.ts busts the same keys).
    // And both bells' counts: what came from the other no longer counts.
    await Promise.all([blockerId, blockedId].flatMap((id) => [
        cache.del(`followers:${id}`),
        cache.del(`following:${id}`),
        cache.delPattern(`followers:${id}:`),
        cache.delPattern(`following:${id}:`),
        cache.del(cacheKey.notificationCount(id)),
    ])).catch(() => {});
    return 'ok';
}

export async function unblockMember(blockerId: string, blockedId: string): Promise<void> {
    await prisma.block.deleteMany({ where: { blockerId, blockedId } });
    await Promise.all([blockerId, blockedId].map((id) => cache.del(cacheKey.notificationCount(id)))).catch(() => {});
}

/** The members this member blocked: their content is hidden from them. */
export async function blockedIds(userId: string | null | undefined): Promise<string[]> {
    if (!userId) return [];
    const rows = await prisma.block.findMany({ where: { blockerId: userId }, select: { blockedId: true } });
    return rows.map((r) => r.blockedId);
}

/** Whether this member blocked another, known by id or by Nostr pubkey. */
export async function hasBlocked(blockerId: string, other: { id?: string; pubkey?: string }): Promise<boolean> {
    if (!other.id && !other.pubkey) return false;
    const found = await prisma.block.findFirst({
        where: {
            blockerId,
            blocked: other.id ? { id: other.id } : { nostrPubkey: other.pubkey },
        },
        select: { blockerId: true },
    });
    return !!found;
}

/**
 * A moderator doesn't decide on what's theirs, as with reports about
 * themselves: a listing they own or run, or one that would move to them.
 * Another moderator or an admin does. Admins can.
 */
export function moderatorsOwn(user: { id: string; isAdmin?: boolean } | null | undefined, ...memberIds: (string | null | undefined)[]): boolean {
    return !!user && !user.isAdmin && memberIds.includes(user.id);
}

/**
 * Moderators and admins: a member who blocks them still can't be contacted
 * by them, but isn't hidden from them, so reports about that member can
 * still be handled. Blocks staff make themselves work as for anyone.
 */
export function isStaffUser(user: { isAdmin?: boolean; role?: string } | null | undefined): boolean {
    return !!user && (!!user.isAdmin || user.role === 'MOD');
}

/**
 * Both ways: the members this member blocked, and those who blocked them.
 * What either side publishes is hidden from the other, as on Facebook (Mike,
 * 2026-10-13): the blocker sees nothing of the blocked member, and the
 * blocked member nothing of the blocker, without being told why. For staff,
 * only the members they blocked themselves (isStaffUser).
 */
export async function hiddenFromIds(userId: string | null | undefined, { staff = false } = {}): Promise<string[]> {
    if (!userId) return [];
    const rows = await prisma.block.findMany({
        where: staff ? { blockerId: userId } : { OR: [{ blockerId: userId }, { blockedId: userId }] },
        select: { blockerId: true, blockedId: true },
    });
    return rows.map((r) => (r.blockerId === userId ? r.blockedId : r.blockerId));
}

/** The pubkeys of the members who blocked this member: the app hides their posts too (not for staff). */
export async function blockerPubkeys(userId: string, { staff = false } = {}): Promise<string[]> {
    if (staff) return [];
    const rows = await prisma.block.findMany({ where: { blockedId: userId }, select: { blocker: { select: { nostrPubkey: true } } } });
    return rows.map((r) => r.blocker.nostrPubkey).filter(Boolean);
}

/** Whether either member blocked the other: they can't follow or message each other. */
export async function blockedEitherWay(a: string, b: string): Promise<boolean> {
    const found = await prisma.block.findFirst({
        where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
        select: { blockerId: true },
    });
    return !!found;
}

export async function listBlocks(userId: string) {
    const rows = await prisma.block.findMany({
        where: { blockerId: userId },
        orderBy: { createdAt: 'desc' },
        select: {
            createdAt: true,
            blocked: { select: { id: true, nostrPubkey: true, profile: { select: { name: true, avatar: true } } } },
        },
    });
    return rows.map((r) => ({
        id: r.blocked.id,
        nostrPubkey: r.blocked.nostrPubkey,
        name: r.blocked.profile?.name ?? '',
        avatar: r.blocked.profile?.avatar ?? '',
        blockedAt: r.createdAt,
    }));
}
