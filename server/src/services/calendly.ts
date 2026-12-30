// The call an Explorer applicant books on Calendly, shown under "Call link sent"
// in Staff → Buildy.
//
// The call link Buildy sends carries the application's code (utm_content) and
// prefills their name and email (bookingLink). Every five minutes the app reads
// the BIES Calendly account's recent and upcoming events (read-only, with the
// personal access token in CALENDLY_TOKEN) and records each booking on its
// application: by the code, else by the invitee's email for a booking of the
// membership call. Media Leads (mediaLeads.service.ts) work the same way, by
// the lead's code only. A reschedule moves the time; a cancellation is kept as one.
// Without the token nothing runs, and the admin page shows no booking line.

import prisma from '../lib/prisma';
import { pingStaff } from './staffTeam.service';

const API = 'https://api.calendly.com';
const CODE = /^(?:EXP|MED)-[0-9A-F]{6}$/;
const MINUTE = 60_000;

export const calendlyConfigured = () => Boolean(process.env.CALENDLY_TOKEN?.trim());

// ─── The link Buildy sends ───────────────────────────────────────────────────

/**
 * The call link for one applicant: their name and email filled in on
 * Calendly's form, and their application code to find the booking by. Only
 * for Calendly links: another scheduler gets the link as it is.
 */
export function bookingLink(base: string, app: { code: string; name: string; email?: string }): string {
    let url: URL;
    try { url = new URL(base); } catch { return base; }
    if (url.protocol !== 'https:' || !/(^|\.)calendly\.com$/i.test(url.hostname)) return base;
    if (app.name.trim()) url.searchParams.set('name', app.name.trim());
    if (app.email?.trim()) url.searchParams.set('email', app.email.trim());
    url.searchParams.set('utm_source', 'buildy');
    url.searchParams.set('utm_content', app.code);
    return url.toString();
}

/** A scheduling page as Calendly names it, to compare the call link with an event type's. */
export function schedulingPage(link: string): string {
    try {
        const url = new URL(link);
        return (url.hostname.replace(/^www\./i, '') + url.pathname.replace(/\/+$/, '')).toLowerCase();
    } catch { return ''; }
}

// ─── Reading a booking ───────────────────────────────────────────────────────

/** What the app keeps of one Calendly booking. */
export interface Booking {
    invitee: string;
    code: string;
    email: string;
    eventType: string;
    start: Date;
    end: Date;
    bookedAt: Date;
    canceledAt: Date | null;
    host: string;
}

interface CalendlyEvent {
    uri: string; status: string; start_time: string; end_time: string; event_type: string; updated_at: string;
    event_memberships?: { user_name?: string }[]; cancellation?: { created_at?: string } | null;
}
interface CalendlyInvitee {
    uri: string; email: string; status: string; created_at: string; updated_at: string;
    tracking?: { utm_content?: string | null } | null; cancellation?: { created_at?: string } | null;
}

const date = (value: unknown) => {
    const d = new Date(String(value ?? ''));
    return Number.isNaN(d.getTime()) ? null : d;
};

/** One invitee of one event as a booking, or null when Calendly sent something incomplete. */
export function readBooking(event: CalendlyEvent, invitee: CalendlyInvitee): Booking | null {
    const start = date(event.start_time), end = date(event.end_time), bookedAt = date(invitee.created_at);
    if (!invitee.uri || !start || !end || !bookedAt) return null;
    const canceled = invitee.status === 'canceled' || event.status === 'canceled';
    const code = String(invitee.tracking?.utm_content ?? '').trim().toUpperCase();
    return {
        invitee: invitee.uri,
        code: CODE.test(code) ? code : '',
        email: String(invitee.email || '').trim().toLowerCase(),
        eventType: String(event.event_type || ''),
        start, end, bookedAt,
        canceledAt: canceled ? date(invitee.cancellation?.created_at) ?? date(event.cancellation?.created_at) ?? date(invitee.updated_at) ?? new Date() : null,
        host: (event.event_memberships ?? []).map(m => String(m.user_name || '').trim()).filter(Boolean).join(', ').slice(0, 120),
    };
}

export interface CallFields {
    callInvitee: string; callStartAt: Date | null; callEndAt: Date | null; callBookedAt: Date | null; callHost: string; callCanceledAt: Date | null;
}

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/**
 * How a booking changes what an application shows, or null for no change.
 * The newest booking wins (a reschedule is a new one); a cancellation counts
 * only for the booking shown, and a booking still on wins over a canceled one.
 */
export function bookingUpdate(current: CallFields, b: Booking): CallFields | null {
    const shown = current.callInvitee === b.invitee;
    if (b.canceledAt) {
        if (!shown || current.callCanceledAt) return null;
        return { ...current, callCanceledAt: b.canceledAt };
    }
    if (shown) {
        const same = !current.callCanceledAt && sameTime(current.callStartAt, b.start) && sameTime(current.callEndAt, b.end) && current.callHost === b.host;
        return same ? null : { ...current, callStartAt: b.start, callEndAt: b.end, callHost: b.host, callCanceledAt: null };
    }
    const older = current.callInvitee && !current.callCanceledAt && current.callBookedAt && b.bookedAt < current.callBookedAt;
    if (older) return null;
    return { callInvitee: b.invitee, callStartAt: b.start, callEndAt: b.end, callBookedAt: b.bookedAt, callHost: b.host, callCanceledAt: null };
}

// ─── Calendly's API ──────────────────────────────────────────────────────────

class CalendlyError extends Error {
    constructor(readonly status: number) { super('Calendly answered ' + status); }
}

async function api<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(path.startsWith('http') ? path : API + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    if (url.origin !== API) throw new Error('Not a Calendly API address');
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + (process.env.CALENDLY_TOKEN || '').trim(), Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new CalendlyError(res.status);
    return await res.json() as T;
}

interface Page<T> { collection: T[]; pagination?: { next_page?: string | null } }

/** Every page of a list (a few at most for BIES). */
async function all<T>(path: string, params: Record<string, string>, pages = 10): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = null;
    for (let i = 0; i < pages; i++) {
        const page: Page<T> = await api<Page<T>>(next ?? path, next ? {} : params);
        out.push(...page.collection);
        next = page.pagination?.next_page || null;
        if (!next) break;
    }
    return out;
}

// Who the token belongs to, and whether it can read the whole organization (admins and owners) or only its own events.
let account: { scope: Record<string, string>; at: number } | null = null;
// The membership call's event type(s), from the call link.
let callTypes: { link: string; uris: Set<string>; at: number } | null = null;
// Events already read, by when Calendly last changed them.
const seen = new Map<string, string>();
const state = { checkedAt: null as Date | null, problem: '' };

async function scope(): Promise<Record<string, string>> {
    if (account && Date.now() - account.at < 60 * MINUTE) return account.scope;
    const me = await api<{ resource: { uri: string; current_organization: string } }>('/users/me');
    let chosen: Record<string, string> = { user: me.resource.uri };
    try {
        await api('/scheduled_events', { organization: me.resource.current_organization, count: '1' });
        chosen = { organization: me.resource.current_organization };
    } catch (err) {
        if (!(err instanceof CalendlyError) || err.status !== 403) throw err;
    }
    account = { scope: chosen, at: Date.now() };
    return chosen;
}

async function membershipCallTypes(callLink: string, where: Record<string, string>): Promise<Set<string>> {
    if (callTypes && callTypes.link === callLink && Date.now() - callTypes.at < 60 * MINUTE) return callTypes.uris;
    const page = schedulingPage(callLink);
    const types = await all<{ uri: string; scheduling_url: string }>('/event_types', { ...where, count: '100' });
    const uris = new Set(types.filter(t => page && schedulingPage(t.scheduling_url) === page).map(t => t.uri));
    callTypes = { link: callLink, uris, at: Date.now() };
    return uris;
}

const bookingFields = { id: true, code: true, callInvitee: true, callStartAt: true, callEndAt: true, callBookedAt: true, callHost: true, callCanceledAt: true, callSince: true } as const;

/** The application a booking belongs to: by its code, else by email for a booking of the membership call. */
async function applicationFor(b: Booking, callTypeUris: Set<string>) {
    const select = bookingFields;
    if (b.code) {
        const app = await prisma.explorerApplication.findUnique({ where: { code: b.code }, select });
        if (app) return app;
    }
    // Calendly's other event types (a sponsor call, say) aren't the membership call. Unknown call type: any.
    if (!b.email || callTypeUris.size && !callTypeUris.has(b.eventType)) return null;
    return prisma.explorerApplication.findFirst({ where: { email: b.email, createdAt: { lte: b.bookedAt } }, orderBy: { createdAt: 'desc' }, select });
}

/** A media lead's booking, by its code. */
async function recordLeadBooking(b: Booking): Promise<boolean> {
    const lead = await prisma.mediaLead.findUnique({ where: { code: b.code }, select: bookingFields });
    if (!lead || lead.callSince && b.bookedAt < lead.callSince) return false;
    const next = bookingUpdate(lead, b);
    if (!next) return false;
    const { count } = await prisma.mediaLead.updateMany({ where: { id: lead.id, callInvitee: lead.callInvitee, callCanceledAt: lead.callCanceledAt }, data: next });
    if (!count) return false;
    await prisma.auditLog.create({ data: { action: next.callCanceledAt ? 'MEDIA_LEAD_CALL_CANCELED' : 'MEDIA_LEAD_CALL_BOOKED', resource: 'media-lead:' + lead.code,
        metadata: JSON.stringify({ start: next.callStartAt?.toISOString() ?? null }) } });
    void pingStaff('lead', lead.id);
    return true;
}

/**
 * Read Calendly's events starting after `since` and record the bookings on
 * their applications. Returns how many applications changed.
 */
export async function syncCalendlyBookings(since: Date, callLink: string): Promise<number> {
    const where = await scope();
    const types = await membershipCallTypes(callLink, where);
    const events = await all<CalendlyEvent>('/scheduled_events', { ...where, min_start_time: since.toISOString(), sort: 'start_time:asc', count: '100' });
    let changed = 0;
    for (const event of events) {
        if (seen.get(event.uri) === event.updated_at) continue;
        const uuid = event.uri.split('/').pop() || '';
        const invitees = await all<CalendlyInvitee>('/scheduled_events/' + encodeURIComponent(uuid) + '/invitees', { count: '100' });
        // Oldest first, so a reschedule lands after the booking it replaces.
        const bookings = invitees.map(i => readBooking(event, i)).filter((b): b is Booking => Boolean(b)).sort((a, b) => a.bookedAt.getTime() - b.bookedAt.getTime());
        for (const b of bookings) {
            if (b.code.startsWith('MED-')) { if (await recordLeadBooking(b)) changed++; continue; }
            const app = await applicationFor(b, types);
            // The call link went again after an earlier call: that call's booking isn't the new one.
            if (!app || app.callSince && b.bookedAt < app.callSince) continue;
            const next = bookingUpdate(app, b);
            if (!next) continue;
            // Only if nothing changed it meanwhile (the next check tries again).
            const { count } = await prisma.explorerApplication.updateMany({ where: { id: app.id, callInvitee: app.callInvitee, callCanceledAt: app.callCanceledAt }, data: next });
            if (!count) continue;
            changed++;
            await prisma.auditLog.create({ data: { action: next.callCanceledAt ? 'EXPLORER_CALL_CANCELED' : 'EXPLORER_CALL_BOOKED', resource: 'explorer:' + app.code,
                metadata: JSON.stringify({ start: next.callStartAt?.toISOString() ?? null, matched: b.code ? 'code' : 'email' }) } });
            void pingStaff('application', app.id);
        }
        seen.set(event.uri, event.updated_at);
    }
    return changed;
}

/** For WhatsApp settings: whether Calendly is connected, when it was last read, and what went wrong. */
export function calendlyStatus() {
    return { configured: calendlyConfigured(), checkedAt: state.checkedAt, problem: state.problem };
}

let running = false;
/**
 * Every five minutes, with the token set: the events of the last three days
 * and all upcoming ones. The first check, at start, looks back 60 days.
 */
export function startCalendlySync(callLink: () => Promise<string>) {
    if (!calendlyConfigured()) return;
    let first = true;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            const since = new Date(Date.now() - (first ? 60 * 24 * 60 : 3 * 24 * 60) * MINUTE);
            const changed = await syncCalendlyBookings(since, await callLink());
            first = false;
            state.checkedAt = new Date();
            if (state.problem) console.log('[Calendly] Reading bookings again');
            state.problem = '';
            if (changed) console.log(`[Calendly] ${changed} call booking${changed === 1 ? '' : 's'} recorded`);
        } catch (err) {
            const problem = err instanceof CalendlyError ? 'status ' + err.status : 'unreachable';
            // Once per kind of failure, not every five minutes.
            if (problem !== state.problem) console.error('[Calendly] Could not read bookings:', (err as Error)?.message?.slice(0, 200));
            state.problem = problem;
        } finally {
            running = false;
        }
    };
    setTimeout(() => { void tick(); }, 20_000).unref();
    setInterval(() => { void tick(); }, 5 * MINUTE).unref();
}

/**
 * Read every booking again on the next check: staff corrected an applicant's
 * email, so a booking that matched no one may match them now.
 */
export function forgetCalendlyBookings() {
    seen.clear();
}

/** Tests only: forget what was read. */
export function resetCalendlyCache() {
    account = null; callTypes = null; seen.clear(); state.checkedAt = null; state.problem = '';
}
