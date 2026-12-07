import { isPlaceholderName } from './profileComplete.js';

/**
 * Events in words: when (always in El Salvador time, where BIES events
 * happen, so a member abroad sees the time on the ticket), where tickets
 * are sold, and who's behind one. The form saves in El Salvador time too.
 */

export const EVENT_TIME_ZONE = 'America/El_Salvador';
// El Salvador keeps UTC-6 all year (no daylight saving).
const SV_OFFSET = '-06:00';

const localeOf = (lang) => (String(lang || 'en').startsWith('es') ? 'es-SV' : 'en-US');

function parts(date, lang, options) {
    return Object.fromEntries(new Intl.DateTimeFormat(localeOf(lang), { timeZone: EVENT_TIME_ZONE, ...options })
        .formatToParts(new Date(date)).map((p) => [p.type, p.value]));
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1).replace(/\.$/, '') : '');

/** The calendar tile: { month: 'Nov', day: '14', weekday: 'Sat' }. */
export function dayTile(date, lang) {
    const p = parts(date, lang, { weekday: 'short', day: 'numeric', month: 'short' });
    return { month: cap(p.month), day: p.day, weekday: cap(p.weekday) };
}

/** "7:00 PM" (English) or "7:00 p. m." (Spanish). */
export function timeOf(date, lang) {
    return new Intl.DateTimeFormat(localeOf(lang), { timeZone: EVENT_TIME_ZONE, hour: 'numeric', minute: '2-digit' }).format(new Date(date));
}

/** "Sat 14 Nov · 7:00 PM". */
export function whenShort(date, lang) {
    const { month, day, weekday } = dayTile(date, lang);
    return `${weekday} ${day} ${month} · ${timeOf(date, lang)}`;
}

/** "Wed, Dec 16" (English) or "mié, 16 dic" (Spanish): the design study's day lines. */
export function dayLine(date, lang) {
    return new Intl.DateTimeFormat(localeOf(lang), { timeZone: EVENT_TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(date));
}

/** "Wed, Dec 16 · 6:00 PM": a card's one line of when. */
export function dayAndTime(date, lang) {
    return `${dayLine(date, lang)} · ${timeOf(date, lang)}`;
}

/**
 * Where an event is, as a card says it: the venue's name, not its address.
 * A calendar import carries the whole address in one line, so it's cut at
 * the first comma ("Epic Plaza, Nivel 2, Nuevo Cuscatlán…" is "Epic Plaza").
 */
export function venueName(event) {
    const name = event.venueListing?.name || event.locationName || event.location || '';
    return name.split(',')[0].trim();
}

/** "Saturday 14 November". */
export function fullDay(date, lang) {
    const p = parts(date, lang, { weekday: 'long', day: 'numeric', month: 'long' });
    return `${cap(p.weekday)} ${p.day} ${cap(p.month)}`;
}

/** "7:00 – 11:00 PM", "7:00 PM", or across days "Sat 14 Nov, 7:00 PM – Sun 15 Nov, 2:00 AM". */
export function timeRange(start, end, lang) {
    if (!end) return timeOf(start, lang);
    const sameDay = dayKey(start) === dayKey(end);
    if (!sameDay) return `${whenShort(start, lang).replace(' · ', ', ')} – ${whenShort(end, lang).replace(' · ', ', ')}`;
    return `${timeOf(start, lang)} – ${timeOf(end, lang)}`;
}

/** "2026-11-14": the day in El Salvador. */
export function dayKey(date) {
    const p = parts(date, 'en', { year: 'numeric', month: '2-digit', day: '2-digit' });
    return `${p.year}-${p.month}-${p.day}`;
}

/** "2026-11": the month in El Salvador, for grouping by month. */
export const monthKey = (date) => dayKey(date).slice(0, 7);

/** A month's heading: "November", or "November 2027" when not this year. */
export function monthHeading(date, lang, now = new Date()) {
    const p = parts(date, lang, { month: 'long', year: 'numeric' });
    const thisYear = parts(now, lang, { year: 'numeric' }).year;
    return p.year === thisYear ? cap(p.month) : `${cap(p.month)} ${p.year}`;
}

/** The form's date and time fields for a moment: { date: '2026-11-14', time: '19:00' }, in El Salvador time. */
export function toFormFields(date) {
    if (!date) return { date: '', time: '' };
    const p = parts(date, 'en', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** The moment the form's fields mean, as ISO (El Salvador time); null when the date is missing. */
export function fromFormFields(date, time) {
    if (!date) return null;
    const d = new Date(`${date}T${time || '00:00'}:00${SV_OFFSET}`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * An end time on the start's day that's earlier than the start: after
 * midnight, the next day, when that's up to 12 hours on. Otherwise as it was
 * (so 13:00 to 12:00 stays wrong and is caught as ending before it starts).
 */
export function endAfterMidnight(startIso, endIso) {
    if (!startIso || !endIso || endIso >= startIso) return endIso;
    const next = new Date(endIso).getTime() + 86400_000;
    return next - new Date(startIso).getTime() <= 12 * 3600_000 ? new Date(next).toISOString() : endIso;
}

const PROVIDERS = [
    [/^(www\.)?satlantis\.io$/, 'Satlantis'],
    [/(^|\.)lu\.ma$|(^|\.)luma\.com$/, 'Luma'],
    [/(^|\.)pretix\.(eu|com)$|^pretix\./, 'pretix'],
    [/(^|\.)eventbrite\.[a-z.]+$/, 'Eventbrite'],
    [/(^|\.)meetup\.com$/, 'Meetup'],
];

/** Where tickets are sold, by the link: "Luma", "pretix", "Eventbrite", "Meetup", or the site's address. */
export function ticketProvider(url) {
    let host = '';
    try { host = new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
    const known = PROVIDERS.find(([re]) => re.test(host));
    return known ? known[1] : host;
}

/** An event's host as the app shows it: its business, or the member who created it. */
export function hostOf(event) {
    if (event.source === 'satlantis') return { kind: 'listing', name: event.host.profile.name, isOfficial: event.isOfficial };
    if (event.hostListing) {
        const l = event.hostListing;
        return { kind: 'listing', name: l.name, image: l.logo || l.photo || '', path: `${l.type === 'FARM' ? '/farms' : '/trusted'}/${l.id}`, isOfficial: !!l.isOfficial };
    }
    const h = event.host || {};
    const name = isPlaceholderName(h.profile?.name) ? '' : h.profile.name.trim();
    return { kind: 'member', name, image: h.profile?.avatar || '', path: `/builder/${h.nostrPubkey || h.id}` };
}

/** Where a co-host or sponsor's page is in the app ('' for someone not on BIES). */
export function partnerPath(p) {
    if (p.kind === 'member') return `/builder/${p.nostrPubkey || p.userId}`;
    if (p.kind === 'listing') return `${p.listingType === 'FARM' ? '/farms' : '/trusted'}/${p.listingId}`;
    return '';
}

/** Whether an event is free to go to, as its host put it: a price in sats isn't free. */
export const isFree = (event) => /^(free|gratis)$/i.test((event.priceLabel || '').trim())
    || (!event.priceLabel && !event.ticketUrl && !event.bitcoinUrl && !(event.priceSats > 0));

/** A ticket link and a bitcoin one: the two buttons sit side by side under the price. */
export const bothTicketLinks = (event) => !!(event.ticketUrl && event.bitcoinUrl);

// These checkout providers sell outside the stores. A link with no published
// price can still sell paid tickets. Keep free online RSVPs available.
export const needsStoreBilling = (event, native) => Boolean(native && event?.isOnline &&
    (event.priceSats > 0 || event.bitcoinUrl || (event.ticketUrl && !isFree(event))));

/** A business or farm's page in the app. */
export const listingPath = (l) => `${l.type === 'FARM' ? '/farms' : '/trusted'}/${l.id}`;

/** How many more members a proposed meetup needs to go ahead. */
export const proposalNeeds = (event) => Math.max(0, (event.minAttendees || 0) - (event.goingCount || 0));

/** The day before a date ("YYYY-MM-DD"), for a proposal's default decide-by day. */
export function dayBefore(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return '';
    const d = new Date(`${date}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
}

/**
 * A proposal's default decide-by time (El Salvador): noon the day before it
 * starts; when that's past or too close, two hours before it starts. Always
 * at least an hour from now and an hour before the start (as the server
 * asks), on a quarter hour where one fits. Empty when it starts too soon.
 */
export function defaultDecideBy(date, time, now = new Date()) {
    const start = fromFormFields(date, time || '12:00');
    if (!start) return { date: '', time: '' };
    const HOUR = 3600_000;
    const QUARTER = 900_000;
    const soonest = now.getTime() + HOUR;
    const latest = new Date(start).getTime() - HOUR;
    if (latest < soonest) return { date: '', time: '' };
    const noon = new Date(fromFormFields(dayBefore(date), '12:00')).getTime();
    const twoBefore = latest - HOUR;
    let pick = [noon, twoBefore].find((t) => t >= soonest && t <= latest) ?? latest;
    const rounded = Math.floor(pick / QUARTER) * QUARTER;
    if (rounded >= soonest) pick = rounded;
    else if (Math.ceil(pick / QUARTER) * QUARTER <= latest) pick = Math.ceil(pick / QUARTER) * QUARTER;
    return toFormFields(new Date(pick).toISOString());
}

/**
 * A member's first name, for "Edwin invited you": the first word of their
 * name, or '' for a placeholder one ("nostr:1a2b3c4d"; the caller says
 * "A member").
 */
export function firstNameOf(name) {
    if (isPlaceholderName(name)) return '';
    return name.trim().split(/\s+/)[0];
}

/**
 * Whether a proposed meetup takes invites now, as the server checks: people
 * can still join (not called off, not past its decide-by time while it's
 * still proposed) and it hasn't started.
 */
export function invitesOpen(event, now = Date.now()) {
    if (!event || (event.stage !== 'proposed' && event.stage !== 'on')) return false;
    if (event.stage === 'proposed' && event.decideBy && new Date(event.decideBy).getTime() < now) return false;
    return new Date(event.startDate).getTime() > now;
}
