/**
 * Events controller — community events (meetups, hackathons, demo days).
 * Members only: signed-out visitors get a shared event's preview
 * (preview.controller). Who hosts, co-hosts, sponsors and edits an event:
 * services/eventPeople.service.ts.
 */

import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { z } from 'zod';
import { cache } from '../services/redis.service';
import { publishAnnouncement, publishCalendarEvent, deleteCalendarEvent, publishRSVPEvent, validateCalendarEventData } from '../services/nostr.service';
import { notifyEventRsvp, createNotification } from '../services/notification.service';
import { blockedEitherWay, hiddenFromIds, isStaffUser } from '../services/moderation.service';
import { privacyOf } from '../services/profilePrivacy';
import { isEnabled } from '../services/featureFlags.service';
import {
    EVENT_PEOPLE, MAX_PARTNERS, PartnerError, actedForIds, canDeleteEvent, canEditEvent, checkPartners,
    hostNameOf, isLiveListing, notifyNewPartners, partnerSchema, partnersFor, samePartners,
} from '../services/eventPeople.service';
import { listingsActedFor, runByWhere, runsListing } from './listingTeam.controller';
import { coverFrameSchema, frameNewCover } from '../utils/coverFrame';
import { forgetCards } from '../services/shareCard.service';
import {
    MAX_OPEN_PROPOSALS, MAX_PROPOSAL, MIN_PROPOSAL, VENUE_SELECT, confirmIfReached, openProposals, proposalStage, tellPeopleIn, venueFor, whenAndWhere,
} from '../services/eventProposals.service';
import {
    INVITE_EVENT_SELECT, InviteError, MAX_INVITES, MAX_INVITES_PER_DAY, inviteMore, sentToday, invitedMembers, myInvite, planInviteList, sendInvites, withdrawInvites,
} from '../services/eventInvites.service';
import {
    DATES_AHEAD, DATE_FIELDS, SERIES_REACH, SIX_HOURS, dateChangeProblem, dateIndex, endOfDay, hasEnded, hasOverrides, isRepeat, keyAt,
    nextOccurrence, occurrenceFor, occurrences, repeatLabel, repeatProblem, shownOccurrence, type DateChange, type Occurrence, type Series,
} from '../utils/eventRepeat';
import {
    anyChange, changeNote, dayName, dayView, differences, movedNote, tellGoingTo, timeText, usualView,
} from '../services/eventDates.service';

// ─── Validation ───────────────────────────────────────────────────────────────

// http(s) links only.
const webLink = z.string().trim().max(2000)
    .refine((v) => v === '' || /^https?:\/\//i.test(v), { message: 'Links must start with https://' });

export const createEventSchema = z.object({
    title: z.string().min(1).max(200),
    // Required, except on a proposed meetup (createEvent checks).
    description: z.string().max(20_000),
    category: z.enum(['COWORK', 'NETWORKING', 'CONFERENCE', 'WORKSHOP', 'HACKATHON', 'MEETUP', 'DEMO_DAY', 'HEALTH_FITNESS', 'FOOD_DRINK', 'EXCURSION', 'OTHER']).default('NETWORKING'),
    visibility: z.enum(['PUBLIC', 'LIMITED_SPACES', 'INVITE_ONLY', 'PRIVATE', 'DRAFT']).default('PUBLIC'),
    location: z.string().max(800).optional(), // "name, address": both fields fit
    isOnline: z.boolean().default(false),
    onlineUrl: webLink.optional(),
    startDate: z.string().max(40), // More lenient, parse in controller
    endDate: z.string().max(40).nullable().optional(), // null on an edit: no end time
    thumbnail: z.string().max(2000).optional().or(z.literal('')),
    coverFrame: coverFrameSchema.optional(),
    // The same photo's square in lists.
    thumbFrame: coverFrameSchema.optional(),
    // A BIES event's highlight card: another photo (optional) and its position.
    cardImage: z.string().max(2000).optional().or(z.literal('')),
    cardFrame: coverFrameSchema.optional(),
    // The cover as a shared link's preview shows it (shareCard.service.ts).
    shareFrame: coverFrameSchema.optional(),
    ticketUrl: webLink.optional(),
    bitcoinUrl: webLink.optional(),
    maxAttendees: z.number().int().min(1).max(100_000).optional().nullable(),
    priceSats: z.number().int().min(0).max(100_000_000).optional().nullable(), // null/0 = free (RSVP-only)
    ticketCapacity: z.number().int().positive().max(100_000).optional().nullable(),
    payoutLightningAddress: z.string().max(320).optional(),
    tags: z.array(z.string().max(60)).max(30).optional(),
    isOfficial: z.boolean().optional(),
    endorsementRequested: z.boolean().optional(),
    guestList: z.array(z.object({ name: z.string().max(200), userId: z.string().max(64).optional() })).max(500).optional(),
    locationName: z.string().max(200).optional(),
    locationAddress: z.string().max(500).optional(),
    locationMapUrl: webLink.optional(),
    galleryPhotos: z.array(z.string().max(2000).regex(/^(?:https:\/\/|\/uploads\/)/)).max(6).optional(),
    showHostedBy: z.boolean().optional(),
    customSections: z.array(z.object({
        title: z.string().max(200).default(''),
        type: z.enum(['TEXT', 'PHOTO', 'CAROUSEL', 'GRAPH']).default('TEXT'),
        placement: z.enum(['LEFT', 'RIGHT']).default('LEFT'),
        body: z.string().max(20_000).optional(),
        content: z.string().max(20_000).optional(),
        imageUrl: z.string().max(2000).optional(),
        images: z.array(z.string().max(2000)).max(50).optional(),
        graphType: z.string().max(40).optional(),
        xAxisLabel: z.string().max(200).optional(),
        yAxisLabel: z.string().max(200).optional(),
        dataPoints: z.array(z.object({ label: z.string().max(200), value: z.union([z.string().max(200), z.number()]) })).max(100).optional(),
    })).max(20).optional(),
    nostrPublish: z.enum(['none', 'bies', 'public', 'both']).default('bies'),
    // Host as a business or farm the member runs or is on the team of.
    hostListingId: z.string().max(64).nullable().optional(),
    // What tickets cost, as the host writes it ("Free", "From $25").
    priceLabel: z.string().trim().max(40).optional(),
    partners: z.array(partnerSchema).max(MAX_PARTNERS).optional(),
    // A proposed meetup: it goes ahead once this many members are going
    // (counting the proposer) by decideBy (services/eventProposals.service.ts).
    minAttendees: z.number().int().min(MIN_PROPOSAL).max(MAX_PROPOSAL).nullable().optional(),
    decideBy: z.string().max(40).nullable().optional(),
    // Where it is, when that's a business or farm on BIES (its name, address and map link).
    venueListingId: z.string().max(64).nullable().optional(),
    // An event that repeats ('' for a one-off; never a proposed meetup), and
    // the last day it may be on ("2026-12-19"; null: for good). Whether it
    // fits the first date is checked with it (utils/eventRepeat.ts).
    repeat: z.enum(['', 'WEEKLY', 'BIWEEKLY', 'MONTHLY_NTH', 'MONTHLY_LAST']).optional(),
    repeatUntil: z.string().max(40).nullable().optional(),
    // A proposed meetup's invited members (services/eventInvites.service.ts):
    // on a new one, who to invite; on an edit, everyone who should be (an
    // invite left off is taken back, unless they've answered).
    inviteeIds: z.array(z.string().min(1).max(64)).max(MAX_INVITES).optional(),
    // On an edit: the invites the form showed when it opened (only those can be taken back).
    inviteeIdsShown: z.array(z.string().min(1).max(64)).max(MAX_INVITES * 2).optional(),
});

/** POST /events/:id/invites: members to invite to a proposed meetup. */
export const inviteMembersSchema = z.object({
    userIds: z.array(z.string().min(1).max(64)).min(1).max(MAX_INVITES),
});

// Every field optional, and a field left out stays out: in zod 4, .partial()
// still fills in .default() values, which would reset what an edit didn't send.
export const updateEventSchema = createEventSchema.partial().extend({
    category: createEventSchema.shape.category.removeDefault().optional(),
    visibility: createEventSchema.shape.visibility.removeDefault().optional(),
    isOnline: createEventSchema.shape.isOnline.removeDefault().optional(),
    nostrPublish: createEventSchema.shape.nostrPublish.removeDefault().optional(),
    // A repeating event, edited at one of its dates (`occurrence`, its key):
    // for that date only, or for it and every date after (the default).
    scope: z.enum(['date', 'series']).optional(),
    occurrence: z.string().max(40).optional(),
});

/** POST /events/:id/dates/call-off and /restore: which date of a repeating event (its key). */
export const eventDateSchema = z.object({
    occurrence: z.string().max(40),
});

// Derive isPublished from visibility
function visibilityToPublished(visibility: string): boolean {
    return visibility !== 'DRAFT' && visibility !== 'PRIVATE';
}

// ─── Controllers ─────────────────────────────────────────────────────────────

const ACTIVE = { isBanned: false, deletedAt: null };
/** In the list: published, and not private or a draft. */
const LISTED = { isPublished: true, visibility: { notIn: ['PRIVATE', 'DRAFT'] } };
/** An event with no end counts as on for 6 hours after it starts (SIX_HOURS, utils/eventRepeat.ts). */
const stillOn = (now: Date) => ({ OR: [{ endDate: { gte: now } }, { endDate: null, startDate: { gte: new Date(now.getTime() - SIX_HOURS) } }] });
const over = (now: Date) => ({ OR: [{ endDate: { lt: now } }, { endDate: null, startDate: { lt: new Date(now.getTime() - SIX_HOURS) } }] });
const GOING_COUNT = { _count: { select: { attendees: { where: { status: 'GOING' } } } } };
/** Hosted as BIES's own page, while it's up: a BIES event. */
const officialListing = { isOfficial: true, status: 'active', isPublished: true };
const officialEvent = { OR: [
    { hostListing: { is: officialListing } },
    { partners: { some: { role: 'COHOST', listing: { is: officialListing } } } },
] };
/**
 * Who's behind an event, the business or farm where it is, and a repeating
 * one's dates that are different: those from SERIES_REACH ago on, which is
 * all its next date needs (one that's all over looks up its last dates:
 * withLastDates).
 */
const eventInclude = (now: Date) => ({
    ...EVENT_PEOPLE, venueListing: { select: VENUE_SELECT },
    dateChanges: { where: { occurrenceStart: { gte: new Date(now.getTime() - SERIES_REACH) } } },
});
/** Date changes one event can have ahead (each within DATES_AHEAD). */
export const MAX_DATE_CHANGES = 60;

/**
 * What only the host side changes: tickets and money, who hosts it, who sees
 * it, where people join online, and a BIES event's highlight card (BIES's team).
 */
const HOST_ONLY = [
    'showHostedBy',
    'ticketUrl', 'bitcoinUrl', 'priceLabel', 'payoutLightningAddress', 'priceSats', 'ticketCapacity',
    'visibility', 'guestList', 'hostListingId', 'isOnline', 'onlineUrl', 'cardImage', 'cardFrame',
    'minAttendees', 'decideBy',
] as const;
/** A BIES event's highlight card: only events hosted as BIES's own page have one. */
const CARD_FIELDS = ['cardImage', 'cardFrame'] as const;
const asText = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
/** Whether a value an edit sends differs from the stored one (JSON lists are stored as text, times as dates). */
const differs = (sent: unknown, stored: unknown): boolean => (stored instanceof Date
    ? new Date(String(sent)).getTime() !== stored.getTime()
    : asText(sent) !== asText(stored));
/** Tickets and money: a member's proposed meetup has none (everyone pays their own). */
const MONEY_FIELDS = ['ticketUrl', 'bitcoinUrl', 'priceSats', 'ticketCapacity', 'payoutLightningAddress'] as const;
/** At least this long between the decide-by time and the start. */
const DECIDE_BEFORE_START = 3600_000;

const EVENT_FIELDS = [
    'title', 'description', 'category', 'visibility',
    'location', 'locationName', 'locationAddress', 'locationMapUrl',
    'isOnline', 'onlineUrl', 'startDate', 'endDate',
    'thumbnail', 'coverFrame', 'thumbFrame', 'shareFrame', 'cardImage', 'cardFrame', 'ticketUrl', 'bitcoinUrl', 'priceLabel', 'maxAttendees', 'tags',
    'priceSats', 'ticketCapacity', 'payoutLightningAddress',
    'endorsementRequested', 'guestList', 'galleryPhotos', 'showHostedBy', 'customSections', 'nostrPublish',
    'minAttendees', 'decideBy', 'repeat', 'repeatUntil',
] as const;

/** The event columns a create or edit sets, in the database's form. */
function eventData(body: Record<string, any>): Record<string, any> {
    const data: Record<string, any> = {};
    for (const field of EVENT_FIELDS) if (body[field] !== undefined) data[field] = body[field];
    if (data.tags !== undefined) data.tags = JSON.stringify(data.tags);
    if (data.guestList !== undefined) data.guestList = JSON.stringify(data.guestList);
    if (data.galleryPhotos !== undefined) data.galleryPhotos = JSON.stringify(data.galleryPhotos);
    if (data.customSections !== undefined) data.customSections = JSON.stringify(data.customSections);
    if (data.startDate) data.startDate = new Date(data.startDate);
    if (data.endDate !== undefined) data.endDate = data.endDate ? new Date(data.endDate) : null;
    if (data.decideBy) data.decideBy = new Date(data.decideBy);
    // The last day it repeats on counts to its end, in El Salvador.
    if (data.repeatUntil !== undefined) data.repeatUntil = data.repeatUntil ? (endOfDay(data.repeatUntil) ?? new Date(NaN)) : null;
    return data;
}

const badDate = (d: unknown) => d instanceof Date && Number.isNaN(d.getTime());
const sameTime = (a?: Date | null, b?: Date | null) => (a ? a.getTime() : null) === (b ? b.getTime() : null);

/** Invites refused: too late (409), or not a proposal or too many (400). */
function refuseInvites(res: Response, err: InviteError): void {
    const late = err.reason === 'called_off' || err.reason === 'started';
    res.status(late ? 409 : 400).json({ error: err.message, reason: err.reason, ...err.extra });
}

/** Who called a meetup off, for the people in it. */
const calledOffBy = (actorId: string, hostId: string) => (actorId === hostId ? 'The member who proposed it called it off.' : 'It was called off.');

/** Why a proposal's numbers or deadline don't work, if they don't. */
function proposalProblem(min: number, decideBy: Date | null, start: Date, max: number | null | undefined): string | null {
    if (!decideBy || Number.isNaN(decideBy.getTime())) return 'decide_by_missing';
    if (decideBy.getTime() <= Date.now()) return 'decide_by_past';
    if (decideBy.getTime() > start.getTime() - DECIDE_BEFORE_START) return 'decide_by_after_start';
    if (max != null && max < min) return 'max_below_min';
    return null;
}

/** The event columns a tagged business or farm fills: where it is, and its photo when the event has none. */
type Venue = { id: string; name: string; location: string; mapUrl: string; photo: string; coverFrame: string; thumbFrame?: string };
/**
 * The event columns a tagged business or farm fills: where it is, its map
 * link and its photo when the event has none of its own. Moving from one
 * tagged place to another, what came from the old one is replaced.
 */
function venueData(venue: Venue, data: Record<string, any>, current?: { thumbnail?: string; locationMapUrl?: string }, old?: Venue | null) {
    data.venueListingId = venue.id;
    data.locationName = venue.name;
    data.locationAddress = venue.location || '';
    data.location = [venue.name, venue.location].filter(Boolean).join(', ');
    const fromOld = (field: 'locationMapUrl' | 'thumbnail', oldValue?: string) => !!oldValue && (data[field] ?? current?.[field]) === oldValue;
    const mapUrl = /^https?:\/\//i.test(venue.mapUrl || '') ? venue.mapUrl : '';
    if (!(data.locationMapUrl ?? current?.locationMapUrl) || fromOld('locationMapUrl', old?.mapUrl)) data.locationMapUrl = mapUrl;
    if (!(data.thumbnail ?? current?.thumbnail) || fromOld('thumbnail', old?.photo)) { data.thumbnail = venue.photo || ''; data.coverFrame = venue.photo ? (venue.coverFrame || '') : ''; data.thumbFrame = venue.photo ? (venue.thumbFrame || '') : ''; if (data.shareFrame === undefined) data.shareFrame = ''; }
}

const parseJson = (text: string | null | undefined) => { try { return JSON.parse(text || '[]'); } catch { return []; } };

/**
 * A date a member answered for that the event's dates no longer have (they
 * moved since, or it was before its first date now): as it was, with its
 * change if it had one, at the event's usual length.
 */
function formerDate(e: Dated, key: Date): Occurrence {
    const change = e.dateChanges?.find((c) => c.occurrenceStart.getTime() === key.getTime()) ?? null;
    const start = change?.startDate ?? key;
    const end = change?.endDate ?? (e.endDate ? new Date(start.getTime() + e.endDate.getTime() - e.startDate.getTime()) : null);
    return { key, startDate: start, endDate: end, change, calledOff: !!change?.calledOffAt };
}

/**
 * An event as the list shows it (no guest list, payout address or online
 * link). A repeating one shows its next date (its last, once it's all over),
 * or the date keyed `at`, as that date is (its own time, title and place
 * when it has them: dateChanged; calledOff when it was); its key is
 * `occurrence`, its first date firstStartDate.
 */
function eventCard(e: any, hidden: Set<string>, now = new Date(), at: Date | null = null) {
    // Hosted as a business that's since been taken down: neither it nor the BIES tag show.
    const { status: _status, isPublished: _published, ...listing } = isLiveListing(e.hostListing) ? e.hostListing : { status: '', isPublished: false };
    const hostListing = isLiveListing(e.hostListing) ? listing : null;
    const when = (at && (occurrenceFor(e, at) ?? (repeats(e) ? formerDate(e, at) : null))) || shownOccurrence(e, now);
    const day = dayView(e, when);
    return {
        id: e.id, title: day.title, category: e.category, visibility: e.visibility,
        startDate: when.startDate, endDate: when.endDate,
        repeat: e.repeat || '', repeatUntil: e.repeatUntil ?? null, firstStartDate: e.startDate, firstEndDate: e.endDate ?? null,
        ...(repeats(e) ? { occurrence: when.key, dateChanged: hasOverrides(when.change), calledOff: when.calledOff } : {}),
        location: day.location, locationName: day.locationName, isOnline: day.isOnline,
        thumbnail: e.thumbnail, coverFrame: e.coverFrame, thumbFrame: e.thumbFrame ?? '', shareFrame: e.shareFrame ?? '',
        // The highlight card, for BIES events (the list shows them as cards).
        ...(hostListing?.isOfficial ? { cardImage: e.cardImage, cardFrame: e.cardFrame } : {}),
        ticketUrl: e.ticketUrl, bitcoinUrl: e.bitcoinUrl, priceLabel: e.priceLabel, priceSats: e.priceSats,
        isOfficial: !!hostListing?.isOfficial || !!e.partners?.some((partner: any) => partner.role === 'COHOST' && partner.listing?.isOfficial && isLiveListing(partner.listing)), isEndorsed: e.isEndorsed, hostId: e.hostId,
        host: e.host, hostListing,
        partners: partnersFor(e.partners || [], hidden),
        goingCount: e._count?.attendees ?? 0,
        maxAttendees: e.maxAttendees,
        // A proposed meetup: where it stands, and what it needs.
        stage: proposalStage(e), minAttendees: e.minAttendees, decideBy: e.decideBy, confirmedAt: e.confirmedAt, calledOffAt: e.calledOffAt,
        venueListing: isLiveListing(e.venueListing)
            ? (({ status: _s, isPublished: _p, ...v }) => v)(e.venueListing)
            : null,
    };
}

// ─── Repeating events ────────────────────────────────────────────────────────

/** An event that repeats: members answer for one of its dates at a time. */
const repeats = (e: { repeat?: string | null }) => isRepeat(e.repeat);
type Dated = { id: string; startDate: Date; endDate: Date | null; repeat: string; repeatUntil: Date | null; dateChanges?: DateChange[] };
/** When the date an event shows starts (a repeating one's next, or last; a one-off's own): what lists sort by. */
const shownStart = (e: Dated, now: Date) => shownOccurrence(e, now).startDate;
/** That date's key: what answers for it are kept by. */
const shownKey = (e: Dated, now: Date) => shownOccurrence(e, now).key;
/** At most this many repeating events in one list (they're merged in code). */
const MAX_SERIES = 500;
/**
 * Repeating events one member can have at once: those the upcoming list
 * looks at (running, or past their last day for less than SERIES_REACH), so
 * one member's can't take the places of everyone else's (MAX_SERIES).
 */
export const MAX_REPEATING = 10;
/** Repeating events the upcoming list looks at: going on for good, or not long past their last day. */
const notLongOver = (now: Date) => ({ OR: [{ repeatUntil: null }, { repeatUntil: { gte: new Date(now.getTime() - SERIES_REACH) } }] });
/** Whether an event, as a create or edit leaves it, counts towards MAX_REPEATING. */
const countsAsRepeating = (e: { repeat?: string | null; repeatUntil?: Date | null }, now: Date) => isRepeat(e.repeat)
    && (!e.repeatUntil || e.repeatUntil.getTime() >= now.getTime() - SERIES_REACH);
/** Whether a member has as many repeating events as they can (MAX_REPEATING). */
async function repeatingFull(hostId: string, now: Date): Promise<boolean> {
    return await prisma.event.count({ where: { hostId, repeat: { not: '' }, ...notLongOver(now) } }) >= MAX_REPEATING;
}
const tooManyRepeating = (res: Response) => res.status(400).json({
    error: `You can have ${MAX_REPEATING} repeating events at once`, reason: 'too_many_repeating', max: MAX_REPEATING,
});

/**
 * How a repeating event's date is different from usual, for the notice on
 * its page: what's different (time, place, title, its words), and the date
 * as it is and as it usually is.
 */
function dateChangeOf(e: any, o: Occurrence) {
    const date = dayView(e, o);
    const usual = usualView(e, o.key);
    const pick = (v: typeof date | typeof usual) => ({
        startDate: v.startDate, endDate: v.endDate, title: v.title,
        locationName: v.locationName, locationAddress: v.locationAddress, isOnline: v.isOnline,
    });
    return { key: o.key, ...differences(date, usual), date: pick(date), usual: pick(usual) };
}

/**
 * Who's going to each repeating event's shown date: answers for its other
 * dates don't count. One-off events keep the count they came with.
 */
async function countShownDates<T extends Dated>(rows: T[], now: Date): Promise<T[]> {
    const dates = rows.filter(repeats).map((e) => ({ eventId: e.id, occurrenceStart: shownKey(e, now) }));
    if (!dates.length) return rows;
    const counts = await prisma.eventAttendee.groupBy({ by: ['eventId'], where: { status: 'GOING', OR: dates }, _count: { _all: true } });
    const going = new Map(counts.map((c) => [c.eventId, c._count._all]));
    return rows.map((e) => (repeats(e) ? { ...e, _count: { attendees: going.get(e.id) ?? 0 } } : e));
}

/**
 * A list loads a repeating event's date changes from SERIES_REACH ago on
 * (eventInclude). One that's all over shows its last date, which can be
 * older: the changes of its last year are looked up (its call-offs too, so
 * its last date is one that wasn't called off).
 */
async function withLastDates<T extends Dated>(rows: T[], now: Date): Promise<T[]> {
    const cutoff = new Date(now.getTime() - SERIES_REACH);
    const over = rows.filter((e) => repeats(e) && e.repeatUntil && e.repeatUntil.getTime() - DATES_AHEAD < cutoff.getTime() && !nextOccurrence(e, now));
    if (!over.length) return rows;
    const found = await prisma.eventDateChange.findMany({
        where: { OR: over.map((e) => ({ eventId: e.id, occurrenceStart: { gte: new Date(e.repeatUntil!.getTime() - DATES_AHEAD), lt: cutoff } })) },
    });
    if (!found.length) return rows;
    return rows.map((e) => {
        const own = found.filter((c) => c.eventId === e.id);
        return own.length ? { ...e, dateChanges: [...own, ...(e.dateChanges || [])] } : e;
    });
}

/**
 * A member's answer for the date an event shows: on a repeating event, an
 * answer for another of its dates is no answer (an invitation is for all of
 * them).
 */
function answerFor(e: Dated, row: { status: string; occurrenceStart: Date | null } | null | undefined, now: Date): string | null {
    if (!row) return null;
    if (!repeats(e) || row.status === 'INVITED') return row.status;
    return row.occurrenceStart?.getTime() === shownKey(e, now).getTime() ? row.status : null;
}

/**
 * A repeating event made a one-off at one of its dates: the one-off is that
 * date as it is, its own title, words and place included (where the edit
 * doesn't say otherwise). Somewhere else that day: not at the business or
 * farm it's usually at.
 */
function foldDate(existing: Dated & { locationName: string; locationAddress: string }, data: Record<string, any>, date: Occurrence, body: { venueListingId?: string | null }): void {
    for (const f of DATE_FIELDS) if (data[f] === undefined && date.change?.[f] != null) data[f] = date.change[f];
    if (date.change?.locationName == null && date.change?.locationAddress == null) return;
    data.location = [data.locationName ?? existing.locationName, data.locationAddress ?? existing.locationAddress].filter(Boolean).join(', ');
    if (body.venueListingId === undefined && (data.locationName ?? existing.locationName) !== existing.locationName) data.venueListingId = null;
}

/**
 * A repeating event made a one-off with its first date sent (a form for the
 * whole event shows a running series from its first date): the one-off is on
 * the date it showed, its next (or its last, once it's all over), as that
 * date is (its own time, unless the edit gives another, and what it has of
 * its own), not on a date that's long over. Another day picked stays as
 * picked.
 */
function oneOffAtShownDate(existing: Dated & { locationName: string; locationAddress: string }, data: Record<string, any>, body: { venueListingId?: string | null }, now: Date): void {
    const start: Date = data.startDate ?? existing.startDate;
    if (endOfDay(start)?.getTime() !== endOfDay(existing.startDate)?.getTime()) return;
    const date = shownOccurrence(existing, now);
    const end: Date | null = data.endDate !== undefined ? data.endDate : existing.endDate;
    if (sameTime(start, existing.startDate) && sameTime(end, existing.endDate)) {
        data.startDate = date.startDate;
        data.endDate = date.endDate;
    } else {
        // A new time: on that date, at it.
        const shift = date.key.getTime() - existing.startDate.getTime();
        data.startDate = new Date(start.getTime() + shift);
        data.endDate = end ? new Date(end.getTime() + shift) : null;
    }
    foldDate(existing, data, date, body);
}

/** How many of an event's dates from now on have a change (or are called off). */
const changesAhead = (eventId: string, now: Date) => prisma.eventDateChange.count({ where: { eventId, occurrenceStart: { gte: now } } });

/** Where a member's answer is also their invitation: invite-only and private events. */
const INVITED_BY_ROW = ['INVITE_ONLY', 'PRIVATE'];

/**
 * When an edit moves a repeating event's dates, or makes it repeat or stop,
 * the answers for its next date move with it, as answers do when a one-off
 * event moves. Answers for dates that are over stay with them. When it
 * stops repeating, the one-off keeps the answers for the date it showed (its
 * next, or its last once it was all over), and the others go (a one-off
 * counts every answer it has), except an invitation: on an invite-only or
 * private event, or for a member its host invited, the answer goes back to
 * being an invitation, so they can still say they're going.
 */
async function moveAnswers(tx: Prisma.TransactionClient, before: Dated & { visibility?: string }, after: Dated & { visibility?: string }, now: Date): Promise<void> {
    const wasNext = repeats(before) ? nextOccurrence(before, now)?.key ?? null : null;
    const willNext = repeats(after) ? nextOccurrence(after, now)?.key ?? null : null;
    const eventId = before.id;
    if (!repeats(before) && repeats(after)) {
        // A one-off still on: its answers are for the next date; one that's over, for its own.
        const on = !hasEnded({ startDate: before.startDate, endDate: before.endDate }, now);
        const target = on && willNext ? willNext : before.startDate;
        await tx.eventAttendee.updateMany({ where: { eventId, occurrenceStart: null, status: { not: 'INVITED' } }, data: { occurrenceStart: target } });
    } else if (repeats(before) && repeats(after)) {
        if (wasNext && willNext && wasNext.getTime() !== willNext.getTime()) {
            await tx.eventAttendee.updateMany({ where: { eventId, occurrenceStart: wasNext }, data: { occurrenceStart: willNext } });
        }
    } else if (repeats(before)) {
        await tx.eventAttendee.updateMany({ where: { eventId, occurrenceStart: shownKey(before, now) }, data: { occurrenceStart: null } });
        const others = await tx.eventAttendee.findMany({ where: { eventId, occurrenceStart: { not: null } }, select: { id: true, userId: true, status: true } });
        if (!others.length) return;
        const byRow = INVITED_BY_ROW.includes(before.visibility ?? '') || INVITED_BY_ROW.includes(after.visibility ?? '');
        // Members its host invited were told so (services/eventInvites.service.ts writes the same).
        const told = byRow ? [] : await tx.notification.findMany({
            where: { userId: { in: others.map((a) => a.userId) }, type: 'EVENT_RSVP', data: { contains: `"eventId":"${eventId}","inviterId":` } },
            select: { userId: true },
        });
        const invited = new Set(told.map((n) => n.userId));
        const stays = (a: { userId: string; status: string }) => byRow || a.status === 'INVITED' || invited.has(a.userId);
        const back = others.filter(stays).map((a) => a.id);
        const goes = others.filter((a) => !stays(a)).map((a) => a.id);
        if (back.length) await tx.eventAttendee.updateMany({ where: { id: { in: back } }, data: { status: 'INVITED', occurrenceStart: null } });
        if (goes.length) await tx.eventAttendee.deleteMany({ where: { id: { in: goes } } });
    }
}

/** Whether a listed host is gone for this viewer: suspended, deleted, or blocked either way. */
async function hostGone(hostId: string, hidden: Set<string>): Promise<boolean> {
    if (hidden.has(hostId)) return true;
    const host = await prisma.user.findUnique({ where: { id: hostId }, select: { isBanned: true, deletedAt: true } });
    return !host || host.isBanned || !!host.deletedAt;
}

/**
 * GET /events
 * Listed events, for members. upcoming=true: not ended yet, soonest first;
 * past=true: ended, latest first. Filters: category, search, isOfficial,
 * hostId, hostListingId. No hosts suspended or blocked either way. A
 * repeating event is one item at its next date (in past=true once it's all
 * over, at its last).
 */
export async function listEvents(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!;
        // A repeated parameter comes as a list: only single values count.
        const q = Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string')) as Record<string, string | undefined>;
        const take = Math.min(Math.max(parseInt(q.limit || '20', 10) || 20, 1), 50);
        const page = Math.max(parseInt(q.page || '1', 10) || 1, 1);
        const now = new Date();
        const hidden = await hiddenFromIds(me.id, { staff: isStaffUser(me) });

        const and: any[] = [];
        // When: one-off events by their own dates. Repeating ones are picked
        // by their next date, in code; this only leaves out what can't be on
        // (or over): a date is on no later than SERIES_REACH after its last day.
        const upcoming = q.upcoming === 'true';
        const past = q.past === 'true';
        const timed = [...(upcoming ? [stillOn(now)] : []), ...(past ? [over(now)] : [])];
        const seriesTimed = [
            ...(upcoming ? [notLongOver(now)] : []),
            // Over only with a last day (its remaining dates may all be called off, however far ahead).
            ...(past ? [{ repeatUntil: { not: null } }] : []),
        ];
        if (q.search) {
            and.push({ OR: [
                { title: { contains: q.search } },
                { description: { contains: q.search } },
                { location: { contains: q.search } },
                { hostListing: { name: { contains: q.search } } },
            ] });
        }
        if (hidden.length) and.push({ hostId: { notIn: hidden } });
        // A business or farm's page: what it hosts, and what's on there.
        if (q.atListingId) and.push({ OR: [{ hostListingId: q.atListingId }, { venueListingId: q.atListingId }] });
        if (q.isOfficial === 'true') and.push(officialEvent);
        if (q.isOfficial === 'false') and.push({ NOT: officialEvent });
        const where: any = {
            ...LISTED,
            calledOffAt: null, // a proposed meetup that didn't happen
            host: ACTIVE,
            ...(q.category ? { category: q.category.toUpperCase() } : {}),
            ...(q.hostId ? { hostId: q.hostId } : {}),
            ...(q.hostListingId ? { hostListingId: q.hostListingId } : {}),
        };
        const oneOffWhere = { ...where, repeat: '', ...(and.length || timed.length ? { AND: [...and, ...timed] } : {}) };
        const seriesWhere = { ...where, repeat: { not: '' }, ...(and.length || seriesTimed.length ? { AND: [...and, ...seriesTimed] } : {}) };

        const order = past ? 'desc' : 'asc';
        const include = { ...eventInclude(now), ...GOING_COUNT };
        // Repeating events, at the date each shows, in the list's order.
        const direction = order === 'asc' ? 1 : -1;
        const byDate = (a: Dated, b: Dated) => direction * (shownStart(a, now).getTime() - shownStart(b, now).getTime())
            || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        const found = await prisma.event.findMany({ where: seriesWhere, include, orderBy: { id: 'asc' }, take: MAX_SERIES });
        // More than that: the rest are left out of this list (logged, to raise it).
        if (found.length >= MAX_SERIES) console.warn(`[Events] The list took the first ${MAX_SERIES} repeating events; any more were left out`);
        const series = found
            .filter((e) => (!upcoming || !!nextOccurrence(e, now)) && (!past || !nextOccurrence(e, now)))
            .sort(byDate);
        // They're merged in among the one-off events: of those, the page needs
        // at most the `series.length` before its first item and its own `take`
        // (with none repeating, this is the page as the database gives it).
        const start = (page - 1) * take;
        const skip = Math.max(0, start - series.length);
        const [oneOffs, oneOffTotal] = await Promise.all([
            prisma.event.findMany({ where: oneOffWhere, orderBy: [{ startDate: order }, { id: 'asc' }], skip, take: take + series.length, include }),
            prisma.event.count({ where: oneOffWhere }),
        ]);
        const merged = [...oneOffs, ...series].sort(byDate);
        const rows = await countShownDates(await withLastDates(merged.slice(start - skip, start - skip + take), now), now);
        const total = oneOffTotal + series.length;
        const hiddenSet = new Set(hidden);
        const mine = rows.length
            ? await prisma.eventAttendee.findMany({ where: { userId: me.id, eventId: { in: rows.map((e) => e.id) } }, select: { eventId: true, status: true, occurrenceStart: true } })
            : [];
        const rsvp = new Map(mine.map((a) => [a.eventId, a]));

        const going = new Map<string, Array<{id:string;profile:{name:string;avatar:string}|null}>>();
        // Who's going, for Directory (?discovery=true): only while Directory is on.
        const discovery = req.query.discovery === 'true' && await isEnabled('directory');
        if (discovery && rows.length) {
            const people = await prisma.eventAttendee.findMany({
                where: { status:'GOING', user:{...ACTIVE,id:{notIn:hidden}},
                    OR:rows.map(e=>({eventId:e.id,...(repeats(e)?{occurrenceStart:shownKey(e,now)}:{})})) },
                select:{eventId:true,user:{select:{id:true,profile:{select:{name:true,avatar:true}}}}},
                orderBy:{joinedAt:'asc'},
            });
            for(const {eventId,user} of people){
                if(!going.has(eventId))going.set(eventId,[]);
                going.get(eventId)!.push(user);
            }
        }
        res.json({
            // My own answer (for the date shown), and who invited me to a proposed meetup I haven't answered.
            data: rows.map((e) => {
                const mineHere = rsvp.get(e.id);
                const invite = myInvite(e, mineHere?.status);
                return { ...eventCard(e, hiddenSet, now), ...(discovery?{going:going.get(e.id)||[]}:{}), rsvpStatus: answerFor(e, mineHere, now), ...(invite ? { myInvite: invite } : {}) };
            }),
            pagination: { page, limit: take, total, totalPages: Math.ceil(total / take) },
        });
    } catch (error) {
        console.error('List events error:', error);
        res.status(500).json({ error: 'Failed to list events' });
    }
}

/**
 * GET /events/my
 * List all events created by the current user (all visibilities).
 */
export async function listMyEvents(req: Request, res: Response): Promise<void> {
    try {
        const { page = '1', limit = '50' } = req.query;
        const skip = (parseInt(page as string, 10) - 1) * parseInt(limit as string, 10);
        const take = Math.min(parseInt(limit as string, 10), 100);

        // Mine: I host it myself, I act for its host business (up or down) or
        // a co-host one, or I'm a co-host.
        const me = req.user!.id;
        const acted = await actedForIds(me);
        const mineWhere = {
            OR: [
                { hostId: me, hostListingId: null },
                ...(acted.length ? [{ hostListingId: { in: acted } }] : []),
                // A business I run or am on the team of, while it's down.
                { hostListing: { is: { OR: [...runByWhere(me), { team: { some: { userId: me } } }] } } },
                { partners: { some: { role: 'COHOST', OR: [{ userId: me }, ...(acted.length ? [{ listingId: { in: acted } }] : [])] } } },
            ],
        };
        const now = new Date();
        const [found, total] = await Promise.all([
            prisma.event.findMany({
                where: mineWhere,
                orderBy: { createdAt: 'desc' },
                skip,
                take,
                // Who's going (not who's invited, interested or not going).
                include: { ...eventInclude(now), ...GOING_COUNT },
            }),
            prisma.event.count({ where: mineWhere }),
        ]);
        // A repeating event's people: those going to the date it shows.
        const events = await countShownDates(await withLastDates(found, now), now);

        // Ticket sales per hosted event (PAID only)
        const eventIds = events.map((e) => e.id);
        const ticketStats = eventIds.length > 0
            ? await prisma.ticket.groupBy({
                by: ['eventId'],
                where: { eventId: { in: eventIds }, status: 'PAID' },
                _count: { _all: true },
                _sum: { amountSats: true },
            })
            : [];
        const statsByEvent = new Map(ticketStats.map((s) => [s.eventId, s]));

        // As the list shows them; sales only for the host side.
        const parsed = await Promise.all(events.map(async (e) => {
            const hostSide = await canDeleteEvent(e, req.user, acted);
            return {
                ...eventCard(e, new Set(), now),
                maxAttendees: e.maxAttendees,
                ticketCapacity: e.ticketCapacity,
                endorsementRequested: e.endorsementRequested,
                attendeeCount: e._count.attendees,
                canDelete: hostSide,
                ...(hostSide ? {
                    ticketsSold: statsByEvent.get(e.id)?._count._all || 0,
                    revenueSats: statsByEvent.get(e.id)?._sum.amountSats || 0,
                } : {}),
            };
        }));

        res.json({
            data: parsed,
            pagination: { page: parseInt(page as string, 10), limit: take, total, totalPages: Math.ceil(total / take) },
        });
    } catch (error) {
        console.error('List my events error:', error);
        res.status(500).json({ error: 'Failed to list your events' });
    }
}

/**
 * GET /events/attending — events the current user has RSVP'd to
 */
export async function listAttendingEvents(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!;
        const take = Math.min(Math.max(parseInt(String(req.query.limit || '50'), 10) || 50, 1), 100);
        const page = Math.max(parseInt(String(req.query.page || '1'), 10) || 1, 1);
        const hidden = await hiddenFromIds(me.id, { staff: isStaffUser(me) });
        const now = new Date();
        // Not events whose host is in a block with them, suspended or gone,
        // nor invites to a meetup that was called off or missed its deadline.
        const where = {
            userId: me.id,
            status: { in: ['GOING', 'INTERESTED', 'INVITED'] },
            // Not a draft either: the host took it down, or hasn't put it up.
            event: { isPublished: true, hostId: { notIn: hidden }, host: { isBanned: false, deletedAt: null } },
            NOT: [
                { status: 'INVITED', event: { calledOffAt: { not: null } } },
                { status: 'INVITED', event: { confirmedAt: null, decideBy: { lt: new Date() } } },
            ],
        };
        const [records, total] = await Promise.all([
            prisma.eventAttendee.findMany({
                where,
                include: { event: { include: { ...eventInclude(now), ...GOING_COUNT } } },
                orderBy: { joinedAt: 'desc' },
                skip: (page - 1) * take,
                take,
            }),
            prisma.eventAttendee.count({ where }),
        ]);
        const hiddenSet = new Set(hidden);
        // An answer for a date older than the list loads: that date's change, looked up.
        const older = records.filter((a) => repeats(a.event) && a.occurrenceStart && a.occurrenceStart.getTime() < now.getTime() - SERIES_REACH);
        const olderChanges = older.length
            ? await prisma.eventDateChange.findMany({ where: { OR: older.map((a) => ({ eventId: a.eventId, occurrenceStart: a.occurrenceStart! })) } })
            : [];
        const withOlder = records.map((a) => {
            const own = olderChanges.filter((c) => c.eventId === a.eventId);
            return own.length ? { ...a.event, dateChanges: [...own, ...a.event.dateChanges] } : a.event;
        });
        const events = new Map((await countShownDates(await withLastDates(withOlder, now), now)).map((e) => [e.id, e]));
        // As the list shows them: no guest list, payout address or online link.
        // An answer for another of a repeating event's dates shows that date
        // (and whether it was called off).
        const data = records.map((a) => {
            const e = events.get(a.eventId) ?? a.event;
            const at = repeats(e) && a.occurrenceStart && a.occurrenceStart.getTime() !== shownKey(e, now).getTime() ? a.occurrenceStart : null;
            return { ...eventCard(e, hiddenSet, now, at), attendeeCount: e._count.attendees, rsvpStatus: a.status };
        });
        res.json({ data, pagination: { page, limit: take, total, totalPages: Math.ceil(total / take) } });
    } catch (error) {
        console.error('List attending events error:', error);
        res.status(500).json({ error: 'Failed to list attending events' });
    }
}

type GoingUser = { id: string; nostrPubkey: string | null; profile: { name: string; avatar: string; title: string; location: string; privacy: unknown } | null };
/**
 * Someone going, as the attendee list shows them: their name, photo and what
 * they do, and where only if their privacy setting lets members see it.
 */
const attendeeOf = (u: GoingUser, viewerId: string) => ({
    id: u.id,
    nostrPubkey: u.nostrPubkey,
    profile: u.profile && {
        name: u.profile.name,
        avatar: u.profile.avatar,
        title: u.profile.title,
        location: u.id === viewerId || privacyOf(u.profile.privacy).location === 'MEMBERS' ? u.profile.location : '',
    },
});

/**
 * GET /events/:id
 * An event for a member: who hosts it, its co-hosts and sponsors, who's
 * going. Drafts are for whoever can edit; private events for them and the
 * guests. The guest list and payout address only for whoever can edit.
 * A repeating event: at its next date as that date is, with the four from
 * it (upcomingDates, a called-off one too until it passes) and, when the
 * next is different, how (dateChange); who's going and my answer are for
 * that date.
 */
export async function getEvent(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!;
        const now = new Date();
        const found = await prisma.event.findUnique({
            where: { id: req.params.id },
            include: { ...eventInclude(now), ...GOING_COUNT },
        });
        if (!found) { res.status(404).json({ error: 'Event not found' }); return; }
        const [event] = await withLastDates([found], now);

        const acted = await actedForIds(me.id);
        const canEdit = await canEditEvent(event, me, acted);
        const hostSide = canEdit && await canDeleteEvent(event, me, acted);
        if (!canEdit) {
            const hidden = new Set(await hiddenFromIds(me.id, { staff: isStaffUser(me) }));
            const unseen = event.visibility === 'DRAFT'
                || (event.visibility === 'PRIVATE' && !(await invitedTo(event, me.id)))
                || (!isStaffUser(me) && await hostGone(event.hostId, hidden));
            if (unseen) { res.status(404).json({ error: 'Event not found' }); return; }
        }
        const hidden = new Set(await hiddenFromIds(me.id, { staff: isStaffUser(me) }));

        const when = shownOccurrence(event, now);
        const day = dayView(event, when);
        const forDate = repeats(event) ? { occurrenceStart: when.key } : {};
        const [myRsvp, ticketsSold, attendees, goingCount, invited] = await Promise.all([
            prisma.eventAttendee.findUnique({ where: { eventId_userId: { eventId: event.id, userId: me.id } }, select: { status: true, occurrenceStart: true } }),
            prisma.ticket.count({ where: { eventId: event.id, status: 'PAID' } }),
            prisma.eventAttendee.findMany({
                where: { eventId: event.id, status: 'GOING', user: ACTIVE, ...forDate },
                take: 100,
                orderBy: { joinedAt: 'asc' },
                select: { userId: true, user: { select: { id: true, nostrPubkey: true, profile: { select: { name: true, avatar: true, title: true, location: true, privacy: true } } } } },
            }),
            repeats(event) ? prisma.eventAttendee.count({ where: { eventId: event.id, status: 'GOING', ...forDate } }) : event._count.attendees,
            // Who a proposed meetup's proposer invited: theirs (and admins') only.
            hostSide && event.minAttendees ? invitedMembers(event.id, hidden) : null,
        ]);
        const invite = myInvite(event, myRsvp?.status);
        // My own place on it, which I can take off: me, or a business I act for.
        const myPartnerIds = event.partners
            .filter((p) => p.userId === me.id || (p.listingId && acted.includes(p.listingId)))
            .map((p) => p.id);

        res.json({
            ...eventCard({ ...event, _count: { attendees: goingCount } }, hidden, now),
            ...(repeats(event) ? {
                upcomingDates: occurrences(event, now, 4, { calledOff: true }).map((o) => ({
                    key: o.key, startDate: o.startDate, endDate: o.endDate, changed: hasOverrides(o.change), calledOff: o.calledOff,
                })),
                ...(hasOverrides(when.change) ? { dateChange: dateChangeOf(event, when) } : {}),
            } : {}),
            // Somewhere else that day: not the business or farm it's usually at.
            ...(day.locationName !== event.locationName || day.isOnline !== event.isOnline ? { venueListing: null } : {}),
            description: day.description,
            locationAddress: day.locationAddress,
            locationMapUrl: day.locationMapUrl,
            onlineUrl: day.onlineUrl,
            tags: parseJson(event.tags),
            galleryPhotos: parseJson(event.galleryPhotos),
            showHostedBy: event.showHostedBy,
            customSections: parseJson(event.customSections),
            maxAttendees: event.maxAttendees,
            ticketCapacity: event.ticketCapacity,
            endorsementRequested: event.endorsementRequested,
            nostrPublish: event.nostrPublish,
            going: attendees.filter((a) => !hidden.has(a.userId)).map((a) => attendeeOf(a.user, me.id)),
            rsvpStatus: answerFor(event, myRsvp, now),
            ...(invite ? { myInvite: invite } : {}),
            ...(invited ? { invited } : {}),
            ticketsSold,
            canEdit,
            canDelete: hostSide,
            myPartnerIds,
            // The tagged place, also while it isn't live (waiting for review, taken down): an edit keeps it.
            ...(canEdit ? { venueListingId: event.venueListingId } : {}),
            ...(hostSide ? { guestList: parseJson(event.guestList), payoutLightningAddress: event.payoutLightningAddress } : {}),
        });
    } catch (error) {
        console.error('Get event error:', error);
        res.status(500).json({ error: 'Failed to get event' });
    }
}


/**
 * POST /events
 * Create an event, hosted by me or as a business or farm I act for (a BIES
 * event when that's BIES's own page), with its co-hosts and sponsors.
 */
export async function createEvent(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!.id;
        const body = req.body as z.infer<typeof createEventSchema>;
        const data = eventData(body);
        // A proposed meetup: a member's, open to every member, on BIES only
        // until it's on (no feed post or Nostr calendar event for an idea).
        const proposal = body.minAttendees != null;
        if (!data.startDate || Number.isNaN(data.startDate.getTime())) {
            res.status(400).json({ error: 'Pick when it starts', reason: 'start_invalid' }); return;
        }
        if (badDate(data.endDate)) { res.status(400).json({ error: 'Pick when it ends', reason: 'end_invalid' }); return; }
        if (data.startDate && data.endDate && data.endDate.getTime() < data.startDate.getTime()) {
            res.status(400).json({ error: 'The end is before the start', reason: 'date_end_before_start' }); return;
        }
        // A repeating event: not a proposal (that's one date people say yes to).
        if (badDate(data.repeatUntil)) { res.status(400).json({ error: 'Pick the last day it repeats', reason: 'repeat_until_invalid' }); return; }
        if (data.repeat && proposal) { res.status(400).json({ error: 'A proposed meetup doesn\'t repeat', reason: 'repeat_on_proposal' }); return; }
        if (!data.repeat) delete data.repeatUntil;
        const repeatIssue = repeatProblem({ startDate: data.startDate, endDate: data.endDate, repeat: data.repeat, repeatUntil: data.repeatUntil });
        if (repeatIssue) { res.status(400).json({ error: 'Check when it repeats', reason: repeatIssue }); return; }
        // Over before it's posted (a date or time picked wrong): it would only
        // ever be in Past events. A proposed meetup's times are checked below.
        if (!proposal && !nextOccurrence({ startDate: data.startDate, endDate: data.endDate, repeat: data.repeat, repeatUntil: data.repeatUntil }, new Date())) {
            res.status(400).json({ error: 'That time is already over. Check the date and time.', reason: 'already_over' }); return;
        }
        if (countsAsRepeating(data, new Date()) && await repeatingFull(me, new Date())) { tooManyRepeating(res); return; }
        if (!proposal && !(data.description || '').trim()) {
            res.status(400).json({ error: 'Add what the event is about', reason: 'description_missing' }); return;
        }
        if (proposal) {
            const problem = proposalProblem(body.minAttendees!, data.decideBy || null, data.startDate, data.maxAttendees);
            if (problem) { res.status(400).json({ error: 'Check the numbers and the decide-by time', reason: problem }); return; }
            if (await openProposals(me) >= MAX_OPEN_PROPOSALS) {
                res.status(400).json({ error: `You can have ${MAX_OPEN_PROPOSALS} proposed meetups open at once`, reason: 'too_many_proposals', max: MAX_OPEN_PROPOSALS }); return;
            }
            for (const field of MONEY_FIELDS) delete data[field];
            data.visibility = 'PUBLIC';
            data.nostrPublish = 'none';
            delete body.hostListingId;
            delete body.partners;
        } else {
            delete data.minAttendees;
            delete data.decideBy;
        }
        if (body.venueListingId) {
            const venue = await venueFor(body.venueListingId, me);
            if (!venue) { res.status(400).json({ error: 'That business or farm isn\'t on BIES', reason: 'venue_not_found' }); return; }
            venueData(venue, data);
        }
        const nostrPublish: string = data.nostrPublish || 'none';
        const visibility = data.visibility || 'PUBLIC';
        const isPublished = visibilityToPublished(visibility);

        const hostListing = body.hostListingId ? (await listingsActedFor(me)).find((l) => l.id === body.hostListingId) : null;
        if (body.hostListingId && !hostListing) {
            res.status(403).json({ error: 'You can only host as a business you run or are on the team of', reason: 'not_your_listing' });
            return;
        }
        const partners = await checkPartners(me, body.partners || [], { hostListingId: hostListing?.id ?? null, isAdmin: !!req.user!.isAdmin });
        if (!hostListing?.isOfficial) for (const field of CARD_FIELDS) delete data[field];

        const event = await prisma.event.create({
            data: {
                ...data,
                hostId: me,
                hostListingId: hostListing?.id ?? null,
                isOfficial: !!hostListing?.isOfficial,
                isPublished,
                partners: { create: partners },
                // Whoever proposes a meetup is the first one in.
                ...(proposal ? { attendees: { create: { userId: me, status: 'GOING' } } } : {}),
            } as any,
            include: eventInclude(new Date()),
        });
        await cache.delPattern('events:');
        const hostName = hostNameOf(event);
        await notifyNewPartners(me, event, hostName, partners);

        // Announce new event on the BIES feed ("every other Saturday, from Nov 7" when it repeats)
        if (isPublished && !proposal) {
            const dateStr = event.startDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/El_Salvador' });
            const label = repeatLabel(event.repeat, event.startDate);
            const when = label ? `${label[0].toLowerCase()}${label.slice(1)}, from ${dateStr}` : `on ${dateStr}`;
            publishAnnouncement(me, `${hostName} is hosting "${event.title}" ${when}${event.location ? ` in ${event.location}` : ''}. Check it out on BIES!`, [['t', 'new-event']]).catch((err) =>
                console.error('[Nostr] Event announcement failed:', err)
            );
        }

        const nostrPublished = isPublished && nostrPublish !== 'none'
            ? await publishToNostr(me, event, nostrPublish as 'bies' | 'public' | 'both')
            : false;

        // The members its proposer invited as they posted it (a usual event's
        // guests are its guest list). It's posted either way.
        let invited = 0;
        if (proposal && body.inviteeIds?.length) {
            invited = await inviteMore(event, me, body.inviteeIds)
                .then((r) => r.invited.length)
                .catch((err) => { console.error('[Events] Invites on a new meetup failed:', err); return 0; });
        }

        res.status(201).json({ ...eventCard({ ...event, _count: { attendees: proposal ? 1 : 0 } }, new Set()), nostrPublished, ...(proposal ? { invited } : {}) });
    } catch (error) {
        if (error instanceof PartnerError) { res.status(400).json({ error: error.message, reason: error.reason }); return; }
        console.error('Create event error:', error);
        res.status(500).json({ error: 'Failed to create event' });
    }
}

/**
 * NIP-52 calendar event (kind 31923, replaceable by its d-tag), signed with
 * the host's key on BIES (custodial members only); its id is kept. A
 * repeating event goes out as its first date: NIP-52 has no repeat rule.
 */
async function publishToNostr(signerId: string, event: any, target: 'bies' | 'public' | 'both'): Promise<boolean> {
    const validationError = validateCalendarEventData({ id: event.id, title: event.title, startDate: event.startDate });
    if (validationError) {
        console.warn('[Nostr] NIP-52 validation failed:', validationError);
        return false;
    }
    try {
        const nostrEventId = await publishCalendarEvent(signerId, {
            id: event.id,
            title: event.title,
            description: event.description,
            startDate: event.startDate,
            endDate: event.endDate || undefined,
            location: event.location || undefined,
            locationName: event.locationName || undefined,
            locationAddress: event.locationAddress || undefined,
            isOnline: event.isOnline,
            onlineUrl: event.onlineUrl || undefined,
            category: event.category,
            tags: parseJson(event.tags),
            thumbnail: event.thumbnail || undefined,
            ticketUrl: event.ticketUrl || undefined,
        }, target);
        if (!nostrEventId) return false;
        await prisma.event.update({ where: { id: event.id }, data: { nostrEventId } });
        return true;
    } catch (err) {
        console.error('[Nostr] NIP-52 calendar event publish failed:', err);
        return false;
    }
}

/**
 * PUT /events/:id
 * Edit an event: its host, a co-host, the host business's people, or an
 * admin. Changing who hosts it is for its host, the host business's people
 * or an admin, and only to a business they act for. A repeating event is
 * edited at one of its dates (`occurrence`, the date the form shows): for
 * that date only (`scope: 'date'`: its time, title, words and place; the
 * members going to it are told), or for it and every date after (the
 * default; with a new time it becomes the first date, and the members going
 * to it are told). How it repeats is always the event's. When dates move,
 * what each date had of its own (a call-off, another place) moves with it.
 */
export async function updateEvent(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!.id;
        const body = req.body as z.infer<typeof updateEventSchema>;
        const existing = await prisma.event.findUnique({
            where: { id: req.params.id },
            include: { partners: EVENT_PEOPLE.partners, dateChanges: true },
        });
        if (!existing) { res.status(404).json({ error: 'Event not found' }); return; }
        const acted = await actedForIds(me);
        if (!(await canEditEvent(existing, req.user, acted))) {
            res.status(403).json({ error: 'Not authorized' }); return;
        }
        const hostSide = await canDeleteEvent(existing, req.user, acted);
        // The co-hosts and sponsors this editor sees. The others (suspended,
        // blocked either way, a listing that's down) stay as they are.
        const hidden = new Set(await hiddenFromIds(me, { staff: isStaffUser(req.user!) }));
        const shown = partnersFor(existing.partners, hidden);

        const data = eventData(body);
        if (body.description !== undefined && !body.description.trim() && !existing.minAttendees) {
            res.status(400).json({ error: 'Add what the event is about', reason: 'description_missing' }); return;
        }
        if (data.startDate !== undefined && (!data.startDate || Number.isNaN(data.startDate.getTime()))) {
            res.status(400).json({ error: 'Pick when it starts', reason: 'start_invalid' }); return;
        }
        if (badDate(data.endDate)) { res.status(400).json({ error: 'Pick when it ends', reason: 'end_invalid' }); return; }
        if (data.startDate && data.endDate && data.endDate.getTime() < data.startDate.getTime()) {
            res.status(400).json({ error: 'The end is before the start', reason: 'date_end_before_start' }); return;
        }
        // Repeating: the rule, first date and last day as the edit leaves
        // them, checked when one of them is sent. Never on a proposal.
        if (badDate(data.repeatUntil)) { res.status(400).json({ error: 'Pick the last day it repeats', reason: 'repeat_until_invalid' }); return; }

        const now = new Date();
        // An edit that doesn't name one of a repeating event's dates (from an
        // app made before dates could change: iOS up to build 17, Android up
        // to 8) sends the event as its page showed it: at its next date, as
        // that date is. What's that date's own stays its own (it isn't the
        // event's), and with a next date it's an edit of that date and every
        // date after, so no date's change or call-off is lost and its first
        // date stays where it is. Sent from its first date (a form for the
        // whole event, while that date is over), it's the event's as it was.
        if (repeats(existing) && body.occurrence === undefined) {
            const showing = shownOccurrence(existing, now);
            const its = dayView(existing, showing);
            for (const f of DATE_FIELDS) if (showing.change?.[f] != null && data[f] === its[f]) delete data[f];
            const ownPlace = showing.change?.locationName != null || showing.change?.locationAddress != null;
            if (ownPlace && data.location === its.location) delete data.location;
            const next = nextOccurrence(existing, now);
            const day = (d: Date) => endOfDay(d)?.getTime();
            const fromFirst = data.startDate !== undefined && day(data.startDate) === day(existing.startDate) && next?.key.getTime() !== existing.startDate.getTime();
            if (next && !fromFirst) {
                body.occurrence = next.key.toISOString();
                body.scope = 'series';
            } else if (data.startDate !== undefined && sameTime(data.startDate, showing.startDate) && (data.endDate === undefined || sameTime(data.endDate, showing.endDate))) {
                delete data.startDate;
                delete data.endDate;
            }
        }
        if (!hostSide) {
            // Co-hosts edit what the event is; its tickets and money, who hosts
            // it, who sees it and where people join online stay with the host
            // side, for every date and for one. Unchanged copies pass: as the
            // event has them, or, edited at a date, as that date has them.
            // Taken out before what an edit does to a date or the event is
            // worked out, so neither gets them.
            const at = repeats(existing) && body.occurrence !== undefined && !Number.isNaN(new Date(body.occurrence).getTime())
                ? occurrenceFor(existing, new Date(body.occurrence)) : null;
            const its: Record<string, unknown> | null = at ? dayView(existing, at) : null;
            const same = (f: string) => (its && f in its
                ? !differs(body[f as keyof typeof body], its[f])
                : !differs(body[f as keyof typeof body], existing[f as keyof typeof existing]));
            const changed = HOST_ONLY.find((f) => body[f] !== undefined && !same(f))
                ?? (body.partners !== undefined && !samePartners(body.partners, shown) ? 'partners' : undefined);
            if (changed) {
                res.status(403).json({ error: 'Only the host can change tickets, co-hosts, sponsors or who sees the event', reason: 'host_only', field: changed });
                return;
            }
            for (const field of HOST_ONLY) delete data[field];
            delete data.nostrPublish;
        }

        // A repeating event edited at one of its dates. What's as that date
        // shows already isn't an edit (and mustn't reach the event: another
        // date's place). For that date only, what changed is kept for it
        // (dateEdit) and the rest is the event's; for it and every date after,
        // the event changes from it (seriesFrom).
        let dateEdit: { key: Date; before: Occurrence; row: Record<string, any> } | null = null;
        let seriesFrom: { key: Date; keysMoved: boolean; cleared: string[]; offset: number } | null = null;
        if (repeats(existing) && body.occurrence !== undefined) {
            const key = new Date(body.occurrence);
            const date = Number.isNaN(key.getTime()) ? null : occurrenceFor(existing, key);
            if (!date) { res.status(400).json({ error: 'That date isn\'t one of this event\'s', reason: 'date_not_found' }); return; }
            if (hasEnded(date, now)) { res.status(409).json({ error: 'That date is over', reason: 'date_over' }); return; }
            const shownDay = dayView(existing, date);
            const sent = body as Record<string, unknown>;
            for (const f of DATE_FIELDS) if (data[f] !== undefined && data[f] === shownDay[f]) { delete data[f]; delete sent[f]; }
            delete data.location; // the one-line place follows its name and address
            const timeEdited = (data.startDate !== undefined && !sameTime(data.startDate, date.startDate))
                || (data.endDate !== undefined && !sameTime(data.endDate, date.endDate));
            // How it repeats is the event's: a change to it is for every date.
            const repeatChanged = data.repeat !== undefined && data.repeat !== existing.repeat;
            const ruleChanged = repeatChanged || (data.repeatUntil !== undefined && !sameTime(data.repeatUntil, existing.repeatUntil));
            if (body.scope === 'date' && !ruleChanged) {
                // Up to a year ahead: further on, it's the event's.
                if (key.getTime() > now.getTime() + DATES_AHEAD) {
                    res.status(400).json({ error: 'Dates can be changed up to a year ahead', reason: 'date_too_far' }); return;
                }
                // Its own time: a new start keeps its length, unless it has a new end too.
                const start = timeEdited ? (data.startDate ?? date.startDate) : date.startDate;
                const end = !timeEdited ? date.endDate
                    : data.endDate !== undefined ? data.endDate
                        : date.endDate ? new Date(start.getTime() + date.endDate.getTime() - date.startDate.getTime()) : null;
                const problem = timeEdited
                    ? dateChangeProblem(existing, key, start, end) ?? (hasEnded({ startDate: start, endDate: end }, now) ? 'date_over' : null)
                    : null;
                if (problem) { res.status(400).json({ error: 'Check the date\'s time', reason: problem }); return; }
                // What it has of its own: a value that's the event's own is none.
                const usual = usualView(existing, key);
                const c = date.change;
                const row: Record<string, any> = {
                    startDate: c?.startDate ?? null, endDate: c?.endDate ?? null, calledOffAt: c?.calledOffAt ?? null,
                    ...Object.fromEntries(DATE_FIELDS.map((f) => [f, c?.[f] ?? null])),
                };
                if (timeEdited) {
                    row.startDate = sameTime(start, usual.startDate) ? null : start;
                    // An end of its own whenever it starts at its own time (so the end can't drift).
                    row.endDate = row.startDate || !sameTime(end, usual.endDate) ? end : null;
                }
                for (const f of DATE_FIELDS) if (data[f] !== undefined) row[f] = data[f] === usual[f] ? null : data[f];
                // A date that had nothing of its own gets a change: within as many as an event can have ahead.
                if (!c && hasOverrides(row as DateChange) && await changesAhead(existing.id, now) >= MAX_DATE_CHANGES) {
                    res.status(400).json({ error: `An event can have ${MAX_DATE_CHANGES} changed dates ahead`, reason: 'too_many_date_changes', max: MAX_DATE_CHANGES });
                    return;
                }
                dateEdit = { key, before: date, row };
                // The rest of the edit (its photo, tickets…) is the event's.
                for (const f of [...DATE_FIELDS, 'startDate', 'endDate', 'repeat', 'repeatUntil']) delete data[f];
            } else {
                // From this date on: only the next date can be (those before it
                // are over; from a later one, the dates between would be left behind).
                if (nextOccurrence(existing, now)?.key.getTime() !== key.getTime()) {
                    res.status(400).json({ error: 'Only the next date changes the dates after it', reason: 'date_not_next' }); return;
                }
                if (timeEdited) {
                    // A new time: this date is the first now, at that time.
                    const start: Date = data.startDate ?? date.startDate;
                    data.startDate = start;
                    if (data.endDate === undefined) data.endDate = date.endDate ? new Date(start.getTime() + date.endDate.getTime() - date.startDate.getTime()) : null;
                } else if (repeatChanged && data.repeat) {
                    // A new rule: from this date, at its usual time.
                    data.startDate = key;
                    data.endDate = existing.endDate ? new Date(key.getTime() + existing.endDate.getTime() - existing.startDate.getTime()) : null;
                } else if (repeatChanged) {
                    // A one-off: this date, as it is.
                    data.startDate = date.startDate;
                    data.endDate = date.endDate;
                } else {
                    // Its dates stay where they are (its first date too).
                    delete data.startDate;
                    delete data.endDate;
                }
                if (repeatChanged && !data.repeat) foldDate(existing, data, date, body);
                if (data.locationName !== undefined || data.locationAddress !== undefined) {
                    data.location = [data.locationName ?? existing.locationName, data.locationAddress ?? existing.locationAddress].filter(Boolean).join(', ');
                }
                seriesFrom = {
                    key,
                    // Another time, weekday or rule: its dates from here are other dates.
                    keysMoved: repeatChanged || (data.startDate !== undefined && !sameTime(data.startDate, key)),
                    // What's the event's from this date on is no longer this date's own.
                    cleared: [...DATE_FIELDS.filter((f) => data[f] !== undefined), ...(timeEdited ? ['startDate', 'endDate'] : [])],
                    // When its dates move, this date is the first: the one after it the second…
                    offset: -(dateIndex(existing, key) ?? 0),
                };
            }
        }
        const repeat = data.repeat ?? existing.repeat;
        if (repeat && existing.minAttendees != null) {
            res.status(400).json({ error: 'A proposed meetup doesn\'t repeat', reason: 'repeat_on_proposal' }); return;
        }
        if (!repeat) {
            if (data.repeatUntil !== undefined || existing.repeatUntil) data.repeatUntil = null;
            // Made a one-off from its first date (a form for the whole event): on the date it showed.
            if (repeats(existing) && !seriesFrom) oneOffAtShownDate(existing, data, body, now);
        } else if (['repeat', 'startDate', 'endDate', 'repeatUntil'].some((f) => data[f] !== undefined)) {
            const repeatIssue = repeatProblem({
                startDate: data.startDate ?? existing.startDate,
                endDate: data.endDate !== undefined ? data.endDate : existing.endDate,
                repeat,
                repeatUntil: data.repeatUntil !== undefined ? data.repeatUntil : existing.repeatUntil,
            });
            if (repeatIssue) { res.status(400).json({ error: 'Check when it repeats', reason: repeatIssue }); return; }
            // Made to repeat (again, or for longer): one more of its host's repeating events.
            const after = { repeat, repeatUntil: data.repeatUntil !== undefined ? data.repeatUntil : existing.repeatUntil };
            if (countsAsRepeating(after, now) && !countsAsRepeating(existing, now) && await repeatingFull(existing.hostId, now)) {
                tooManyRepeating(res); return;
            }
        }
        // A proposal's number and deadline change only while it's still a
        // proposal (and never to nothing); a usual event doesn't become one.
        // A member's meetup has no tickets.
        const stageBefore = proposalStage(existing);
        if (stageBefore) {
            for (const field of MONEY_FIELDS) delete data[field];
            // Open to every member, on BIES only, hosted by the member.
            delete data.visibility;
            delete data.nostrPublish;
            delete body.hostListingId;
            delete body.partners;
        }
        if (stageBefore === 'proposed') {
            if (body.minAttendees === null || body.decideBy === null) {
                res.status(400).json({ error: 'Check the numbers and the decide-by time', reason: 'decide_by_missing' }); return;
            }
            const min = data.minAttendees ?? existing.minAttendees!;
            const decideBy = data.decideBy ?? existing.decideBy;
            const start = data.startDate ?? existing.startDate;
            const max = data.maxAttendees !== undefined ? data.maxAttendees : existing.maxAttendees;
            // Checked when one of them changes (the form sends them all on every edit).
            const touched = (data.minAttendees !== undefined && data.minAttendees !== existing.minAttendees)
                || (data.decideBy !== undefined && !sameTime(data.decideBy, existing.decideBy))
                || (data.startDate !== undefined && !sameTime(data.startDate, existing.startDate))
                || (data.maxAttendees !== undefined && (data.maxAttendees ?? null) !== existing.maxAttendees);
            const problem = touched ? proposalProblem(min, decideBy, start, max) : null;
            if (problem) { res.status(400).json({ error: 'Check the numbers and the decide-by time', reason: problem }); return; }
        } else {
            delete data.minAttendees;
            delete data.decideBy;
        }
        if (body.venueListingId !== undefined && (body.venueListingId || null) !== existing.venueListingId) {
            if (body.venueListingId) {
                const venue = await venueFor(body.venueListingId, me);
                if (!venue) { res.status(400).json({ error: 'That business or farm isn\'t on BIES', reason: 'venue_not_found' }); return; }
                const old = existing.venueListingId
                    ? await prisma.directoryListing.findUnique({ where: { id: existing.venueListingId }, select: VENUE_SELECT })
                    : null;
                venueData(venue, data, existing, old);
            } else {
                data.venueListingId = null;
            }
        }
        frameNewCover(data, 'thumbnail', existing.thumbnail, ['coverFrame', 'thumbFrame']);
        // Its link preview's framing belongs to the old cover too.
        if (data.thumbnail !== undefined && data.thumbnail !== (existing.thumbnail ?? '') && data.shareFrame === undefined) data.shareFrame = '';
        const nostrPublish: string = data.nostrPublish || 'none';
        if (data.visibility !== undefined) data.isPublished = visibilityToPublished(data.visibility);

        let hostListingId = existing.hostListingId;
        if (hostSide && body.hostListingId !== undefined && (body.hostListingId || null) !== existing.hostListingId) {
            // Off its business: the member who made it, the one who runs the business, or an admin.
            const from = existing.hostListingId
                ? await prisma.directoryListing.findUnique({ where: { id: existing.hostListingId }, select: { ownerId: true, memberUserId: true, isOwnBusiness: true, addedAs: true } })
                : null;
            if (from && !req.user!.isAdmin && me !== existing.hostId && !runsListing(from, me)) {
                res.status(403).json({ error: 'Only who made this event, or who runs the business, can move it', reason: 'host_only' });
                return;
            }
            hostListingId = body.hostListingId || null;
            const listing = hostListingId ? (await listingsActedFor(me)).find((l) => l.id === hostListingId) : null;
            if (hostListingId && !listing) {
                res.status(403).json({ error: 'You can only host as a business you run or are on the team of', reason: 'not_your_listing' });
                return;
            }
            data.hostListingId = hostListingId;
            data.isOfficial = !!listing?.isOfficial;
            data.hostId = me; // whoever moves it is its host from now on
        }
        // The highlight card is BIES's: only while it's hosted as BIES's own page.
        const host = hostListingId ? await prisma.directoryListing.findUnique({ where: { id: hostListingId }, select: { isOfficial: true } }) : null;
        if (!host?.isOfficial) for (const field of CARD_FIELDS) delete data[field];
        // The card shows its own photo, or the cover: another photo there starts centred.
        const cardPhoto = (e: { cardImage?: string; thumbnail?: string }) => e.cardImage || e.thumbnail || '';
        if (data.cardFrame === undefined && cardPhoto({ ...existing, ...data }) !== cardPhoto(existing)) data.cardFrame = '';
        const partners = hostSide && body.partners !== undefined
            ? await checkPartners(me, body.partners, { hostListingId, eventId: existing.id, isAdmin: !!req.user!.isAdmin, acted })
            : null;
        const unseen = existing.partners.filter((p) => !shown.some((v) => v.id === p.id)).map((p) => p.id);
        // A proposed meetup's invite list, from its proposer (or an admin):
        // checked before anything saves, sent once it has.
        let invitePlan: { add: string[]; remove: string[] } | null = null;
        if (body.inviteeIds !== undefined && hostSide && stageBefore) {
            try {
                invitePlan = await planInviteList({
                    ...existing, startDate: data.startDate ?? existing.startDate, decideBy: data.decideBy ?? existing.decideBy,
                }, me, body.inviteeIds, body.inviteeIdsShown);
            } catch (err) {
                if (err instanceof InviteError) { refuseInvites(res, err); return; }
                throw err;
            }
        }

        const event = await prisma.$transaction(async (tx) => {
            if (partners) {
                await tx.eventPartner.deleteMany({ where: { eventId: existing.id, id: { notIn: unseen } } });
                if (partners.length) await tx.eventPartner.createMany({ data: partners.map((p) => ({ ...p, eventId: existing.id })) });
            }
            if (repeats(existing)) await changeDates(tx, existing, data, dateEdit, seriesFrom, now);
            const updated = await tx.event.update({ where: { id: existing.id }, data, include: eventInclude(now) });
            // Taken off a private event's guest list: their answer goes too,
            // since an answer is what lets a guest see the event (invitedTo).
            if (data.guestList !== undefined && (updated.visibility === 'PRIVATE' || updated.visibility === 'INVITE_ONLY')) {
                const kept = new Set(guestIds(updated.guestList));
                const removed = guestIds(existing.guestList).filter((id) => !kept.has(id));
                if (removed.length) await tx.eventAttendee.deleteMany({ where: { eventId: existing.id, userId: { in: removed } } });
            }
            // One date's change moves no answers: the event's dates stay where they were.
            if (!dateEdit && (repeats(existing) || repeats(updated))) await moveAnswers(tx, existing, updated, now);
            return updated;
        });
        await Promise.all([cache.delPattern('events:'), cache.del(`preview:events:${existing.id}`)]);
        // Its link preview's picture goes when it stops being shared, or shows a cover it no longer has.
        if (!visibilityToPublished(event.visibility) || (event.thumbnail ?? '') !== (existing.thumbnail ?? '')) await forgetCards(existing.id);
        if (partners) await notifyNewPartners(me, event, hostNameOf(event), partners, existing.partners);
        // A lower number may be met already.
        if (data.minAttendees !== undefined) await confirmIfReached(event.id).catch(() => false);
        // A meetup's people hear when it moves, or changes place.
        const moved = data.startDate !== undefined && data.startDate.getTime() !== existing.startDate.getTime();
        // Somewhere else: another business, or another name. Tagging the
        // business it was at already (typed in before) isn't a move.
        const placeName = (name?: string | null) => (name || '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
        const retagged = !!existing.venueListingId && !!event.venueListingId && existing.venueListingId !== event.venueListingId;
        const elsewhere = retagged || placeName(event.locationName) !== placeName(existing.locationName);
        if (stageBefore && stageBefore !== 'calledOff' && (moved || elsewhere)) {
            await tellPeopleIn(event.id, event.hostId, {
                title: `Changed: "${event.title}"`,
                body: `Now ${whenAndWhere(event)}.`,
                status: 'CHANGED',
            }, me);
        }
        // Who's going to a date that's now different hears how: one date's
        // change, or the next date moved with every date after it.
        if (dateEdit) await tellDateChanged(existing, event, dateEdit, me);
        else if (repeats(existing) && repeats(event)) await tellNextMoved(existing, event, now, me);
        // Then the invites (as it is now): taken back quietly, new ones told.
        const invites = invitePlan
            ? { withdrawn: await withdrawInvites(event.id, invitePlan.remove), invited: (await sendInvites(event, invitePlan.add, me)).length }
            : null;

        // On Nostr, under the host's key: gone when it stops being public,
        // otherwise replaced (kind 31923 by its d-tag), on the host's own edit.
        let nostrPublished = false;
        const wasPublic = visibilityToPublished(existing.visibility);
        if (wasPublic && !event.isPublished && existing.nostrEventId) {
            const prevTarget = (existing.nostrPublish || 'bies') as 'bies' | 'public' | 'both';
            deleteCalendarEvent(existing.hostId, existing.nostrEventId, event.id, prevTarget).catch((err) =>
                console.error('[Nostr] NIP-09 deletion on visibility change failed:', err)
            );
            await prisma.event.update({ where: { id: event.id }, data: { nostrEventId: '', nostrPublish: 'none' } });
        } else if (nostrPublish !== 'none' && event.isPublished && me === existing.hostId) {
            nostrPublished = await publishToNostr(existing.hostId, event, nostrPublish as 'bies' | 'public' | 'both');
        }

        res.json({ ...eventCard(event, new Set()), nostrPublished, ...(invites || {}) });
    } catch (error) {
        if (error instanceof PartnerError) { res.status(400).json({ error: error.message, reason: error.reason }); return; }
        console.error('Update event error:', error);
        res.status(500).json({ error: 'Failed to update event' });
    }
}

/**
 * A repeating event's date changes, as an edit leaves them: that date's own
 * (one date), none once it stops repeating, and when its dates move (another
 * time, weekday or rule) the ones still ahead move with them (moveDateChanges).
 * From the date edited on, what's now the event's own is no longer the date's.
 */
async function changeDates(
    tx: Prisma.TransactionClient, existing: Dated & { dateChanges: DateChange[] }, data: Record<string, any>,
    dateEdit: { key: Date; row: Record<string, any> } | null,
    seriesFrom: { key: Date; keysMoved: boolean; cleared: string[]; offset: number } | null, now: Date,
): Promise<void> {
    const eventId = existing.id;
    const at = (key: Date) => ({ eventId_occurrenceStart: { eventId, occurrenceStart: key } });
    if (dateEdit) {
        const { key, row } = dateEdit;
        if (hasOverrides(row as DateChange) || row.calledOffAt) await tx.eventDateChange.upsert({ where: at(key), create: { eventId, occurrenceStart: key, ...row }, update: row });
        else await tx.eventDateChange.deleteMany({ where: { eventId, occurrenceStart: key } });
        return;
    }
    if (!isRepeat(data.repeat ?? existing.repeat)) { await tx.eventDateChange.deleteMany({ where: { eventId } }); return; }
    const after: Series = {
        startDate: data.startDate ?? existing.startDate,
        endDate: data.endDate !== undefined ? data.endDate : existing.endDate,
        repeat: data.repeat ?? existing.repeat,
        repeatUntil: data.repeatUntil !== undefined ? data.repeatUntil : existing.repeatUntil,
    };
    if (seriesFrom) {
        if (seriesFrom.keysMoved) { await moveDateChanges(tx, existing, after, seriesFrom.key, seriesFrom.offset, seriesFrom); return; }
        const own = existing.dateChanges.find((c) => c.occurrenceStart.getTime() === seriesFrom.key.getTime());
        if (!own || !seriesFrom.cleared.length) return;
        const cleared = Object.fromEntries(seriesFrom.cleared.map((f) => [f, null]));
        const left = { ...own, ...cleared };
        if (hasOverrides(left) || left.calledOffAt) await tx.eventDateChange.update({ where: at(seriesFrom.key), data: cleared });
        else await tx.eventDateChange.delete({ where: at(seriesFrom.key) });
        return;
    }
    // Edited as a whole (not at a date): when its dates move, those still ahead move with them, each keeping its place.
    const moved = (data.repeat !== undefined && data.repeat !== existing.repeat) || (data.startDate !== undefined && !sameTime(data.startDate, existing.startDate));
    if (moved) await moveDateChanges(tx, existing, after, nextOccurrence(existing, now)?.key ?? now, 0, null);
}

/**
 * When an edit moves a repeating event's dates from one date on (`from`),
 * what those dates had of their own moves with them, so a date called off
 * stays called off and one somewhere else stays there. With the same rule,
 * each date keeps its place (the third date after the one edited is the
 * third after it still: `offset` from its old place) and loses only a time
 * of its own (the new time is every date's); with another rule, a date keeps
 * what it had where the new rule has the same date, and its own time where
 * that still fits. A date with no place in the new dates (past the last day)
 * goes. `edited`: the date the edit was made at, which loses what's now the
 * event's (`cleared`).
 */
async function moveDateChanges(
    tx: Prisma.TransactionClient, before: Dated & { dateChanges: DateChange[] }, after: Series, from: Date, offset: number,
    edited: { key: Date; cleared: string[] } | null,
): Promise<void> {
    const rows = before.dateChanges.filter((c) => c.occurrenceStart.getTime() >= from.getTime());
    if (!rows.length) return;
    const sameRule = before.repeat === after.repeat;
    const moved: { key: Date; row: Record<string, any> }[] = [];
    for (const c of rows) {
        const index = sameRule ? dateIndex(before, c.occurrenceStart) : null;
        const key = sameRule
            ? (index === null ? null : keyAt(after, index + offset))
            : (occurrenceFor(after, c.occurrenceStart) ? c.occurrenceStart : null);
        if (!key) continue;
        const row: Record<string, any> = {
            calledOffAt: c.calledOffAt ?? null, startDate: null, endDate: null,
            ...Object.fromEntries(DATE_FIELDS.map((f) => [f, c[f] ?? null])),
        };
        const ownTime = c.startDate ?? null;
        if (!sameRule && ownTime && !dateChangeProblem(after, key, ownTime, c.endDate ?? null)) {
            row.startDate = ownTime;
            row.endDate = c.endDate ?? null;
        }
        if (edited && c.occurrenceStart.getTime() === edited.key.getTime()) for (const f of edited.cleared) row[f] = null;
        if (hasOverrides(row as DateChange) || row.calledOffAt) moved.push({ key, row });
    }
    await tx.eventDateChange.deleteMany({ where: { eventId: before.id, occurrenceStart: { in: rows.map((c) => c.occurrenceStart) } } });
    for (const { key, row } of moved) {
        await tx.eventDateChange.upsert({
            where: { eventId_occurrenceStart: { eventId: before.id, occurrenceStart: key } },
            create: { eventId: before.id, occurrenceStart: key, ...row },
            update: row,
        });
    }
}

/**
 * An edit of every date that moved the next one (another time or day): the
 * members going to it (their answers moved with it) hear its new time.
 */
async function tellNextMoved(existing: Dated, event: any, now: Date, me: string): Promise<void> {
    const was = nextOccurrence(existing, now);
    const is = nextOccurrence(event, now);
    if (!was || !is || (sameTime(was.startDate, is.startDate) && sameTime(was.endDate, is.endDate))) return;
    await tellGoingTo(event.id, is.key, {
        title: `${event.title}: ${dayName(was.key)} changed`,
        body: movedNote(was, is),
        status: 'DATE_CHANGED',
    }, me);
}

/** The members going to a date that an edit for it changed hear what's different (only what this edit changed). */
async function tellDateChanged(existing: any, event: any, dateEdit: { key: Date; before: Occurrence }, me: string): Promise<void> {
    const after = occurrenceFor(event, dateEdit.key);
    if (!after) return;
    const was = dayView(existing, dateEdit.before);
    const now = dayView(event, after);
    const changed = differences(was, now);
    if (!anyChange(changed)) return;
    await tellGoingTo(event.id, dateEdit.key, {
        title: `${event.title}: ${dayName(dateEdit.key)} changed`,
        body: changeNote(dateEdit.key, now, usualView(event, dateEdit.key), changed),
        status: 'DATE_CHANGED',
    }, me);
}

/**
 * DELETE /events/:id
 * Delete an event (host or admin).
 */
export async function deleteEvent(req: Request, res: Response): Promise<void> {
    try {
        const existing = await prisma.event.findUnique({
            where: { id: req.params.id },
            select: {
                id: true, title: true, hostId: true, hostListingId: true, nostrEventId: true, nostrPublish: true,
                minAttendees: true, confirmedAt: true, calledOffAt: true, startDate: true,
            },
        });

        if (!existing) { res.status(404).json({ error: 'Event not found' }); return; }
        if (!(await canDeleteEvent(existing, req.user))) {
            res.status(403).json({ error: 'Not authorized' }); return;
        }
        // A meetup people are in, still ahead: they're told (with no page to open after).
        const stage = proposalStage(existing);
        if ((stage === 'proposed' || stage === 'on') && existing.startDate.getTime() > Date.now()) {
            await tellPeopleIn(existing.id, existing.hostId, {
                title: `Called off: "${existing.title}"`,
                body: calledOffBy(req.user!.id, existing.hostId),
                status: 'CALLED_OFF',
                link: false,
            }, req.user!.id);
        }

        // Delete NIP-52 calendar event from Nostr relays before removing from DB
        if (existing.nostrEventId && existing.nostrPublish !== 'none') {
            deleteCalendarEvent(
                existing.hostId,
                existing.nostrEventId,
                req.params.id,
                (existing.nostrPublish || 'bies') as 'bies' | 'public' | 'both'
            ).catch((err) =>
                console.error('[Nostr] NIP-09 deletion on event delete failed:', err)
            );
        }

        await prisma.event.delete({ where: { id: req.params.id } });
        await Promise.all([cache.delPattern('events:'), cache.del(`preview:events:${existing.id}`)]);
        await forgetCards(existing.id); // its link preview's picture

        res.json({ message: 'Event deleted' });
    } catch (error) {
        console.error('Delete event error:', error);
        res.status(500).json({ error: 'Failed to delete event' });
    }
}

/**
 * DELETE /events/:id/partners/:partnerId
 * Take a co-host or sponsor off: whoever can edit the event, the member
 * named, or anyone acting for the business named.
 */
export async function removePartner(req: Request, res: Response): Promise<void> {
    try {
        const me = req.user!.id;
        const partner = await prisma.eventPartner.findFirst({
            where: { id: req.params.partnerId, eventId: req.params.id },
            include: { event: { select: { id: true, hostId: true, hostListingId: true } } },
        });
        if (!partner) { res.status(404).json({ error: 'Not found' }); return; }
        const acted = await actedForIds(me);
        const allowed = partner.userId === me
            || (!!partner.listingId && acted.includes(partner.listingId))
            || await canDeleteEvent(partner.event, req.user, acted);
        if (!allowed) { res.status(403).json({ error: 'Not authorized' }); return; }
        await prisma.eventPartner.delete({ where: { id: partner.id } });
        await Promise.all([cache.delPattern('events:'), cache.del(`preview:events:${partner.event.id}`)]);
        res.json({ removed: true });
    } catch (error) {
        console.error('Remove event partner error:', error);
        res.status(500).json({ error: 'Failed to take the name off' });
    }
}

/**
 * PUT /events/:id/endorse
 * Endorse a community event (admin only).
 */
export async function endorseEvent(req: Request, res: Response): Promise<void> {
    try {
        if (!req.user!.isAdmin) {
            res.status(403).json({ error: 'Admin only' }); return;
        }

        const { endorse = true } = req.body;

        const event = await prisma.event.update({
            where: { id: req.params.id },
            data: { isEndorsed: Boolean(endorse) },
        });

        await cache.delPattern('events:');
        res.json({ ...event, tags: JSON.parse(event.tags || '[]') });
    } catch (error) {
        console.error('Endorse event error:', error);
        res.status(500).json({ error: 'Failed to endorse event' });
    }
}

/**
 * Whether a member is invited to an event: the host invited them (an
 * attendee row, whatever its status now), or picked them in the event's guest
 * list. Invite-only events let only them, the host and admins RSVP or buy.
 */
export async function invitedTo(event: { id: string; guestList?: string | null }, userId: string): Promise<boolean> {
    if (guestIds(event.guestList).includes(userId)) return true;
    return !!(await prisma.eventAttendee.findFirst({ where: { eventId: event.id, userId }, select: { id: true } }));
}

/** The members on an event's guest list (its JSON), by id. */
function guestIds(guestList: string | null | undefined): string[] {
    let guests: unknown;
    try { guests = JSON.parse(guestList || '[]'); } catch { return []; }
    return Array.isArray(guests) ? guests.map((g) => g?.userId).filter((id): id is string => typeof id === 'string') : [];
}

/**
 * POST /events/:id/rsvp
 * RSVP to an event. On a repeating event the answer is for its next date
 * (its last, once it's all over); answering again later is for the date
 * that's next then.
 */
export async function rsvpEvent(req: Request, res: Response): Promise<void> {
    try {
        const userId = req.user!.id;
        const { status = 'GOING' } = req.body;

        const validStatuses = ['GOING', 'INTERESTED', 'NOT_GOING'];
        if (!validStatuses.includes(status)) {
            res.status(400).json({ error: `Status must be one of: ${validStatuses.join(', ')}` }); return;
        }

        const event = await prisma.event.findUnique({
            where: { id: req.params.id },
            select: {
                id: true, title: true, hostId: true, maxAttendees: true, isPublished: true,
                visibility: true, nostrPublish: true, guestList: true,
                minAttendees: true, decideBy: true, confirmedAt: true, calledOffAt: true,
                startDate: true, endDate: true, repeat: true, repeatUntil: true, dateChanges: true,
                host: { select: { nostrPubkey: true } },
            },
        });

        if (!event || event.visibility === 'DRAFT') {
            res.status(404).json({ error: 'Event not found' }); return;
        }
        // A host blocked either way: their event isn't there for this member.
        if (event.hostId !== userId && await blockedEitherWay(userId, event.hostId)) {
            res.status(404).json({ error: 'Event not found' }); return;
        }
        // Private: its guests (and the host and admins) can say they're going.
        if (event.visibility === 'PRIVATE' && event.hostId !== userId && !req.user!.isAdmin && !(await invitedTo(event, userId))) {
            res.status(404).json({ error: 'Event not found' }); return;
        }

        // A proposed meetup that's been called off, or is past its deadline.
        const stage = proposalStage(event);
        if (stage === 'calledOff' || (stage === 'proposed' && event.decideBy && event.decideBy.getTime() < Date.now())) {
            res.status(409).json({ error: 'This meetup was called off', reason: 'called_off' }); return;
        }
        // A one-off event that's over takes no more answers (a repeating
        // one answers for its next date).
        if (!repeats(event) && status !== 'NOT_GOING' && hasEnded(event, new Date())) {
            res.status(409).json({ error: 'This event is over', reason: 'event_over' }); return;
        }
        // Whoever proposed it counts towards it: they call it off instead.
        if (stage === 'proposed' && event.hostId === userId && status !== 'GOING') {
            res.status(400).json({ error: 'You proposed it: call it off instead', reason: 'proposer_stays' }); return;
        }

        // Invite only: the host, admins, and members the host invited.
        if (event.visibility === 'INVITE_ONLY' && event.hostId !== userId && !req.user!.isAdmin && !(await invitedTo(event, userId))) {
            res.status(403).json({ error: 'This event is invite only' }); return;
        }

        // A repeating event: the date this answer is for. A member's answer
        // for another of its dates is no answer for this one.
        const date = repeats(event) ? shownKey(event, new Date()) : null;
        const forDate = date ? { occurrenceStart: date } : {};
        const forThisDate = (row: { occurrenceStart: Date | null } | null) => !!row && (!date || row.occurrenceStart?.getTime() === date.getTime());

        if (status === 'GOING' && event.maxAttendees) {
            // Only GOING attendees consume capacity (not INTERESTED/INVITED/NOT_GOING)
            const goingCount = await prisma.eventAttendee.count({
                where: { eventId: req.params.id, status: 'GOING', ...forDate },
            });
            if (goingCount >= event.maxAttendees) {
                const existing = await prisma.eventAttendee.findUnique({
                    where: { eventId_userId: { eventId: req.params.id, userId } },
                });
                // Full: only who's going already (to this date) gets through; being invited isn't a place.
                if (!(existing?.status === 'GOING' && forThisDate(existing))) {
                    res.status(409).json({ error: 'Event is at full capacity', reason: 'full' }); return;
                }
            }
        }

        // Check if this is a new RSVP (not an update)
        const existingRsvp = await prisma.eventAttendee.findUnique({
            where: { eventId_userId: { eventId: req.params.id, userId } },
        });

        const attendee = await prisma.eventAttendee.upsert({
            where: { eventId_userId: { eventId: req.params.id, userId } },
            update: { status, ...forDate },
            create: { eventId: req.params.id, userId, status, ...forDate },
        });

        // Announce RSVP on the BIES feed (only for new RSVPs with GOING status).
        // New: no answer for this date yet, or a member invited to a proposed
        // meetup answering.
        const invitedToMeetup = !!stage && existingRsvp?.status === 'INVITED';
        const firstAnswer = !forThisDate(existingRsvp) || invitedToMeetup;
        if (firstAnswer && (status === 'GOING' || status === 'INTERESTED')) {
            const rsvpUser = await prisma.user.findUnique({
                where: { id: userId },
                select: { profile: { select: { name: true } } },
            });
            const userName = rsvpUser?.profile?.name || 'A BIES member';

            // On the feed once per member: a repeating event's later dates don't post again.
            if (status === 'GOING' && stage !== 'proposed' && (!existingRsvp || invitedToMeetup)) {
                publishAnnouncement(userId, `${userName} is going to "${event.title}"!`, [['t', 'rsvp']]).catch((err) =>
                    console.error('[Nostr] RSVP announcement failed:', err)
                );
            }

            // Notify event host (don't notify yourself). On a proposal: how it stands.
            if (event.hostId !== userId && stage === 'proposed' && status === 'GOING') {
                const going = await prisma.eventAttendee.count({ where: { eventId: event.id, status: 'GOING' } });
                const needs = Math.max(0, (event.minAttendees || 0) - going);
                if (needs > 0) {
                    createNotification({
                        userId: event.hostId,
                        type: 'EVENT_RSVP',
                        title: `${userName} is in for "${event.title}"`,
                        body: `${going} of ${event.minAttendees} in · needs ${needs} more`,
                        data: { eventId: event.id, attendeeId: userId, status: 'GOING' },
                    }).catch(() => {});
                }
            } else if (event.hostId !== userId) {
                notifyEventRsvp({
                    hostId: event.hostId,
                    attendeeName: userName,
                    attendeeId: userId,
                    eventTitle: event.title,
                    eventId: req.params.id,
                    status,
                }).catch(() => {});
            }
        }

        // Publish NIP-52 RSVP (kind 31925) to Nostr
        const nostrTarget = (event.nostrPublish || 'none') as string;
        if (nostrTarget !== 'none' && event.host?.nostrPubkey) {
            const rsvpStatusMap: Record<string, 'accepted' | 'declined' | 'tentative'> = {
                GOING: 'accepted',
                INTERESTED: 'tentative',
                NOT_GOING: 'declined',
            };
            publishRSVPEvent(userId, {
                eventId: req.params.id,
                eventDTag: req.params.id,
                hostPubkey: event.host.nostrPubkey,
                status: rsvpStatusMap[status] || 'tentative',
            }, nostrTarget as 'bies' | 'public' | 'both').then(async (nostrRsvpId) => {
                if (nostrRsvpId) {
                    await prisma.eventAttendee.update({
                        where: { id: attendee.id },
                        data: { nostrEventId: nostrRsvpId },
                    });
                }
            }).catch((err) =>
                console.error('[Nostr] NIP-52 RSVP publish failed:', err)
            );
        }

        // That may have made a proposal's number: then it's on.
        // (If that check fails, the sweep makes it before the deadline passes.)
        const confirmed = status === 'GOING' && stage === 'proposed' ? await confirmIfReached(event.id).catch(() => false) : false;

        res.json({ ...attendee, confirmed });
    } catch (error) {
        console.error('RSVP error:', error);
        res.status(500).json({ error: 'Failed to RSVP' });
    }
}

/**
 * DELETE /events/:id/rsvp
 * Cancel RSVP.
 */
export async function cancelRsvp(req: Request, res: Response): Promise<void> {
    try {
        // On an invite-only event the invitation stays: back to INVITED, so
        // the member can still say they're going later.
        const event = await prisma.event.findUnique({
            where: { id: req.params.id },
            select: { visibility: true, hostId: true, minAttendees: true, confirmedAt: true, calledOffAt: true },
        });
        // Whoever proposes a meetup counts towards it: they call it off instead.
        if (event && event.hostId === req.user!.id && proposalStage(event) === 'proposed') {
            res.status(400).json({ error: 'You proposed it: call it off instead', reason: 'proposer_stays' }); return;
        }
        if (event?.visibility === 'INVITE_ONLY') {
            await prisma.eventAttendee.updateMany({
                where: { eventId: req.params.id, userId: req.user!.id },
                data: { status: 'INVITED' },
            });
        } else {
            await prisma.eventAttendee.deleteMany({
                where: { eventId: req.params.id, userId: req.user!.id },
            });
        }
        res.json({ message: 'RSVP cancelled' });
    } catch (error) {
        console.error('Cancel RSVP error:', error);
        res.status(500).json({ error: 'Failed to cancel RSVP' });
    }
}

/**
 * POST /events/:id/call-off
 * Its proposer (the host side) calls off a proposed meetup, or one that's on:
 * it stays, marked called off, and everyone in is told.
 */
export async function callOffEvent(req: Request, res: Response): Promise<void> {
    try {
        const event = await prisma.event.findUnique({
            where: { id: req.params.id },
            select: { id: true, title: true, hostId: true, hostListingId: true, minAttendees: true, confirmedAt: true, calledOffAt: true, startDate: true },
        });
        if (!event) { res.status(404).json({ error: 'Event not found' }); return; }
        if (!(await canDeleteEvent(event, req.user))) { res.status(403).json({ error: 'Not authorized' }); return; }
        const stage = proposalStage(event);
        if (stage !== 'proposed' && stage !== 'on') {
            res.status(400).json({ error: 'Only a proposed meetup is called off this way', reason: 'not_a_proposal' }); return;
        }
        if (event.startDate.getTime() <= Date.now()) {
            res.status(400).json({ error: 'It has started already', reason: 'started' }); return;
        }
        const won = await prisma.event.updateMany({ where: { id: event.id, calledOffAt: null }, data: { calledOffAt: new Date() } });
        if (won.count === 1) {
            await Promise.all([cache.delPattern('events:'), cache.del(`preview:events:${event.id}`)]);
            await tellPeopleIn(event.id, event.hostId, {
                title: `Called off: "${event.title}"`,
                body: calledOffBy(req.user!.id, event.hostId),
                status: 'CALLED_OFF',
            }, req.user!.id);
        }
        res.json({ stage: 'calledOff' });
    } catch (error) {
        console.error('Call off event error:', error);
        res.status(500).json({ error: 'Failed to call it off' });
    }
}

/**
 * POST /events/:id/dates/call-off { occurrence }
 * POST /events/:id/dates/restore { occurrence }
 * One date of a repeating event called off (rain, a holiday), or brought
 * back: the host side, and only a date that hasn't started (and is up to a
 * year ahead, within MAX_DATE_CHANGES). The event goes
 * on at its next date; the members going to that date are told. Answers for
 * it stay, so bringing it back brings them back too.
 */
export const callOffDate = (req: Request, res: Response) => setDateOff(req, res, true);
export const restoreDate = (req: Request, res: Response) => setDateOff(req, res, false);

async function setDateOff(req: Request, res: Response, off: boolean): Promise<void> {
    try {
        const body = req.body as z.infer<typeof eventDateSchema>;
        const event = await prisma.event.findUnique({
            where: { id: req.params.id },
            select: {
                id: true, title: true, hostId: true, hostListingId: true, startDate: true, endDate: true, repeat: true, repeatUntil: true,
                location: true, locationName: true, locationAddress: true, locationMapUrl: true, isOnline: true, onlineUrl: true, description: true,
                dateChanges: true,
            },
        });
        if (!event) { res.status(404).json({ error: 'Event not found' }); return; }
        if (!(await canDeleteEvent(event, req.user))) { res.status(403).json({ error: 'Not authorized' }); return; }
        if (!repeats(event)) { res.status(400).json({ error: 'Only a repeating event has dates to call off', reason: 'not_repeating' }); return; }
        const key = new Date(body.occurrence);
        const date = Number.isNaN(key.getTime()) ? null : occurrenceFor(event, key);
        if (!date) { res.status(404).json({ error: 'That date isn\'t one of this event\'s', reason: 'date_not_found' }); return; }
        const now = new Date();
        if (date.startDate.getTime() <= now.getTime()) { res.status(400).json({ error: 'That date has started already', reason: 'started' }); return; }
        if (date.calledOff === off) { res.json({ calledOff: off }); return; }
        // Up to a year ahead, and within as many changed dates as an event can have ahead.
        if (off && key.getTime() > now.getTime() + DATES_AHEAD) {
            res.status(400).json({ error: 'Dates can be called off up to a year ahead', reason: 'date_too_far' }); return;
        }
        if (off && !date.change && await changesAhead(event.id, now) >= MAX_DATE_CHANGES) {
            res.status(400).json({ error: `An event can have ${MAX_DATE_CHANGES} changed dates ahead`, reason: 'too_many_date_changes', max: MAX_DATE_CHANGES }); return;
        }

        const at = { eventId_occurrenceStart: { eventId: event.id, occurrenceStart: key } };
        if (off) {
            await prisma.eventDateChange.upsert({ where: at, create: { eventId: event.id, occurrenceStart: key, calledOffAt: now }, update: { calledOffAt: now } });
        } else if (hasOverrides(date.change)) {
            await prisma.eventDateChange.update({ where: at, data: { calledOffAt: null } });
        } else {
            await prisma.eventDateChange.delete({ where: at });
        }
        await Promise.all([cache.delPattern('events:'), cache.del(`preview:events:${event.id}`)]);

        const day = dayView(event, date);
        const place = day.isOnline ? 'online' : day.locationName;
        let note: string;
        if (off) {
            // The date after it, as the event is now.
            const after = { ...event, dateChanges: [...event.dateChanges.filter((c) => c.occurrenceStart.getTime() !== key.getTime()), { occurrenceStart: key, calledOffAt: now }] };
            const next = occurrences(after, now, 12).find((o) => o.key.getTime() > key.getTime());
            note = next ? `It's back on ${dayName(next.startDate)}.` : 'There are no more dates after it.';
        } else {
            note = `It's on after all: ${timeText(day.startDate)}${place ? `${place === 'online' ? ', online' : ` at ${place}`}` : ''}.`;
        }
        await tellGoingTo(event.id, key, {
            title: `${event.title}: ${dayName(key)} ${off ? 'is called off' : 'is back on'}`,
            body: note,
            status: off ? 'DATE_CALLED_OFF' : 'DATE_BACK_ON',
        }, req.user!.id);
        res.json({ calledOff: off });
    } catch (error) {
        console.error('Call off date error:', error);
        res.status(500).json({ error: off ? 'Failed to call off the date' : 'Failed to bring the date back' });
    }
}

/**
 * POST /events/:id/invite
 * Invite a member to an event (the host side): an INVITED attendee record,
 * and a notification for them. Not a member who's suspended, deleted, or in
 * a block either way with whoever invites. On a proposed meetup, as
 * POST /events/:id/invites (its limit, in its proposer's name).
 */
export async function inviteToEvent(req: Request, res: Response): Promise<void> {
    try {
        const inviterId = req.user!.id;
        const eventId = req.params.id;
        const { userId: targetUserId } = req.body;

        if (!targetUserId || typeof targetUserId !== 'string') {
            res.status(400).json({ error: 'userId is required' }); return;
        }

        const event = await prisma.event.findUnique({
            where: { id: eventId },
            select: { ...INVITE_EVENT_SELECT, isPublished: true },
        });

        if (!event || !event.isPublished) {
            res.status(404).json({ error: 'Event not found' }); return;
        }

        // Only the host side can send invitations
        if (!(await canDeleteEvent(event, req.user))) {
            res.status(403).json({ error: 'Only the event host can send invitations' }); return;
        }

        // Don't allow inviting yourself
        if (targetUserId === inviterId) {
            res.status(400).json({ error: 'You cannot invite yourself' }); return;
        }

        // Someone on BIES, in no block with the inviter (not said which).
        const targetUser = await prisma.user.findFirst({
            where: { id: targetUserId, isBanned: false, deletedAt: null },
            select: { id: true },
        });
        if (!targetUser || await blockedEitherWay(inviterId, targetUserId)) {
            res.status(404).json({ error: 'User not found' }); return;
        }

        // Check if already attending or invited
        const existing = await prisma.eventAttendee.findUnique({
            where: { eventId_userId: { eventId, userId: targetUserId } },
        });

        if (existing) {
            res.status(409).json({ error: 'User already has an RSVP for this event' }); return;
        }

        if (event.minAttendees) {
            const { invited } = await inviteMore(event, inviterId, [targetUserId]);
            if (!invited.length) { res.status(409).json({ error: 'User already has an RSVP for this event' }); return; }
            res.status(201).json({ message: 'Invitation sent' });
            return;
        }

        // As many a day as for meetups, across all of this member's events.
        if ((await sentToday(inviterId)) >= MAX_INVITES_PER_DAY) {
            res.status(429).json({ error: `You can invite up to ${MAX_INVITES_PER_DAY} members a day`, reason: 'too_many_today' }); return;
        }

        // Create INVITED attendee record
        await prisma.eventAttendee.create({
            data: { eventId, userId: targetUserId, status: 'INVITED' },
        });

        // Send notification
        const inviter = await prisma.user.findUnique({
            where: { id: inviterId },
            select: { profile: { select: { name: true } } },
        });
        const inviterName = inviter?.profile?.name || 'A BIES member';

        createNotification({
            userId: targetUserId,
            type: 'EVENT_RSVP',
            title: `${inviterName} invited you to "${event.title}"`,
            body: 'You have been invited to an event. Check it out!',
            data: { eventId, inviterId, status: 'INVITED' },
        }).catch(() => {});

        res.status(201).json({ message: 'Invitation sent' });
    } catch (error) {
        if (error instanceof InviteError) { refuseInvites(res, error); return; }
        console.error('Invite to event error:', error);
        res.status(500).json({ error: 'Failed to send invitation' });
    }
}

/**
 * POST /events/:id/invites { userIds }
 * A proposed meetup's proposer (or an admin) invites members, from its page.
 * Who can't be (answered already, in a block either way with them, not on
 * BIES) is skipped; each one invited is told. Only the proposer and admins
 * see who's invited (GET /events/:id, invited).
 */
export async function inviteMembers(req: Request, res: Response): Promise<void> {
    try {
        const body = req.body as z.infer<typeof inviteMembersSchema>;
        const event = await prisma.event.findUnique({ where: { id: req.params.id }, select: INVITE_EVENT_SELECT });
        if (!event) { res.status(404).json({ error: 'Event not found' }); return; }
        if (!(await canDeleteEvent(event, req.user))) {
            res.status(403).json({ error: 'Only the member who proposed it can invite people', reason: 'not_host' }); return;
        }
        const { invited, skipped } = await inviteMore(event, req.user!.id, body.userIds);
        res.json({ invited: invited.length, skipped });
    } catch (error) {
        if (error instanceof InviteError) { refuseInvites(res, error); return; }
        console.error('Invite members error:', error);
        res.status(500).json({ error: 'Failed to send the invites' });
    }
}
