// Staff → CRM (beta): everyone who applies to BIES, and anyone staff add, in
// one place, with the profile Buildy keeps of them.
//
// People arrive by themselves:
//   - Explorer applicants, from Buildy's WhatsApp interviews (explorer_applications);
//   - paid-plan applicants, from the website's applications, every 10 minutes,
//     with MEMBERSHIP_REVIEW_KEY (the reviewer key of the website's /admin/memberships/);
//   - businesses that applied for the BIES Media Engine (media_leads), tagged as
//     potential clients, or clients once won, beside the membership stage;
// and staff add anyone else by hand. The same person is matched by email or
// WhatsApp number, so an Explorer who later applies for a paid plan stays one record.
//
// Buildy (Claude) writes each profile from the application's answers, the
// WhatsApp interview and the calls the team uploads, and scores four things
// 0–5. Reading a call also finds whether they said yes or no to email updates:
// when the question and their answer are found word for word in the transcript,
// that answer counts. The newest act decides: a tick on an application, an
// answer on a call, or a change staff make.
//
// Privacy notice: someone who isn't a member is deleted 12 months after the
// last activity (an application, a call, a staff change).

import { createHash } from 'node:crypto';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { undelivered } from './whatsappCloud';
import { claudeCrmProfile, claudeReadCall, claudeReady, type CallReading, type CrmProfile } from './buildyClaude';
import { adminsAmong, everyAdmin, pingStaff, senderNames } from './staffTeam.service';
import { bellsFor, flatAlerts, teamActions } from './teamActions.service';
import { linksPending } from './buildyInbox.service';
import { createNotification } from './notification.service';

export const STAGES = ['applied', 'interview', 'review', 'call', 'approved', 'member', 'not_yet', 'declined', 'contact'] as const;
export type Stage = typeof STAGES[number];
const IN_PROGRESS: Stage[] = ['applied', 'interview', 'review', 'call', 'approved'];
export const SHOWS = ['all', 'active', 'members', 'clients', 'not_yet', 'declined'] as const;
export type Show = typeof SHOWS[number];
// From their media leads, beside the stage (CrmPerson.client). "Clients" shows the first two.
export const CLIENTS = ['potential', 'client', 'past'] as const;
export type Client = typeof CLIENTS[number];
// Why someone was declined after the call (explorer_applications.decline_code). Since
// "Not yet" (2026-12-30) the app sends only not_fit; the others are on older declines.
export const DECLINE_CODES = ['not_paying', 'event_first', 'moving_later', 'not_fit', 'other'] as const;
export type DeclineCode = typeof DECLINE_CODES[number];
// Why "Not yet": not now, but could be later (the same column).
export const NOT_YET_CODES = ['moving_later', 'event_first', 'not_paying', 'other'] as const;
export type NotYetCode = typeof NOT_YET_CODES[number];

const DAY = 864e5;
const lower = (v: unknown) => String(v ?? '').trim().toLowerCase();
const phoneOf = (v: unknown) => {
    const d = String(v ?? '').replace(/\D/g, '').replace(/^0+/, '');
    return d.length >= 8 ? '+' + d : '';
};
const site = () => (process.env.BUILDY_SITE_URL || 'https://buildinelsalvador.com').replace(/\/+$/, '');

// ─── Work in the background ──────────────────────────────────────────────────
// Reading a call and writing a profile take Claude a minute: they run after
// the request has answered. Tests wait for them with crmSettled().

// New material invalidates the attempt that was reading the previous inputs.
const queueProfile = { profileDue: true, profileTriedAt: null, profileError: '' };
const pending = new Set<Promise<unknown>>();
function later(task: () => Promise<unknown>) {
    const run = task().catch(err => console.error('[crm]', (err as Error)?.message?.slice(0, 200)));
    pending.add(run);
    void run.finally(() => pending.delete(run));
}
/** For tests: wait until nothing is running in the background. */
export async function crmSettled() {
    while (pending.size) await Promise.all([...pending]);
}

// ─── Stages ──────────────────────────────────────────────────────────────────

interface WebsiteApplication {
    tier: string; period: string; amount: number; currency: string;
    status: string; decision: string; interviewAt: number | null; createdAt: number;
    answers: { label: string; answer: string }[];
}
const readJson = <T>(text: string): T | null => { try { return text ? JSON.parse(text) as T : null; } catch { return null; } };

function explorerStage(a: { status: string; groupInvitedAt: Date | null }): Stage {
    // Scheduled: the call link went. Approved after the call: in the community group.
    if (a.status === 'scheduled') return 'call';
    if (a.status === 'approved') return 'member';
    return a.status === 'awaiting' ? 'applied' : a.status === 'interview' || a.status === 'review' || a.status === 'not_yet' || a.status === 'declined' ? a.status : 'applied';
}
function websiteStage(w: WebsiteApplication): Stage {
    if (w.decision === 'declined') return 'declined';
    return w.status === 'interview_booked' ? 'call' : 'applied';
}

/**
 * Stage and plan from the person's applications: a member stays a member;
 * otherwise the newer application says where they are. Staff can set the
 * stage instead (stageSetById), and that holds until they set it back.
 */
async function restage(id: string) {
    const p = await prisma.crmPerson.findUnique({ where: { id } });
    if (!p) return;
    const app = p.explorerApplicationId ? await prisma.explorerApplication.findUnique({ where: { id: p.explorerApplicationId }, select: { status: true, groupInvitedAt: true, createdAt: true } }) : null;
    const web = readJson<WebsiteApplication>(p.websiteApplication);
    const views: { stage: Stage; at: number; plan: string }[] = [];
    if (app) views.push({ stage: explorerStage(app), at: app.createdAt.getTime(), plan: 'Explorer' });
    if (web) views.push({ stage: websiteStage(web), at: web.createdAt, plan: web.tier });
    views.sort((a, b) => b.at - a.at);
    const stage: Stage = views.some(v => v.stage === 'member') ? 'member' : views[0]?.stage ?? 'contact';
    const plan = views[0]?.plan ?? p.plan;
    const data: { stage?: Stage; plan?: string } = {};
    if (!p.stageSetById && stage !== p.stage) data.stage = stage;
    if (plan !== p.plan) data.plan = plan;
    if (Object.keys(data).length) await prisma.crmPerson.update({ where: { id }, data });
}

/** Staff decided again on their application: it says the stage from here, over one staff set by hand before. */
export async function stageFromApplication(id: string) {
    await prisma.crmPerson.updateMany({ where: { id }, data: { stageSetById: null } });
    await restage(id);
}

// ─── Email updates ───────────────────────────────────────────────────────────

/** A ticked box on an application (at `at`) counts unless something newer decided. An unticked one decides nothing. */
async function formConsent(id: string, ticked: boolean, at: Date) {
    if (!ticked) return;
    await prisma.crmPerson.updateMany({
        where: { id, OR: [{ emailUpdatesAt: null }, { emailUpdatesAt: { lt: at } }] },
        data: { emailUpdates: true, emailUpdatesBy: 'form', emailUpdatesAt: at, emailUpdatesNote: '', emailUpdatesById: null },
    });
}

const plain = (v: string) => v.toLowerCase().replace(/[‘’ʼ`´]/g, "'").replace(/[“”«»]/g, '"').replace(/\s+/g, ' ')
    .replace(/^[\s"'.,!?:;—–-]+|[\s"'.,!?:;—–-]+$/g, '');

/**
 * Their answer on a call, when Claude's quotes are really in the transcript:
 * the question, then their answer soon after it. Otherwise nothing counts.
 */
export function callConsent(reading: CallReading, transcript: string): { on: boolean; note: string } | null {
    const e = reading.email_updates;
    if (e.answer !== 'yes' && e.answer !== 'no') return null;
    const text = plain(transcript), question = plain(e.question_quote), answer = plain(e.answer_quote);
    if (question.length < 10 || !answer) return null;
    const asked = text.indexOf(question);
    if (asked < 0) return null;
    const answered = text.indexOf(answer, asked + question.length);
    if (answered < 0 || answered - (asked + question.length) > 1500) return null;
    return { on: e.answer === 'yes', note: '“' + e.question_quote.trim() + '” — “' + e.answer_quote.trim() + '”' };
}

// ─── Explorer applications ───────────────────────────────────────────────────

type ExplorerRow = {
    id: string; name: string; email: string; phone: string; status: string; groupInvitedAt: Date | null;
    eventEmails: boolean; consentAt: Date; createdAt: Date; updatedAt: Date; buildyProfile: string;
};
const EXPLORER_FIELDS = { id: true, name: true, email: true, phone: true, status: true, groupInvitedAt: true, eventEmails: true, consentAt: true, createdAt: true, updatedAt: true, buildyProfile: true } as const;
// What changes the profile: the interview ending, Buildy's notes on it, joining the group.
const explorerSeen = (a: ExplorerRow) => [a.status, a.buildyProfile ? createHash('sha1').update(a.buildyProfile).digest('hex').slice(0, 10) : '', a.groupInvitedAt ? 'joined' : ''].join(':');
const interviewing = (a: ExplorerRow) => a.status === 'awaiting' || a.status === 'interview';

/**
 * The person an application belongs to: linked already, else someone with the
 * same email or number who has no application of this kind, or one older than
 * this (the newer application wins), else nobody.
 */
async function matchFor(kind: 'explorer' | 'website', email: string, phone: string, at: number) {
    const or = [...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])];
    if (!or.length) return null;
    const people = await prisma.crmPerson.findMany({ where: { OR: or }, orderBy: { createdAt: 'asc' } });
    for (const p of people) {
        if (kind === 'explorer') {
            if (!p.explorerApplicationId) return p;
            const other = await prisma.explorerApplication.findUnique({ where: { id: p.explorerApplicationId }, select: { createdAt: true } });
            if (!other || other.createdAt.getTime() < at) return p;
        } else {
            const other = readJson<WebsiteApplication>(p.websiteApplication);
            if (!p.websiteApplicationId || !other || other.createdAt < at) return p;
        }
    }
    // Everyone with these details holds a newer application of this kind: this older one stays out.
    return people.length ? 'older' as const : null;
}

let explorerMark = '';
/** Brings Explorer applications in: every minute, and when the list opens if any application changed. */
export async function syncExplorer(force = false) {
    const seen = await prisma.explorerApplication.aggregate({ _count: { _all: true }, _max: { updatedAt: true } });
    const mark = seen._count._all + ':' + (seen._max.updatedAt?.getTime() ?? 0);
    if (!force && mark === explorerMark) return;
    explorerMark = mark;
    const apps = await prisma.explorerApplication.findMany({ select: EXPLORER_FIELDS, orderBy: { createdAt: 'asc' } }) as ExplorerRow[];
    const linked = await prisma.crmPerson.findMany({ where: { explorerApplicationId: { not: null } } });
    const byApp = new Map(linked.map(p => [p.explorerApplicationId!, p]));
    const skipped = await skips('explorer');
    for (const a of apps) {
        let p = byApp.get(a.id) ?? null;
        if (!p) {
            if (skipped.has(a.id)) continue;
            const email = lower(a.email), phone = phoneOf(a.phone);
            const match = await matchFor('explorer', email, phone, a.createdAt.getTime());
            if (match === 'older') continue;
            p = match
                ? await prisma.crmPerson.update({ where: { id: match.id }, data: { explorerApplicationId: a.id, explorerSeen: '', activeAt: new Date(),
                    ...(match.email ? {} : { email }), ...(match.phone ? {} : { phone }) } })
                : await prisma.crmPerson.create({ data: { name: a.name.trim() || email || phone, email, phone, source: 'explorer', explorerApplicationId: a.id, activeAt: a.createdAt, profileDue: false } });
            await formConsent(p.id, a.eventEmails, a.consentAt);
        }
        const seen = explorerSeen(a);
        const data: Record<string, unknown> = {};
        if (seen !== p.explorerSeen) {
            data.explorerSeen = seen;
            data.activeAt = new Date();
            if (!interviewing(a)) Object.assign(data, queueProfile);
        } else if (a.updatedAt.getTime() - p.activeAt.getTime() > DAY) {
            data.activeAt = a.updatedAt;  // still talking with Buildy
        }
        if (Object.keys(data).length) await prisma.crmPerson.update({ where: { id: p.id }, data });
        await restage(p.id);
    }
    // Applications deleted (by staff, or after 12 months): the person stays only
    // if something else holds them (another application, a call, notes).
    const ids = new Set(apps.map(a => a.id));
    for (const p of linked) if (!ids.has(p.explorerApplicationId!)) await unlink(p.id, 'explorer');
}

/** Applications of this kind staff removed from the CRM. */
async function skips(kind: 'explorer' | 'website' | 'media') {
    const rows = await prisma.crmSkip.findMany({ where: { key: { startsWith: kind + ':' } }, select: { key: true } });
    return new Set(rows.map(r => r.key.slice(kind.length + 1)));
}

async function unlink(id: string, kind: 'explorer' | 'website') {
    const p = await prisma.crmPerson.update({ where: { id }, data: kind === 'explorer' ? { explorerApplicationId: null, explorerSeen: '' } : { websiteApplicationId: null }, include: { _count: { select: { calls: true, mediaLeads: true, staffAlerts: true } } } });
    // Someone who came in as a media lead: what the team set by hand keeps them, as when the lead goes (bringLeads).
    const byHand = p.source === 'media' && (p.stageSetById || p.followUpOn || p.emailUpdatesById || p._count.staffAlerts);
    if (!byHand && p.source !== 'manual' && !p.explorerApplicationId && !p.websiteApplicationId && !p._count.mediaLeads && !p._count.calls && !p.notes.trim()) {
        await prisma.crmPerson.delete({ where: { id } });
        return;
    }
    await restage(id);
}

// ─── Media leads ─────────────────────────────────────────────────────────────

const clientOf = (leads: { status: string }[]): Client | '' => !leads.length ? ''
    : leads.some(l => l.status === 'won') ? 'client' : leads.some(l => l.status !== 'lost' && l.status !== 'declined') ? 'potential' : 'past';

let mediaMark = '', mediaSync: Promise<void> = Promise.resolve();
/**
 * Brings media leads in: every minute, and when a screen that shows them opens,
 * if any lead changed. The person is matched by WhatsApp number; someone may
 * have several leads. One at a time, so two screens don't make the same person twice.
 */
export function syncMedia(): Promise<void> {
    mediaSync = mediaSync.then(bringLeads, bringLeads);
    return mediaSync;
}
const leadsMark = async () => {
    const seen = await prisma.mediaLead.aggregate({ _count: { _all: true }, _max: { updatedAt: true } });
    return seen._count._all + ':' + (seen._max.updatedAt?.getTime() ?? 0);
};
async function bringLeads() {
    // As they are now: one that arrives while this runs is brought in next time.
    const mark = await leadsMark();
    if (mark === mediaMark) return;
    const skipped = await skips('media');
    for (const l of await prisma.mediaLead.findMany({ where: { crmPersonId: null }, orderBy: { createdAt: 'asc' } })) {
        if (skipped.has(l.id)) continue;
        const phones = [...new Set([phoneOf(l.phone), phoneOf(l.waId)].filter(Boolean))];
        const match = phones.length ? await prisma.crmPerson.findFirst({ where: { phone: { in: phones } }, orderBy: { createdAt: 'asc' } }) : null;
        // Buildy's profile is about joining BIES: it isn't written for someone who only applied for the Media Engine.
        const person = match ?? await prisma.crmPerson.create({ data: { name: l.name.trim() || l.business.trim() || phones[0] || 'Media lead', phone: phones[0] ?? '', source: 'media', activeAt: l.createdAt, profileDue: false } });
        await prisma.mediaLead.update({ where: { id: l.id }, data: { crmPersonId: person.id } });
    }
    for (const p of await prisma.crmPerson.findMany({ where: { OR: [{ mediaLeads: { some: {} } }, { client: { not: '' } }] }, include: { mediaLeads: { select: { status: true, updatedAt: true } } } })) {
        // Their leads were deleted (by staff, or after 12 months): the person stays only if something else holds them, or the team made them more than that.
        if (!p.mediaLeads.length && (await prisma.crmPerson.deleteMany({ where: {
            id: p.id, source: 'media', mediaLeads: { none: {} }, explorerApplicationId: null, websiteApplicationId: null, calls: { none: {} }, staffAlerts: { none: {} },
            notes: '', stageSetById: null, email: '', emailUpdatesById: null, followUpOn: '',
        } })).count) continue;
        const client = clientOf(p.mediaLeads), at = Math.max(0, ...p.mediaLeads.map(l => l.updatedAt.getTime()));
        if (client === p.client && at - p.activeAt.getTime() <= DAY) continue;
        await prisma.crmPerson.update({ where: { id: p.id }, data: { client, activeAt: client === p.client ? new Date(at) : new Date() } });
        void pingStaff('person', p.id);
    }
    mediaMark = mark;
}

/** The CRM record of a media lead, for the lead's page; null when staff deleted it from the CRM. */
export async function personForLead(leadId: string) {
    await syncMedia();
    const lead = await prisma.mediaLead.findUnique({ where: { id: leadId }, select: { crmPerson: { select: { id: true, stage: true, client: true } } } });
    return lead?.crmPerson ?? null;
}

const LEAD_FIELDS = { id: true, code: true, business: true, status: true, withStaff: true, score: true, closeCode: true, followUpOn: true, callStartAt: true, callCanceledAt: true, decidedAt: true, createdAt: true } as const;
const NEWEST_LEADS = { select: LEAD_FIELDS, orderBy: { createdAt: 'desc' as const } };

// ─── The website's paid-plan applications ────────────────────────────────────

const websiteItem = z.object({
    applicationId: z.string().min(1).max(100),
    createdAt: z.number(),
    status: z.string().default('applied'),
    interviewAt: z.number().nullable().default(null),
    decision: z.string().default('open'),
    tier: z.string().default(''),
    period: z.string().default(''),
    amount: z.number().default(0),
    currency: z.string().default(''),
    emailUpdates: z.boolean().default(false),
    termsAcceptedAt: z.string().default(''),
    fields: z.array(z.object({ label: z.string(), answer: z.union([z.string(), z.boolean()]) })).default([]),
}).passthrough();

export const websiteConnected = () => (process.env.MEMBERSHIP_REVIEW_KEY || '').length >= 32;
let websiteReadAt = 0, websiteProblem = '', websiteOkAt = 0;
export const websiteState = () => ({ connected: websiteConnected(), readAt: websiteOkAt ? new Date(websiteOkAt).toISOString() : null, problem: websiteProblem });

/** Brings the website's paid-plan applications in, every 10 minutes (the website keeps them 12 months). */
export async function syncWebsite(force = false) {
    if (!websiteConnected() || (!force && Date.now() - websiteReadAt < 10 * 60_000)) return;
    websiteReadAt = Date.now();
    const items: z.infer<typeof websiteItem>[] = [];
    let before = Number.MAX_SAFE_INTEGER;
    try {
        for (let page = 0; page < 20; page++) {
            const res = await fetch(site() + '/api/admin/membership-applications?filter=all&before=' + before, {
                headers: { Authorization: 'Bearer ' + process.env.MEMBERSHIP_REVIEW_KEY }, redirect: 'error', signal: AbortSignal.timeout(15_000),
            });
            if (!res.ok) { websiteProblem = res.status === 401 ? 'key' : 'status:' + res.status; return; }
            const body = await res.json() as { items?: unknown[]; next?: number | null };
            for (const raw of body.items ?? []) {
                const item = websiteItem.safeParse(raw);
                if (item.success) items.push(item.data);
            }
            if (body.next == null) break;
            before = body.next;
        }
    } catch {
        websiteProblem = 'unreachable';
        return;
    }
    websiteProblem = '';
    websiteOkAt = Date.now();
    items.sort((a, b) => a.createdAt - b.createdAt);
    for (const item of items) await fromWebsite(item);
}

async function fromWebsite(item: z.infer<typeof websiteItem>) {
    const field = (label: string, i: number) => String((item.fields.find(f => f.label === label) ?? item.fields[i])?.answer ?? '').trim();
    const name = field('Name', 0), email = lower(field('Email', 1)), phone = phoneOf(field('Phone', 2));
    const contact = new Set(['Name', 'Email', 'Phone']);
    const web: WebsiteApplication = {
        tier: item.tier, period: item.period, amount: item.amount, currency: item.currency, status: item.status, decision: item.decision,
        interviewAt: item.interviewAt, createdAt: item.createdAt,
        answers: item.fields.filter((f, i) => !(contact.has(f.label) && i < 3)).map(f => ({ label: f.label, answer: typeof f.answer === 'boolean' ? (f.answer ? 'Yes' : 'No') : f.answer })),
    };
    const json = JSON.stringify(web);
    let p = await prisma.crmPerson.findUnique({ where: { websiteApplicationId: item.applicationId } });
    if (!p) {
        if (await prisma.crmSkip.findUnique({ where: { key: 'website:' + item.applicationId } })) return;
        const match = await matchFor('website', email, phone, item.createdAt);
        if (match === 'older') return;
        p = match
            ? await prisma.crmPerson.update({ where: { id: match.id }, data: { websiteApplicationId: item.applicationId, websiteApplication: json, ...queueProfile, activeAt: new Date(),
                ...(match.email ? {} : { email }), ...(match.phone ? {} : { phone }) } })
            : await prisma.crmPerson.create({ data: { name: name || email || phone || 'Applicant', email, phone, source: 'website', websiteApplicationId: item.applicationId,
                websiteApplication: json, activeAt: new Date(item.createdAt), profileDue: true } });
        const ticked = item.termsAcceptedAt ? new Date(item.termsAcceptedAt) : new Date(item.createdAt);
        await formConsent(p.id, item.emailUpdates, isNaN(ticked.getTime()) ? new Date(item.createdAt) : ticked);
    } else if (p.websiteApplication !== json) {
        const before = readJson<WebsiteApplication>(p.websiteApplication);
        const moved = !before || before.status !== web.status || before.decision !== web.decision || before.interviewAt !== web.interviewAt;
        await prisma.crmPerson.update({ where: { id: p.id }, data: { websiteApplication: json, ...(moved ? { activeAt: new Date() } : {}) } });
    }
    await restage(p.id);
}

// ─── Buildy's profile ────────────────────────────────────────────────────────

const fmtDay = (d: Date | number) => new Date(d).toISOString().slice(0, 10);
type Source = { kind: 'application' | 'interview' | 'media' | 'call'; at: string; id?: string; readAt?: string };
type StoredCallReading = CallReading & { readAt?: string };

/** Everything Buildy reads to write someone's profile, oldest first, and what it came from. */
async function materialFor(p: { id: string; name: string; plan: string; explorerApplicationId: string | null; websiteApplication: string }) {
    const parts: string[] = [], from: Source[] = [];
    const web = readJson<WebsiteApplication>(p.websiteApplication);
    if (web && web.answers.some(a => a.answer.trim())) {
        parts.push('## Their membership application (' + [web.tier, web.period].filter(Boolean).join(', ') + '), ' + fmtDay(web.createdAt) + '\n'
            + web.answers.filter(a => a.answer.trim()).map(a => 'Q: ' + a.label + '\nA: ' + a.answer.slice(0, 4000)).join('\n\n'));
        from.push({ kind: 'application', at: fmtDay(web.createdAt) });
    }
    if (p.explorerApplicationId) {
        const app = await prisma.explorerApplication.findUnique({ where: { id: p.explorerApplicationId }, select: { createdAt: true, publicBio: true, status: true } });
        const rows = app ? await prisma.explorerMessage.findMany({ where: { applicationId: p.explorerApplicationId }, orderBy: { createdAt: 'asc' } }) : [];
        const lines = rows.filter(m => m.author !== 'auto' && m.delivery !== 'held' && !undelivered(m) && m.body.trim())
            .map(m => (m.direction === 'in' ? 'Applicant' : m.author === 'team' ? 'BIES team' : 'Buildy') + ': ' + m.body);
        if (app && (lines.length || app.publicBio.trim())) {
            parts.push('## Their Explorer application and WhatsApp interview with Buildy, ' + fmtDay(app.createdAt) + '\n'
                + (app.publicBio.trim() ? 'Their bio: ' + app.publicBio.trim() + '\n\n' : '') + lines.join('\n').slice(-40_000));
            from.push({ kind: 'interview', at: fmtDay(app.createdAt) });
        }
    }
    for (const l of await prisma.mediaLead.findMany({ where: { crmPersonId: p.id }, orderBy: { createdAt: 'asc' } })) {
        const seen = readJson<{ summary?: string; about?: string }>(l.profile), said = readJson<{ answers?: Record<string, string> }>(l.interview)?.answers ?? {};
        const lines = [seen?.about, seen?.summary || l.summary, ...Object.values(said).map(a => 'They said: ' + a)].filter(Boolean);
        if (!lines.length) continue;
        parts.push('## Their application for the BIES Media Engine (BIES filming and marketing for their business), for ' + l.business + ', ' + fmtDay(l.createdAt) + '\n' + lines.join('\n').slice(0, 6000));
        from.push({ kind: 'media', at: fmtDay(l.createdAt) });
    }
    const calls = await prisma.crmCall.findMany({ where: { personId: p.id, status: 'done' }, orderBy: { createdAt: 'asc' } });
    for (const call of calls) {
        const r = readJson<StoredCallReading>(call.reading);
        if (!r) continue;
        const at = call.heldOn || fmtDay(call.createdAt);
        parts.push('## A call with the BIES team, ' + at + '\n' + r.summary
            + (r.personal.length ? '\nWhat they shared: ' + r.personal.join('; ') : '')
            + (r.follow_ups.length ? '\nTo follow up: ' + r.follow_ups.join('; ') : ''));
        from.push({ kind: 'call', at, id: call.id, readAt: r.readAt });
    }
    return { text: parts.length ? 'Name: ' + p.name + (p.plan ? '\nApplied for: ' + p.plan : '') + '\n\n' + parts.join('\n\n') : '', from };
}

export type StoredProfile = CrmProfile & { total: number; from: Source[] };
const total = (s: CrmProfile['scores']) => (s.builder.score + s.community.score + s.el_salvador.score + s.contributes.score) * 5;
const AREAS = ['builder', 'community', 'el_salvador', 'contributes'] as const;
/** The screening score's bands, for the CRM's score too. */
export const fitOfScore = (score: number) => score >= 80 ? 'strong' : score >= 60 ? 'good' : score >= 40 ? 'unclear' : 'weak';
/**
 * Buildy's score once it has read a call with them: written from the screening
 * and every call since, so it replaces the screening's score on the Explorer
 * pages. null until the profile includes a call.
 */
export function callScore(profile: string): StoredProfile | null {
    const p = readJson<StoredProfile>(profile);
    if (!p || !Array.isArray(p.from) || !p.from.some(s => s?.kind === 'call')) return null;
    const valid = AREAS.every(k => {
        const part = p.scores?.[k];
        return part && Number.isInteger(part.score) && part.score >= 0 && part.score <= 5 && typeof part.why === 'string';
    });
    return valid && p.total === total(p.scores) ? p : null;
}

const profiling = new Set<string>();
/** Write a profile from one snapshot. New material and interrupted attempts stay queued. */
export async function profilePerson(id: string) {
    if (profiling.has(id) || !claudeReady()) return;
    profiling.add(id);
    const snapshot = { id, profileTriedAt: new Date(), profileDue: true };
    try {
        const attempt = await prisma.crmPerson.updateMany({ where: { id }, data: { profileDue: true, profileTriedAt: snapshot.profileTriedAt, profileError: '' } });
        if (!attempt.count) return;
        const p = await prisma.crmPerson.findUnique({ where: { id } });
        if (!p) return;
        // Leave the work queued through the model call. Only acknowledge the snapshot
        // we actually read, so a later change or a worker restart gets another pass.
        const material = await materialFor(p);
        if (!material.text) {
            await prisma.crmPerson.updateMany({ where: snapshot, data: { profileDue: false, profile: '', profiledAt: null, profileError: '' } });
            return;
        }
        const answer = await claudeCrmProfile('crm:' + id, material.text, p.name);
        if (!answer) {
            await prisma.crmPerson.updateMany({ where: snapshot, data: { profileError: 'unavailable' } });
        } else {
            const profile: StoredProfile = { ...answer, total: total(answer.scores), from: material.from };
            await prisma.crmPerson.updateMany({ where: snapshot, data: { profile: JSON.stringify(profile), profiledAt: new Date(), profileDue: false, profileError: '' } });
        }
        void pingStaff('person', id);
    } catch (error) {
        await prisma.crmPerson.updateMany({ where: snapshot, data: { profileError: 'unavailable' } });
        throw error;
    } finally {
        profiling.delete(id);
    }
}

/** Up to `limit` people whose profile is due; one that failed waits half an hour. */
export async function profileDuePeople(limit = 3) {
    if (!claudeReady()) return 0;
    const due = await prisma.crmPerson.findMany({
        where: { profileDue: true, OR: [{ profileError: '' }, { profileTriedAt: null }, { profileTriedAt: { lt: new Date(Date.now() - 30 * 60_000) } }] },
        orderBy: { activeAt: 'desc' }, take: limit, select: { id: true },
    });
    for (const { id } of due) await profilePerson(id);
    return due.length;
}

// ─── Calls ───────────────────────────────────────────────────────────────────

/** A transcript as people paste or export it: WebVTT and SubRip lose their cue numbers and timings, and keep who said what. */
export function cleanTranscript(raw: string): string {
    return raw.replace(/\r\n?/g, '\n').split('\n')
        .filter(line => !/^\s*WEBVTT\b/.test(line) && !/^\s*NOTE\b/.test(line) && !/^\s*\d+\s*$/.test(line)
            && !/^\s*(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->/.test(line))
        .map(line => line.replace(/<v(?:\.[^\s>]+)?\s+([^>]+)>/g, '$1: ').replace(/<\/?[a-z][^>]*>/gi, '').trimEnd())
        .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const reading = new Set<string>();
/** Buildy reads a call: its notes, and their answer on email updates when it's found in the transcript. Then the profile again. */
export async function readCall(callId: string) {
    if (reading.has(callId)) return;
    reading.add(callId);
    try {
        const call = await prisma.crmCall.findUnique({ where: { id: callId }, include: { person: { select: { id: true, name: true } } } });
        if (!call) return;
        const answer = claudeReady() ? await claudeReadCall('crm:' + call.personId, call.transcript, call.person.name, svDay()) : null;
        if (!await prisma.crmCall.findUnique({ where: { id: callId }, select: { id: true } })) return;
        if (!answer) {
            await prisma.crmCall.update({ where: { id: callId }, data: { status: 'failed' } });
            void pingStaff('person', call.personId);
            return;
        }
        const now = new Date();
        const consent = callConsent(answer, call.transcript);
        await prisma.$transaction(async tx => {
            await tx.crmCall.update({ where: { id: callId }, data: { status: 'done', reading: JSON.stringify({ ...answer, readAt: now.toISOString() }) } });
            if (consent) {
                const held = call.heldOn ? new Date(call.heldOn + 'T12:00:00Z') : call.createdAt;
                const at = held > now ? now : held;
                await tx.crmPerson.updateMany({
                    where: { id: call.personId, OR: [{ emailUpdatesAt: null }, { emailUpdatesAt: { lte: at } }] },
                    data: { emailUpdates: consent.on, emailUpdatesBy: 'call', emailUpdatesAt: at, emailUpdatesNote: consent.note, emailUpdatesById: call.addedById },
                });
            }
            await tx.crmPerson.update({ where: { id: call.personId }, data: { ...queueProfile, activeAt: now } });
        });
        void pingStaff('person', call.personId);
        await profilePerson(call.personId);
    } finally {
        reading.delete(callId);
    }
}

/** Calls left reading when the server stopped: read again. */
async function readStuckCalls() {
    const stuck = await prisma.crmCall.findMany({ where: { status: 'reading', createdAt: { lt: new Date(Date.now() - 5 * 60_000) } }, select: { id: true }, take: 3 });
    for (const { id } of stuck) await readCall(id);
}

// ─── The worker ──────────────────────────────────────────────────────────────

let working = false;
async function tick() {
    if (working) return;
    working = true;
    try {
        await syncExplorer(true);
        await syncWebsite();
        await syncMedia();
        await sendDueFollowUps();
        if (claudeReady()) { await readStuckCalls(); await profileDuePeople(); }
    } catch (err) {
        console.error('[crm] background work failed:', (err as Error)?.message?.slice(0, 200));
    } finally {
        working = false;
    }
}
/** Every minute: new applicants, the website's applications (every 10 minutes) and profiles that are due. */
export function startCrm() {
    void tick();
    setInterval(() => { void tick(); }, 60_000).unref();
}

/** Privacy notice: not a member or a client, and nothing has happened for 12 months. */
export async function deleteOldCrmPeople(): Promise<number> {
    const { count } = await prisma.crmPerson.deleteMany({ where: { stage: { not: 'member' }, client: { not: 'client' }, activeAt: { lt: new Date(Date.now() - 365 * DAY) } } });
    // Every application a skip names is gone by then (both are kept 12 months).
    await prisma.crmSkip.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 395 * DAY) } } });
    return count;
}

// ─── What staff see and do ───────────────────────────────────────────────────

const short = (p: { profile: string }) => {
    const profile = readJson<StoredProfile>(p.profile);
    return { score: profile ? profile.total : null, about: profile ? (profile.venture || profile.work || '') : '' };
};

/** Each Explorer application's reason for "Not yet", or for a decline after the call, by application id. */
const CLOSED = ['not_yet', 'declined'];
async function declineCodes(ids: (string | null)[]) {
    const wanted = ids.filter((id): id is string => Boolean(id));
    if (!wanted.length) return new Map<string, string>();
    const rows = await prisma.explorerApplication.findMany({ where: { id: { in: wanted }, status: { in: CLOSED }, declineCode: { not: '' } }, select: { id: true, declineCode: true } });
    return new Map(rows.map(r => [r.id, r.declineCode]));
}

/** A day to follow up on: theirs, or the day to check in on one of their media leads. */
const toFollowUp = (by?: string) => {
    const due = { followUpOn: { not: '', ...(by ? { lte: by } : {}) } };
    return { OR: [due, { mediaLeads: { some: due } }] };
};

export async function listPeople(show: Show, emailsOnly: boolean, q: string, me: string, options: { followUps?: boolean; reason?: DeclineCode | ''; client?: Client | '' } = {}) {
    await syncExplorer();
    await syncMedia();
    const bells = await bellsFor(me);
    const search = q ? [{ name: { contains: q } }, { email: { contains: q.toLowerCase() } }, { phone: { contains: q.replace(/[^\d+]/g, '') || q } }, { mediaLeads: { some: { business: { contains: q } } } }] : null;
    const stageWhere = show === 'active' ? { stage: { in: IN_PROGRESS } } : show === 'members' ? { stage: 'member' } : show === 'clients' ? { client: options.client ? options.client : { in: ['potential', 'client'] } } : show === 'not_yet' || show === 'declined' ? { stage: show } : {};
    // Not yet or declined, for one reason: the people whose Explorer application has it.
    const reason = (show === 'declined' || show === 'not_yet') && options.reason ? options.reason : '';
    const forReason = reason ? (await prisma.explorerApplication.findMany({ where: { status: show, declineCode: reason }, select: { id: true } })).map(a => a.id) : null;
    const people = await prisma.crmPerson.findMany({
        where: { ...stageWhere, ...(emailsOnly ? { emailUpdates: true } : {}), ...(options.followUps ? { AND: [toFollowUp()] } : {}),
            ...(forReason ? { explorerApplicationId: { in: forReason } } : {}), ...(search ? { OR: search } : {}) },
        // Follow-ups: the soonest first, whatever happened last (sorted below, by their own day or a media lead's).
        orderBy: { activeAt: 'desc' }, ...(options.followUps ? {} : { take: 300 }), include: { mediaLeads: NEWEST_LEADS, _count: { select: { calls: true } } },
    });
    const dayFor = (p: { followUpOn: string; mediaLeads: { followUpOn: string }[] }) => [p.followUpOn, ...p.mediaLeads.map(l => l.followUpOn)].filter(Boolean).sort()[0] ?? '';
    if (options.followUps) people.sort((a, b) => dayFor(a).localeCompare(dayFor(b))).splice(300);
    const byStage = await prisma.crmPerson.groupBy({ by: ['stage'], _count: { _all: true } });
    const n = (stages: readonly string[]) => byStage.filter(g => stages.includes(g.stage)).reduce((sum, g) => sum + g._count._all, 0);
    const codes = await declineCodes(people.map(p => p.explorerApplicationId));
    // The reasons people are in Not yet, and in Declined, with how many each.
    const reasonsFor = async (stage: Stage) => {
        const there = await prisma.crmPerson.findMany({ where: { stage, explorerApplicationId: { not: null } }, select: { explorerApplicationId: true } });
        const tally: Record<string, number> = {};
        for (const code of (await declineCodes(there.map(p => p.explorerApplicationId))).values()) tally[code] = (tally[code] ?? 0) + 1;
        return tally;
    };
    const [reasons, notYetReasons] = [await reasonsFor('declined'), await reasonsFor('not_yet')];
    // Which filters hold something waiting for me: a dot beside their count.
    const ringing = (await prisma.crmPerson.findMany({ where: { id: { in: [...bells.people.keys()] } }, select: { stage: true, client: true } }));
    const ringingAt = (stages: readonly string[]) => ringing.some(p => stages.includes(p.stage));
    const today = svDay();
    const clients = await prisma.crmPerson.groupBy({ by: ['client'], _count: { _all: true } });
    const clientCount = (tag: Client) => clients.find(c => c.client === tag)?._count._all ?? 0;
    return {
        people: people.map(p => ({ id: p.id, client: p.client, business: p.mediaLeads[0]?.business ?? '', name: p.name, stage: p.stage, plan: p.plan, source: p.source, emailUpdates: p.emailUpdates,
            activeAt: p.activeAt, calls: p._count.calls, ...short(p),
            bell: bells.people.get(p.id) ?? null,
            declineCode: CLOSED.includes(p.stage) && p.explorerApplicationId ? codes.get(p.explorerApplicationId) || '' : '',
            followUpOn: dayFor(p), followUpDue: Boolean(dayFor(p)) && dayFor(p) <= today })),
        counts: { all: n(STAGES), active: n(IN_PROGRESS), members: n(['member']), notYet: n(['not_yet']), declined: n(['declined']), emailUpdates: await prisma.crmPerson.count({ where: { emailUpdates: true } }),
            clients: clientCount('potential') + clientCount('client'), clientTags: { potential: clientCount('potential'), client: clientCount('client') },
            followUps: await prisma.crmPerson.count({ where: toFollowUp() }),
            followUpsDue: await prisma.crmPerson.count({ where: toFollowUp(today) }), reasons, notYetReasons },
        bells: { all: ringing.length > 0, active: ringingAt(IN_PROGRESS), members: ringingAt(['member']), clients: ringing.some(p => p.client === 'potential' || p.client === 'client'), not_yet: ringingAt(['not_yet']), declined: ringingAt(['declined']) },
        website: websiteState(),
        claude: claudeReady(),
    };
}

export async function getPerson(id: string, me: string) {
    await syncMedia();
    const p = await prisma.crmPerson.findUnique({ where: { id }, include: { calls: { orderBy: { createdAt: 'desc' } }, mediaLeads: NEWEST_LEADS } });
    if (!p) return null;
    const explorer = p.explorerApplicationId ? await prisma.explorerApplication.findUnique({ where: { id: p.explorerApplicationId },
        select: { id: true, code: true, status: true, groupInvitedAt: true, declineCode: true, declineReason: true, afterCallAt: true, afterCallById: true, decidedAt: true, decidedBy: true, callStartAt: true, callCanceledAt: true } }) : null;
    const account = p.email ? await prisma.user.findFirst({ where: { email: p.email, deletedAt: null }, select: { id: true, profile: { select: { name: true } } } }) : null;
    const followUpTo = readJson<string[]>(p.followUpTo) ?? [];
    const names = await senderNames([p.stageSetById, p.emailUpdatesById, p.followUpById, explorer?.afterCallById ?? null, explorer?.decidedBy ?? null, ...followUpTo, ...p.calls.map(c => c.addedById)]);
    const web = readJson<WebsiteApplication>(p.websiteApplication);
    const [actions, appLinks, leadLinks] = await Promise.all([teamActions('person', id, me), linksPending('application', explorer ? [explorer] : []), linksPending('lead', p.mediaLeads)]);
    const nameOf = (userId: string | null | undefined) => userId ? names.get(userId) || '' : '';
    return {
        id: p.id, name: p.name, email: p.email, phone: p.phone, source: p.source, plan: p.plan, stage: p.stage,
        stageSetBy: p.stageSetById ? names.get(p.stageSetById) || '' : null,
        createdAt: p.createdAt, activeAt: p.activeAt, notes: p.notes,
        emailUpdates: { on: p.emailUpdates, by: p.emailUpdatesBy, at: p.emailUpdatesAt, note: p.emailUpdatesNote, who: p.emailUpdatesById ? names.get(p.emailUpdatesById) || '' : '' },
        profile: readJson<StoredProfile>(p.profile), profiledAt: p.profiledAt, profileDue: p.profileDue,
        profileWaiting: p.profileDue && !p.profileError, profileProblem: p.profileError ? 'unavailable' : '',
        claude: claudeReady(),
        explorer: explorer ? { id: explorer.id, code: explorer.code, status: explorer.status, linkPending: appLinks.get(explorer.id) ?? '', joined: Boolean(explorer.groupInvitedAt),
            // Declined after the call: why, the team's note, when and by whom.
            ...(explorer.status === 'declined' && explorer.afterCallAt ? { declined: { code: explorer.declineCode, note: explorer.declineReason, at: explorer.afterCallAt,
                by: nameOf(explorer.afterCallById) } } : {}),
            // "Not yet": the same, at review or after the call.
            ...(explorer.status === 'not_yet' ? { notYet: { code: explorer.declineCode, note: explorer.declineReason, at: explorer.afterCallAt ?? explorer.decidedAt,
                by: nameOf(explorer.afterCallAt ? explorer.afterCallById : explorer.decidedBy) } } : {}),
            afterCall: Boolean(explorer.afterCallAt) } : null,
        // Media Engine: potential client, client or past, and their leads, the newest first.
        client: p.client,
        media: p.mediaLeads.map(({ followUpOn, decidedAt: _decided, ...l }) => ({ ...l, linkPending: leadLinks.get(l.id) ?? '', fit: l.score == null ? null : fitOfScore(l.score), checkIn: followUpOn ? { on: followUpOn, due: followUpOn <= svDay() } : null })),
        // Team actions: the same threads as on their Explorer application and their media leads.
        actions, alerts: flatAlerts(actions),
        followUp: followUpOf(p, names),
        suggestion: suggestedFollowUp(p.calls),
        website: web ? { ...web, interviewAt: web.interviewAt ? new Date(web.interviewAt).toISOString() : null, createdAt: new Date(web.createdAt).toISOString() } : null,
        account: account ? { id: account.id, name: account.profile?.name || '' } : null,
        calls: p.calls.map(c => ({ id: c.id, heldOn: c.heldOn, status: c.status, reading: readJson<CallReading>(c.reading), addedBy: c.addedById ? names.get(c.addedById) || '' : '',
            createdAt: c.createdAt, length: c.transcript.length })),
    };
}

// ─── Follow-ups ──────────────────────────────────────────────────────────────
// The team picks a day to get back to someone: they're moving here in January,
// or want to come to an event before they pay. On that day, from 8:00 in El
// Salvador, Buildy notifies the admins the team chose, once.

export const SV_OFFSET = 6 * 3600e3; // El Salvador: UTC−6, no daylight saving
export const REMIND_FROM_HOUR = 8;
/** The day in El Salvador, yyyy-mm-dd. */
export const svDay = (at = new Date()) => new Date(at.getTime() - SV_OFFSET).toISOString().slice(0, 10);
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T12:00:00Z')) && new Date(v + 'T12:00:00Z').toISOString().slice(0, 10) === v;

/** What's wrong with a follow-up day, or '': today or later, within a year. */
export function followUpProblem(on: string, now = new Date()): string {
    if (!isDay(on)) return 'Pick a day.';
    if (on < svDay(now)) return 'Pick today or a later day.';
    if (on > svDay(new Date(now.getTime() + 365 * DAY))) return 'Pick a day within a year.';
    return '';
}

export interface FollowUpInput { on: string; note: string; to: string[] }

function followUpOf(p: { followUpOn: string; followUpNote: string; followUpTo: string; followUpById: string | null; followUpSetAt: Date | null; followUpSentAt: Date | null }, names: Map<string, string>) {
    if (!p.followUpOn) return null;
    const to = readJson<string[]>(p.followUpTo) ?? [];
    return { on: p.followUpOn, note: p.followUpNote, due: p.followUpOn <= svDay(), to: to.map(id => ({ id, name: names.get(id) || '' })),
        by: p.followUpById ? names.get(p.followUpById) || '' : '', setAt: p.followUpSetAt, sentAt: p.followUpSentAt };
}

/** The day Buildy read in the newest call to get back in touch, if it's still ahead. */
function suggestedFollowUp(calls: { status: string; reading: string; createdAt: Date }[]) {
    const newest = [...calls].filter(c => c.status === 'done').sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    const next = newest ? readJson<CallReading>(newest.reading)?.next_contact : null;
    if (!next?.date || followUpProblem(next.date)) return null;
    return { on: next.date, why: next.why };
}

/** Sets (or moves) the follow-up; Buildy reminds the admins in `to` (the one who set it, when none). */
export async function setFollowUp(adminId: string, id: string, input: FollowUpInput) {
    const problem = followUpProblem(input.on);
    if (problem) return { status: 400 as const, error: problem };
    const to = await adminsAmong(input.to.length ? input.to : [adminId]);
    if (!to.length) return { status: 400 as const, error: 'Choose who Buildy reminds.' };
    const { count } = await prisma.crmPerson.updateMany({ where: { id }, data: {
        followUpOn: input.on, followUpNote: input.note.trim(), followUpTo: JSON.stringify(to), followUpById: adminId, followUpSetAt: new Date(), followUpSentAt: null, activeAt: new Date(),
    } });
    if (!count) return { status: 404 as const };
    await audit(adminId, 'CRM_FOLLOW_UP', id, { on: input.on, to: to.length });
    void pingStaff('person', id);
    return { status: 200 as const };
}

/** Done (or no longer needed: the team decided again). */
export async function clearFollowUp(adminId: string, id: string, why: 'done' | 'changed' = 'done') {
    const p = await prisma.crmPerson.findUnique({ where: { id }, select: { followUpOn: true } });
    if (!p) return 404 as const;
    if (!p.followUpOn) return 200 as const;
    await prisma.crmPerson.update({ where: { id }, data: { followUpOn: '', followUpNote: '', followUpTo: '', followUpById: null, followUpSetAt: null, followUpSentAt: null, activeAt: new Date() } });
    await audit(adminId, 'CRM_FOLLOW_UP_DONE', id, { on: p.followUpOn, why });
    void pingStaff('person', id);
    return 200 as const;
}

export const dayText = (day: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(day + 'T12:00:00Z'));

/** The follow-ups due today (or missed while the server was down): a notification each, once, from 8:00 in El Salvador. */
export async function sendDueFollowUps(now = new Date()): Promise<number> {
    if (new Date(now.getTime() - SV_OFFSET).getUTCHours() < REMIND_FROM_HOUR) return 0;
    const today = svDay(now);
    const due = await prisma.crmPerson.findMany({ where: { followUpOn: { not: '', lte: today }, followUpSentAt: null }, orderBy: { followUpOn: 'asc' }, take: 50 });
    let sent = 0;
    for (const p of due) {
        // Once, however many servers or ticks see it.
        const { count } = await prisma.crmPerson.updateMany({ where: { id: p.id, followUpOn: p.followUpOn, followUpSentAt: null }, data: { followUpSentAt: now } });
        if (!count) continue;
        // Whoever was chosen and is still an admin; else the one who set it; else every admin.
        let to = await adminsAmong(readJson<string[]>(p.followUpTo) ?? []);
        if (!to.length && p.followUpById) to = await adminsAmong([p.followUpById]);
        if (!to.length) to = await everyAdmin();
        const when = p.followUpOn === today ? 'today' : '(it was due ' + dayText(p.followUpOn) + ')';
        const body = 'Follow up with ' + p.name + ' ' + when + '.' + (p.followUpNote ? '\n“' + p.followUpNote + '”' : '');
        let reached = 0;
        for (const userId of to) {
            try {
                await createNotification({ userId, type: 'SYSTEM', title: 'Follow-up from Buildy', body, data: { link: '/admin/crm/' + p.id } });
                reached++;
            } catch (err) {
                console.error('[crm] follow-up reminder failed', (err as Error)?.message);
            }
        }
        // It reached nobody: not sent, so the next tick tries again.
        if (!reached) {
            await prisma.crmPerson.updateMany({ where: { id: p.id, followUpSentAt: now }, data: { followUpSentAt: null } });
            continue;
        }
        await prisma.auditLog.create({ data: { action: 'CRM_FOLLOW_UP_DUE', resource: 'crm:' + p.id, metadata: JSON.stringify({ on: p.followUpOn, to: to.length }) } });
        void pingStaff('person', p.id);
        sent++;
    }
    return sent;
}

/** A call since the call link last went (someone called before may be sent it again). */
export const talkedSince = (call: { createdAt: Date }, since: Date | null | undefined) => !since || call.createdAt >= since;

/** For the Buildy page: the CRM record of an application, its follow-up, email updates and what Buildy suggests. */
export async function crmForExplorer(applicationId: string) {
    const p = await prisma.crmPerson.findUnique({ where: { explorerApplicationId: applicationId }, include: { calls: { select: { id: true, status: true, reading: true, createdAt: true } } } });
    if (!p) return null;
    const names = await senderNames([p.followUpById, ...(readJson<string[]>(p.followUpTo) ?? [])]);
    // The newest transcript in (one Buildy couldn't read doesn't count: the team adds it again).
    const app = await prisma.explorerApplication.findUnique({ where: { id: applicationId }, select: { callSince: true } });
    const transcripts = p.calls.filter(c => c.status !== 'failed' && talkedSince(c, app?.callSince));
    const transcriptAt = transcripts.reduce<Date | null>((latest, c) => (!latest || c.createdAt > latest ? c.createdAt : latest), null);
    // The score after the call, and whether Buildy is still working a call into it:
    // reading one, or writing the profile again with one it hasn't used yet.
    const after = callScore(p.profile);
    const sources = new Map(after?.from.filter(s => s?.kind === 'call').map(s => [s.id, s.readAt]));
    const scoring = p.calls.some(c => c.status === 'reading') || (p.profileDue && !p.profileError && p.calls.some(c =>
        c.status === 'done' && (!sources.has(c.id) || sources.get(c.id) !== readJson<StoredCallReading>(c.reading)?.readAt)));

    return { id: p.id, emailUpdates: p.emailUpdates, followUp: followUpOf(p, names), suggestion: suggestedFollowUp(p.calls), calls: p.calls.length, transcriptCount: transcripts.length, transcriptAt,
        score: after ? { score: after.total, fit: fitOfScore(after.total), at: p.profiledAt,
            parts: AREAS.map(key => ({ key, score: after.scores[key]?.score ?? 0, why: after.scores[key]?.why ?? '' })) } : null,
        scoring };
}

/** Staff corrected an Explorer applicant's name or email: the CRM record follows where it still had the old one. */
export async function renameFromExplorer(applicationId: string, before: { name: string; email: string }, after: { name: string; email: string }) {
    const p = await prisma.crmPerson.findUnique({ where: { explorerApplicationId: applicationId }, select: { id: true, name: true, email: true } });
    if (!p) return;
    const data: Record<string, string> = {};
    if (after.name !== before.name && p.name === before.name.trim()) data.name = after.name.trim();
    if (lower(after.email) !== lower(before.email) && p.email === lower(before.email)) data.email = lower(after.email);
    if (!Object.keys(data).length) return;
    await prisma.crmPerson.update({ where: { id: p.id }, data: { ...data, ...queueProfile } });
    void pingStaff('person', p.id);
}

const audit = (userId: string, action: string, id: string, metadata: Record<string, unknown> = {}) =>
    prisma.auditLog.create({ data: { userId, action, resource: 'crm:' + id, metadata: JSON.stringify(metadata) } });

export async function addPerson(adminId: string, input: { name: string; email?: string; phone?: string; notes?: string }) {
    const p = await prisma.crmPerson.create({ data: { name: input.name.trim(), email: lower(input.email), phone: phoneOf(input.phone) || String(input.phone ?? '').trim(),
        notes: input.notes?.trim() ?? '', source: 'manual', stage: 'contact', profileDue: false } });
    await audit(adminId, 'CRM_ADD', p.id);
    return { id: p.id };
}

export async function editPerson(adminId: string, id: string, input: { name?: string; email?: string; phone?: string; notes?: string; stage?: Stage | '' }) {
    const p = await prisma.crmPerson.findUnique({ where: { id } });
    if (!p) return 404 as const;
    const data: Record<string, unknown> = {};
    if (input.name !== undefined) data.name = input.name.trim();
    if (input.email !== undefined) data.email = lower(input.email);
    if (input.phone !== undefined) data.phone = phoneOf(input.phone) || input.phone.trim();
    if (input.notes !== undefined) data.notes = input.notes.trim();
    if (input.stage !== undefined) Object.assign(data, input.stage ? { stage: input.stage, stageSetById: adminId } : { stageSetById: null });
    if (input.stage !== undefined || input.notes !== undefined) data.activeAt = new Date();
    await prisma.crmPerson.update({ where: { id }, data });
    if (input.stage === '') await restage(id);
    await audit(adminId, input.stage !== undefined ? 'CRM_STAGE' : 'CRM_EDIT', id, { fields: Object.keys(input), ...(input.stage !== undefined ? { stage: input.stage || 'automatic' } : {}) });
    return 200 as const;
}

/** Staff set email updates: off any time; on only with a note saying how they agreed (BIES must be able to show it). */
export async function setEmailUpdates(adminId: string, id: string, on: boolean, note: string) {
    const found = await prisma.crmPerson.findUnique({ where: { id }, select: { id: true } });
    if (!found) return 404 as const;
    await prisma.crmPerson.update({ where: { id }, data: { emailUpdates: on, emailUpdatesBy: 'staff', emailUpdatesAt: new Date(), emailUpdatesNote: note.trim(), emailUpdatesById: adminId, activeAt: new Date() } });
    await audit(adminId, 'CRM_EMAIL_UPDATES', id, { on });
    return 200 as const;
}

export async function addCall(adminId: string, personId: string, transcript: string, heldOn: string) {
    const found = await prisma.crmPerson.findUnique({ where: { id: personId }, select: { id: true } });
    if (!found) return null;
    const call = await prisma.crmCall.create({ data: { personId, transcript, heldOn, addedById: adminId, status: claudeReady() ? 'reading' : 'failed' } });
    await prisma.crmPerson.update({ where: { id: personId }, data: { activeAt: new Date() } });
    await audit(adminId, 'CRM_CALL_ADD', personId, { call: call.id, characters: transcript.length });
    if (claudeReady()) later(() => readCall(call.id));
    return { id: call.id, status: call.status };
}

/** The Buildy page's way in: the CRM record of an Explorer application, made now if the sync hasn't yet. */
export async function personForExplorer(applicationId: string) {
    let p = await prisma.crmPerson.findUnique({ where: { explorerApplicationId: applicationId }, include: { _count: { select: { calls: true } } } });
    if (!p) {
        await syncExplorer(true);
        p = await prisma.crmPerson.findUnique({ where: { explorerApplicationId: applicationId }, include: { _count: { select: { calls: true } } } });
    }
    return p ? { id: p.id, calls: p._count.calls } : null;
}

export async function getCall(personId: string, callId: string) {
    const call = await prisma.crmCall.findFirst({ where: { id: callId, personId } });
    return call ? { id: call.id, heldOn: call.heldOn, transcript: call.transcript, status: call.status } : null;
}

export async function readCallAgain(adminId: string, personId: string, callId: string) {
    const call = await prisma.crmCall.findFirst({ where: { id: callId, personId } });
    if (!call) return 404 as const;
    if (!claudeReady()) return 503 as const;
    await prisma.crmCall.update({ where: { id: callId }, data: { status: 'reading' } });
    later(() => readCall(callId));
    return 200 as const;
}

export async function deleteCall(adminId: string, personId: string, callId: string) {
    const { count } = await prisma.crmCall.deleteMany({ where: { id: callId, personId } });
    if (!count) return 404 as const;
    await prisma.crmPerson.update({ where: { id: personId }, data: queueProfile });
    await audit(adminId, 'CRM_CALL_DELETE', personId, { call: callId });
    if (claudeReady()) later(() => profilePerson(personId));
    return 200 as const;
}

export async function profileAgain(adminId: string, id: string) {
    const found = await prisma.crmPerson.findUnique({ where: { id }, select: { id: true } });
    if (!found) return 404 as const;
    if (!claudeReady()) return 503 as const;
    await prisma.crmPerson.update({ where: { id }, data: queueProfile });
    later(() => profilePerson(id));
    return 200 as const;
}

/**
 * Gone for good, with their calls. Their applications stay where they are
 * (Buildy, the website), and aren't brought back into the CRM.
 */
export async function deletePerson(adminId: string, id: string) {
    const p = await prisma.crmPerson.findUnique({ where: { id }, select: { explorerApplicationId: true, websiteApplicationId: true, mediaLeads: { select: { id: true } } } });
    if (!p) return 404 as const;
    const keys = [p.explorerApplicationId && 'explorer:' + p.explorerApplicationId, p.websiteApplicationId && 'website:' + p.websiteApplicationId, ...p.mediaLeads.map(l => 'media:' + l.id)].filter((k): k is string => Boolean(k));
    await prisma.$transaction([
        // What the team was told about them goes too.
        prisma.notification.deleteMany({ where: { data: { contains: '"/admin/crm/' + id + '"' } } }),
        ...keys.map(key => prisma.crmSkip.upsert({ where: { key }, create: { key }, update: {} })),
        prisma.crmPerson.delete({ where: { id } }),
    ]);
    await audit(adminId, 'CRM_DELETE', id);
    return 200 as const;
}
