// Media Leads: a business applies for the BIES Media Engine on the website, then
// sends its code to the BIES WhatsApp number. Buildy asks the five screening
// questions (mediaInterview.ts) and the lead goes to the team in Staff →
// Buildy → Media Leads: "Send call link", "Not yet" or decline, and after the
// call won, "Not yet" or lost. Any of them can be changed later. "Not yet" keeps
// a day to check in, when the team is reminded. Bookings are read from Calendly
// by the lead's code (calendly.ts).
//
// When the form arrives, Buildy looks at the website and social links they
// gave (Claude's web tools: the pages are opened on Anthropic's side) and
// scores the lead for the team: is it a fit, can BIES help, can they afford
// it, how easy is the job. What it saw also words its questions for that
// business. It scores again with their answers when the screening ends. The
// score is advice: the team decides, and the applicant never sees it.
//
// The number is shared with Explorer applicants and general enquiries.
// explorer.service.ts receives every message and asks leadFor() first whether
// it belongs to a lead: by its code, or when the lead's chat is the person's
// most recent one.
//
// WhatsApp takes free-form messages only within 24 hours of the person's last
// one. A decision made later waits for their next message; the page offers
// the team a link to write to them from their own WhatsApp.

import { randomBytes } from 'node:crypto';
import type { BuildyChat, MediaLead, Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { createNotification } from './notification.service';
import { followUpDue, normal, quietHours } from './explorerInterview';
import { MEDIA_PARTS, buildyLine, claudeHandBack, claudeMediaAssessment, claudeMediaResearch, claudeModel, claudeReady, claudeMediaSummary, claudeMediaTurn, mediaReplyText, forTheTeam, type MediaResearch, type Turn } from './buildyClaude';
import { REMIND_FROM_HOUR, SV_OFFSET, dayText, fitOfScore, followUpProblem, personForLead, svDay, type FollowUpInput } from './crm.service';
import { NOT_AUTO, REACHED, WINDOW_MS, alertWatchers, canHandBackLead, canRemindCall, chatTranscript, contactKey, inTurn, latest, leadTranscripts, leadWaits, linkPending, linksPending, lost, lostIn, messageProblem, newerThan, settled, staffFirstName, stored, windowOpen, type HandBackOutcome, type HandedBack } from './buildyInbox.service';
import { againLine, firstName, hiLine, readDesk, shownNumber } from './buildyDesk';
import { adminsAmong, pingStaff, senderNames } from './staffTeam.service';
import { bellsFor, teamActions } from './teamActions.service';
import { chatLink, sendTemplate, sendText, startTyping, voiceTranscript, whatsappReady, type Echo, type Inbound, type Recipient, type SendResult, undelivered } from './whatsappCloud';
import { bookingLink, calendlyStatus } from './calendly';
import {
    NOT_YET_CODES, QUESTIONS, mediaCallReminderText, mediaCallText, mediaDeclineText, mediaFirstQuestion, mediaFollowUp, mediaGreeting, mediaHello, mediaNotYetText, mediaOpening, mediaResume, mediaTurn, newMediaInterview, questionText, readAnswer, readMediaInterview,
    type AnswerRead, type Lang, type MediaInterview, type NotYetCode, type QuestionKey, type Tailored,
    NO_NAME, named,
} from './mediaInterview';

const PAGE = '/admin/buildy/media-leads';
const CODE = /\bMED-([0-9A-F]{6})\b/i;
const digits = (value: string | null | undefined) => String(value || '').replace(/\D/g, '');
const langOf = (lead: { language: string }): Lang => (lead.language === 'es' ? 'es' : 'en');
/** After a lead is closed, its chat stays the person's current one for this long ("Not yet": always, so they can pick it up again). */
const CLOSED_CHAT_MS = 14 * 864e5;
const CLOSED = ['won', 'lost', 'not_yet', 'declined'];
/** A form with no WhatsApp message after this long: the team is told. */
const NO_SHOW_MS = 60 * 60 * 1000;

// ─── Settings ────────────────────────────────────────────────────────────────

function readIds(json: string): string[] {
    try { const list = JSON.parse(json || '[]'); return Array.isArray(list) ? list.filter(id => typeof id === 'string') : []; } catch { return []; }
}

export async function mediaSettings() {
    const row = await prisma.mediaLeadSettings.upsert({ where: { id: 'media' }, create: { id: 'media' }, update: {} });
    return {
        callLink: row.callLink,
        callWith: row.callWith || 'Mattias or Michael from our media team',
        startMonth: row.startMonth,
        /** Admins told about leads; empty: nobody was chosen yet, so all of them. */
        alertIds: readIds(row.alertIds),
        /** Buildy looks at their links and scores each lead; it needs Claude (`claude`). */
        research: row.research,
        claude: claudeReady(),
        calendly: calendlyStatus(),
        /** The approved template a reminder to book the call uses after WhatsApp's 24 hours. */
        callReminderTemplate: process.env.WHATSAPP_TEMPLATE_MEDIA_CALL_REMINDER || '',
    };
}

export async function updateMediaSettings(input: { callLink?: string; callWith?: string; startMonth?: string; alertIds?: string[]; research?: boolean }) {
    const { alertIds, ...rest } = input;
    const data = { ...rest, ...(alertIds ? { alertIds: JSON.stringify([...new Set(alertIds)]) } : {}) };
    await prisma.mediaLeadSettings.upsert({ where: { id: 'media' }, create: { id: 'media', ...data }, update: data });
    return mediaSettings();
}

/** The chosen admins who still are admins, or every admin when none is left (a lead is never missed). */
async function alertRecipients() {
    const { alertIds } = await mediaSettings();
    const admins = await prisma.user.findMany({ where: { isAdmin: true, isBanned: false, deletedAt: null }, select: { id: true } });
    const chosen = admins.filter(a => alertIds.includes(a.id));
    return chosen.length ? chosen : admins;
}

async function alertTeam(lead: { id: string }, title: string, body: string) {
    for (const admin of await alertRecipients()) {
        await createNotification({ userId: admin.id, type: 'SYSTEM', title, body, data: { link: PAGE + '/' + lead.id } }).catch(() => {});
    }
}
const called = (lead: { name: string; business: string }) => lead.name + ' (' + lead.business + ')';

// ─── Applying ────────────────────────────────────────────────────────────────

export interface NewLead { requestId: string; name: string; business: string; phone: string; links: string[] }

/** Nothing known about them yet: Buildy hasn't looked. */
const unread = { research: '', profile: '', score: null, wording: '' };

/** Their website and social media, as they wrote them. */
export function linksOf(lead: { links: string }): string[] {
    try { const list = JSON.parse(lead.links || '[]'); return Array.isArray(list) ? list.filter(l => typeof l === 'string' && l.trim()) : []; } catch { return []; }
}

/**
 * Save the website's form and return the code they send on WhatsApp. The same
 * form sent again (a retry) returns the same code. A new form for the same
 * business and number gets a code of its own: anyone can type someone else's,
 * and never gets theirs back. The earlier one is put away, unless they come
 * with its code after all.
 */
export const createLead = (input: NewLead) => inTurn('form:' + digits(input.phone), () => saveForm(input));
async function saveForm(input: NewLead) {
    const links = JSON.stringify([...new Set(input.links.map(l => l.trim()).filter(Boolean))]);
    const details = { name: input.name.trim(), business: input.business.trim(), links, phone: '+' + digits(input.phone) };
    let lead = await prisma.mediaLead.findUnique({ where: { requestId: input.requestId } });
    // Buildy looks at their links once: again only when the form comes back changed. What it made of the old one goes.
    let look = false;
    if (lead?.status === 'awaiting') {
        const { id, crmPersonId } = lead, changed = lead.links !== links || lead.business !== details.business, moved = lead.phone !== details.phone;
        // Not once they've written: that screening goes by what it began with.
        const { count } = await prisma.mediaLead.updateMany({ where: { id, status: 'awaiting', waId: null, waUserId: null }, data: {
            ...details, consentAt: new Date(), ...(changed ? unread : {}), ...(moved ? { crmPersonId: null } : {}),
        } });
        look = changed && count > 0;
        if (count && crmPersonId && (changed || moved)) await prisma.$transaction(forgottenBy(crmPersonId));
        lead = await prisma.mediaLead.findUniqueOrThrow({ where: { id } });
    }
    const earlier = lead ? [] : (await prisma.mediaLead.findMany({ where: { status: 'awaiting', archivedAt: null, waId: null, waUserId: null, phone: details.phone }, orderBy: { createdAt: 'desc' } }))
        .filter(l => normal(l.business) === normal(details.business));
    const same = earlier.find(l => l.links === links && l.profile && researchState(readResearch(l.research)) !== 'running');
    for (let attempt = 0; !lead; attempt++) {
        const code = 'MED-' + randomBytes(3).toString('hex').toUpperCase();
        try {
            lead = await prisma.mediaLead.create({ data: { ...details, code, requestId: input.requestId, consentAt: new Date(),
                ...(same ? { research: same.research, profile: same.profile, score: same.score, wording: same.wording } : {}) } });
            look = !same;
            await prisma.mediaLead.updateMany({ where: { id: { in: earlier.map(l => l.id) }, status: 'awaiting' }, data: { archivedAt: new Date() } });
        } catch (err) {
            if ((err as { code?: string })?.code !== 'P2002' || attempt >= 4) throw err;
            // The same form twice at once: the other request made it.
            lead = await prisma.mediaLead.findUnique({ where: { requestId: input.requestId } });
        }
    }
    void pingStaff('lead', lead.id);
    if (look) onItsOwn(researchLead(lead.id));
    const message = 'Hi BIES! I’d like to apply for the BIES Media Engine. My application code is ' + lead.code + '.';
    return { code: lead.code, message, whatsappUrl: chatLink(message) };
}

// ─── Straight to WhatsApp ────────────────────────────────────────────────────

const LINK = /(?:https?:\/\/|www\.)[^\s,;<>"')]+|(?<![@\w.-])(?:[a-z0-9-]+\.)+(?:com|net|org|co|io|app|shop|store|sv)(?:\/[^\s,;<>"')]*)?|(?<![\w.@])@[a-z0-9._]{3,30}/gi;
const NOT_THEIRS = /buildinelsalvador\.com|calendly\.com|wa\.me|chat\.whatsapp\.com/i;
/** The website and social pages someone mentioned in their messages. */
export function linksIn(texts: string[]): string[] {
    const found = texts.flatMap(text => text.match(LINK) ?? []).map(l => l.replace(/[.!?]+$/, '')).filter(l => l && !NOT_THEIRS.test(l));
    return [...new Map(found.map(l => [l.toLowerCase(), l])).values()].slice(0, 5);
}

/**
 * Someone who never filled in the form, but wrote on WhatsApp: their chat
 * becomes a media lead, with the conversation so far, ready to review. Buildy
 * does it when they tell it they want media or advertising; the team does it
 * for any other enquiry. The team decides from there, or hands the chat to
 * Buildy, which asks its five questions. The caller runs it in the person's turn.
 */
export async function leadFromChat(chat: BuildyChat, business = '', adminId: string | null = null): Promise<string> {
    const messages = await prisma.buildyChatMessage.findMany({ where: { chatId: chat.id }, orderBy: { createdAt: 'asc' } });
    const desk = readDesk(chat.desk), { startMonth } = await mediaSettings();
    const company = business.trim() || desk?.company?.trim() || '', number = chat.waId ? '+' + digits(chat.waId) : '';
    // Shown until we know their name; Buildy's messages leave it out (named).
    const name = chat.name || (chat.waId ? shownNumber(digits(chat.waId)) : NO_NAME);
    const links = linksIn(messages.filter(m => m.direction === 'in').map(m => m.body));
    const lang: Lang = desk?.lang === 'es' ? 'es' : 'en';
    const state: MediaInterview = { ...newMediaInterview(startMonth), lang, lastPrompt: questionText('lacking', lang, startMonth), unasked: true };
    const summary = [desk?.idea?.trim() && 'What they have in mind: ' + desk.idea.trim(), desk?.linkSent && 'Buildy already sent them the link to book a call with the team.'].filter(Boolean).join('\n');
    const lead = await prisma.$transaction(async (tx) => {
        const made = await tx.mediaLead.create({ data: {
            code: 'MED-' + randomBytes(3).toString('hex').toUpperCase(), requestId: 'chat:' + chat.id + ':' + Date.now(), name, business: company || name,
            phone: number, links: JSON.stringify(links), status: 'review', reviewReason: 'whatsapp', waId: chat.waId, waUserId: chat.waUserId, lastInboundAt: chat.lastInboundAt, lastMessageAt: chat.lastMessageAt,
            interview: JSON.stringify(state), language: lang === 'es' ? 'es' : '', summary, withStaff: chat.withStaff, withStaffById: chat.withStaffById, seenAt: chat.seenAt,
            repliedAt: chat.repliedAt, repliedById: chat.repliedById, teamSpokeAt: messages.filter(m => m.author === 'team').at(-1)?.createdAt ?? null,
            messages: { create: messages.map(m => ({ direction: m.direction, author: m.author === 'contact' ? 'applicant' : m.author, sentById: m.sentById, body: m.body, waMessageId: m.waMessageId, delivery: m.delivery, error: m.error, createdAt: m.createdAt })) },
        } });
        await tx.buildyChat.update({ where: { id: chat.id }, data: { mediaLeadId: made.id } });
        // Who asked whom to look at it comes along.
        await tx.staffAlert.updateMany({ where: { chatId: chat.id }, data: { chatId: null, leadId: made.id } });
        return made;
    });
    void pingStaff('enquiry', chat.id);
    void pingStaff('lead', lead.id);
    if (adminId) await audit(adminId, 'FROM_CHAT', lead);
    else await alertTeam(lead, 'New media lead', (company ? called(lead) : lead.name) + ' wrote on WhatsApp about media and advertising.' + (desk?.linkSent ? ' Buildy sent them the link to book a call.' : '') + ' Tap to review.');
    // Buildy only looks at pages they gave.
    if (links.length) onItsOwn(researchLead(lead.id));
    return lead.id;
}

/** ⋯ → Add to Media Leads, on an enquiry in the inbox. Someone who already has an open lead keeps that one. */
export async function addLeadFromChat(chatId: string, adminId: string, business: string) {
    const found = await prisma.buildyChat.findUnique({ where: { id: chatId } });
    if (!found) return { status: 404 as const };
    return inTurn(contactKey(found), async () => {
        const chat = await prisma.buildyChat.findUnique({ where: { id: chatId } });
        if (!chat) return { status: 404 as const };
        if (chat.mediaLeadId) return { status: 200 as const, id: chat.mediaLeadId };
        // They applied for Explorer in this chat: it goes on with the application.
        if (readDesk(chat.desk)?.applicationId) return { status: 409 as const };
        const who = [chat.waUserId ? { waUserId: chat.waUserId } : null, chat.waId ? { waId: chat.waId } : null].filter(Boolean) as object[];
        const open = who.length ? await prisma.mediaLead.findFirst({ where: { OR: who, status: { notIn: CLOSED } }, orderBy: { createdAt: 'desc' } }) : null;
        return { status: 200 as const, id: open?.id ?? await leadFromChat(chat, business, adminId) };
    });
}

// ─── Buildy's research and score ─────────────────────────────────────────────

interface Research extends Partial<MediaResearch> { state: 'running' | 'done' | 'failed'; at: string }
function readResearch(json: string): Research | null {
    try { const r = JSON.parse(json || '') as Research; return r && typeof r.state === 'string' && typeof r.at === 'string' ? r : null; } catch { return null; }
}
/** A lookup still "running" after this long was cut short (a restart, say): it counts as failed. */
const RESEARCH_MAX_MS = 6 * 60_000;
const researchState = (r: Research | null) => (!r ? '' : r.state === 'running' && Date.now() - new Date(r.at).getTime() > RESEARCH_MAX_MS ? 'failed' : r.state);
/** How long a first "hello" waits for Buildy's look at their pages before the questions start anyway. */
const researchWaitMs = () => Number(process.env.MEDIA_RESEARCH_WAIT_MS ?? 40_000);

export interface LeadProfile {
    score: number;
    fit: string;
    parts: { key: typeof MEDIA_PARTS[number]; score: number; why: string }[];
    confidence: 'low' | 'medium' | 'high';
    summary: string; about: string; sector: string; place: string; audience: string; revenue: string;
    talkingPoints: string[]; concerns: string[];
    /** How many of the five questions they had answered when Buildy scored, and whether it had read their pages. */
    answered: number;
    researched: boolean;
    at: string;
    version: string;
}
function readProfile(json: string): LeadProfile | null {
    try { const p = JSON.parse(json || '') as LeadProfile; return p && typeof p.score === 'number' && Array.isArray(p.parts) ? p : null; } catch { return null; }
}
function readWording(json: string): Tailored | null {
    try { const w = JSON.parse(json || '') as Tailored; return w && typeof w === 'object' ? w : null; } catch { return null; }
}
const scoreLine = (score: number | null | undefined, firstLook = false) => (score == null ? '' : ' Buildy’s ' + (firstLook ? 'first-look ' : '') + 'score: ' + score + '/100.');

const scoringOn = async () => claudeReady() && (await mediaSettings()).research;

// Research and scoring run after the request that started them has been answered.
const running = new Set<Promise<unknown>>();
function onItsOwn(work: Promise<unknown>) {
    const p = work.catch(err => console.error('[Media Leads] Research failed:', (err as Error)?.message?.slice(0, 200))).finally(() => running.delete(p));
    running.add(p);
}
/** For tests: every lookup and score under way has finished. */
export async function mediaResearchSettled() { while (running.size) await Promise.all([...running]); }

/** Buildy looks at the lead's links, then scores the lead. */
export async function researchLead(id: string) {
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead || !(await scoringOn())) return;
    const at = new Date().toISOString();
    await prisma.mediaLead.update({ where: { id }, data: { research: JSON.stringify({ state: 'running', at } satisfies Research) } });
    void pingStaff('lead', id);
    const found = await claudeMediaResearch(contactKey(lead), { ...toldClaude(lead), links: linksOf(lead) });
    // Saved only while this lookup is the lead's latest: the form sent again with other links starts a newer one.
    const { count } = await prisma.mediaLead.updateMany({ where: { id, research: { contains: at } }, data: { research: JSON.stringify({ state: found ? 'done' : 'failed', at, ...found } satisfies Research) } });
    if (!count) return;
    void pingStaff('lead', id);
    await assessLead(id);
}

/** The line after hello and the questions as Claude worded them, each kept only when it's one Buildy may send. */
function checkedWording(a: { hook: { en: string; es: string }; questions: { question: string; en: string; es: string }[] }): Tailored | null {
    const hook = { en: buildyLine(a.hook.en, 'hook'), es: buildyLine(a.hook.es, 'hook') };
    const questions: NonNullable<Tailored['questions']> = {};
    for (const q of a.questions) {
        const en = buildyLine(q.en, 'question'), es = buildyLine(q.es, 'question');
        if (en && es) questions[q.question as QuestionKey] = { en, es };
    }
    const out: Tailored = { ...(hook.en && hook.es ? { hook } : {}), ...(Object.keys(questions).length ? { questions } : {}) };
    return Object.keys(out).length ? out : null;
}

/**
 * Buildy's assessment, from what it read on their pages and what they've
 * answered so far. Before the chat starts it also words the questions for the
 * business. null when there's nothing to go on, or Claude didn't answer.
 */
export async function assessLead(id: string): Promise<LeadProfile | null> {
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead || !(await scoringOn())) return null;
    const { startMonth } = await mediaSettings();
    const state = lead.interview ? readMediaInterview(lead.interview, startMonth) : null;
    const answered = state ? QUESTIONS.filter(key => state.answers[key]).length : 0;
    const r = readResearch(lead.research);
    const research = r?.state === 'done' && r.notes ? { notes: r.notes, sources: r.sources ?? [], searches: r.searches ?? 0 } : null;
    if (!research && !answered) return null;
    const atStart = Boolean(research) && !answered && !lead.withStaff && ['awaiting', 'screening'].includes(lead.status);
    const set: QuestionKey[] = ['lacking', 'goals', 'camera', 'place'];
    const a = await claudeMediaAssessment(contactKey(lead), {
        ...toldClaude(lead), links: linksOf(lead), research, turns: await transcript(id),
        wording: atStart ? Object.fromEntries(set.map(key => [key, questionText(key, 'en', startMonth)])) : null,
    });
    if (!a) return null;
    const score = MEDIA_PARTS.reduce((n, key) => n + a.scores[key].score, 0) * 5;
    const profile: LeadProfile = {
        score, fit: fitOfScore(score), parts: MEDIA_PARTS.map(key => ({ key, score: a.scores[key].score, why: a.scores[key].why.trim() })),
        confidence: a.confidence, summary: a.summary.trim(), about: a.about.trim(), sector: a.sector.trim(), place: a.place.trim(), audience: a.audience.trim(), revenue: a.revenue.trim(),
        talkingPoints: a.talking_points.map(p => p.trim()).filter(Boolean), concerns: a.concerns.map(p => p.trim()).filter(Boolean),
        answered, researched: Boolean(research), at: new Date().toISOString(), version: 'claude:' + claudeModel(),
    };
    const wording = atStart ? checkedWording(a) : null;
    // A first look that finishes late never replaces a score made with their answers, or with a newer look at their pages.
    const now = await prisma.mediaLead.findUnique({ where: { id }, select: { profile: true, research: true } });
    if (!now || (readProfile(now.profile)?.answered ?? 0) > answered || readResearch(now.research)?.at !== r?.at) return null;
    const { count } = await prisma.mediaLead.updateMany({ where: { id, profile: now.profile, research: now.research }, data: { profile: JSON.stringify(profile), score, ...(wording ? { wording: JSON.stringify(wording) } : {}) } });
    if (!count) return null;
    void pingStaff('lead', id);
    return profile;
}

/** Buildy is looking at their pages right now, or has just looked and is writing its questions. */
function looking(lead: MediaLead) {
    const r = readResearch(lead.research);
    return Boolean(r) && Date.now() - new Date(r!.at).getTime() < RESEARCH_MAX_MS && !lead.wording && (r!.state === 'running' || (r!.state === 'done' && !lead.profile));
}
/** Buildy's wording for this lead once its look is over, or null when that takes longer than a person should wait. */
async function wordingSoon(id: string): Promise<Tailored | null> {
    const until = Date.now() + researchWaitMs(), step = Math.max(25, Math.min(1000, researchWaitMs() / 20));
    for (;;) {
        const lead = await prisma.mediaLead.findUnique({ where: { id } });
        if (!lead) return null;
        if (!looking(lead) || Date.now() >= until) return readWording(lead.wording);
        await new Promise(resolve => setTimeout(resolve, step));
    }
}

// ─── WhatsApp ────────────────────────────────────────────────────────────────

const recipient = (lead: MediaLead, inbound?: Inbound): Recipient => {
    const waId = inbound?.waId ?? lead.waId, waUserId = inbound?.waUserId ?? lead.waUserId;
    return { waId, waUserId, phone: waId || waUserId ? null : lead.phone };
};

async function say(lead: MediaLead, body: string, author: 'buildy' | 'team' = 'buildy', to: Recipient = recipient(lead), sentById: string | null = null, decision = false): Promise<SendResult> {
    const result = await sendText(to, body);
    const data = { leadId: lead.id, direction: 'out', author, sentById, body, decision, waMessageId: result.id ?? null, delivery: result.delivery, error: result.error || '' };
    // Its echo may have been recorded first; this record wins.
    if (result.id) await prisma.mediaLeadMessage.upsert({ where: { waMessageId: result.id }, create: data, update: { author, body, sentById, decision } });
    else await prisma.mediaLeadMessage.create({ data });
    await stored(result.id);
    // One that didn't go doesn't make this their current chat.
    if (result.delivery !== 'failed') await prisma.mediaLead.update({ where: { id: lead.id }, data: { lastMessageAt: new Date() } });
    void pingStaff('lead', lead.id);
    return result;
}

/** A template Meta approved, sent for staff; `body` is its words as the chat shows them. */
async function sayTemplate(lead: MediaLead, adminId: string, template: string, language: string, params: string[], body: string): Promise<SendResult> {
    const sent = await sendTemplate(recipient(lead), template, language, params);
    await prisma.mediaLeadMessage.create({ data: { leadId: lead.id, direction: 'out', author: 'team', sentById: adminId, body, waMessageId: sent.id ?? null, delivery: sent.delivery, error: sent.error || '' } });
    await stored(sent.id);
    if (sent.delivery !== 'failed') await prisma.mediaLead.update({ where: { id: lead.id }, data: { lastMessageAt: new Date() } });
    void pingStaff('lead', lead.id);
    return sent;
}

/** Buildy's next step in a screening it's running, saved. null when the team took the chat over or decided while Buildy was thinking: the chat is theirs, so it says nothing. */
async function ifStillBuildys(lead: MediaLead, data: Prisma.MediaLeadUncheckedUpdateManyInput): Promise<MediaLead | null> {
    const { count } = await prisma.mediaLead.updateMany({ where: { id: lead.id, status: 'screening', withStaff: false }, data });
    void pingStaff('lead', lead.id);
    return count ? prisma.mediaLead.findUnique({ where: { id: lead.id } }) : null;
}

type Sender = { waId?: string | null; waUserId?: string | null };
const senderIs = (from: Sender) => [from.waUserId ? { waUserId: from.waUserId } : null, from.waId ? { waId: from.waId } : null].filter(Boolean) as object[];
const sameSender = (lead: Sender, from: Sender) => Boolean((from.waUserId && lead.waUserId === from.waUserId) || (from.waId && lead.waId === from.waId));

/** The person's lead, if its chat is the current one: more recent than `otherChatAt`, their Explorer chat's last message. */
export async function leadOfSender(from: Sender, otherChatAt: Date | null): Promise<MediaLead | null> {
    const who = senderIs(from);
    if (!who.length) return null;
    // Of several leads, the one with the latest message that got through.
    const last = await prisma.mediaLeadMessage.findFirst({ where: { lead: { OR: who }, ...REACHED }, orderBy: { createdAt: 'desc' }, include: { lead: true } });
    const lead = last?.lead ?? await prisma.mediaLead.findFirst({ where: { OR: who }, orderBy: { lastMessageAt: 'desc' } });
    if (!lead) return null;
    const at = last?.createdAt.getTime() ?? lead.lastMessageAt?.getTime() ?? 0;
    if (otherChatAt && otherChatAt.getTime() > at) return null;
    if (!CLOSED.includes(lead.status) || lead.status === 'not_yet' || Date.now() - at <= CLOSED_CHAT_MS) return lead;
    // Closed long ago, unless a decision is still waiting to reach them.
    return await prisma.mediaLeadMessage.count({ where: { leadId: lead.id, delivery: 'held' } }) ? lead : null;
}

/** When this lead's chat last had a message that got through. */
const lastExchange = async (lead: MediaLead) => (await prisma.mediaLeadMessage.findFirst({ where: { leadId: lead.id, ...REACHED }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }))?.createdAt ?? lead.createdAt;
/** The team wrote to them in their enquiry's chat since then: what they say next is for that. */
export const enquirySince = async (lead: MediaLead, from: Sender = lead) =>
    Boolean(await prisma.buildyChatMessage.findFirst({ where: { chat: { OR: senderIs(from), mediaLeadId: null }, author: 'team', ...REACHED, createdAt: { gt: await lastExchange(lead) } }, select: { id: true } }));
/** Their Explorer chat is the more recent one: that interview is the one to finish. */
const explorerSince = async (lead: MediaLead) =>
    Boolean(await prisma.explorerMessage.findFirst({ where: { application: { OR: senderIs(lead) }, ...REACHED, createdAt: { gt: await lastExchange(lead) } }, select: { id: true } }));

export const leadCode = (text: string) => CODE.exec(text)?.[0]?.toUpperCase() ?? '';

/** The lead a code belongs to, when this sender may use it: the first to send it (the team may have decided on the form before that), or the same one again. */
export async function leadByCode(code: string, from: Sender): Promise<MediaLead | null> {
    const lead = await prisma.mediaLead.findUnique({ where: { code } });
    if (!lead || sameSender(lead, from)) return lead;
    // Theirs from here on: of two people at the same moment, only one gets it.
    const { count } = await prisma.mediaLead.updateMany({ where: { code, waId: null, waUserId: null }, data: { waId: from.waId ?? null, waUserId: from.waUserId ?? null } });
    return count ? prisma.mediaLead.findUnique({ where: { code } }) : null;
}

/** The team wrote first, from the phone, to someone whose form is waiting: that's their lead's chat. */
export async function awaitingLeadByNumber(waId: string | null): Promise<MediaLead | null> {
    return waId ? prisma.mediaLead.findFirst({ where: { status: 'awaiting', archivedAt: null, phone: '+' + digits(waId) }, orderBy: { createdAt: 'desc' } }) : null;
}

/** A webhook sent again. */
export const leadHasMessage = async (waMessageId: string) => Boolean(await prisma.mediaLeadMessage.findUnique({ where: { waMessageId }, select: { id: true } }));

async function transcript(leadId: string): Promise<Turn[]> {
    const rows = await prisma.mediaLeadMessage.findMany({ where: { leadId }, orderBy: { createdAt: 'asc' } });
    return rows.filter(m => m.author !== 'auto' && m.delivery !== 'held' && !undelivered(m))
        .map(m => ({ from: m.direction === 'in' ? 'them' as const : m.author === 'team' ? 'team' as const : 'buildy' as const, text: m.body }));
}

/** Claude reads the answer when it runs interviews; otherwise, or when it can't be reached, the rules do. */
async function readTurn(lead: MediaLead, state: MediaInterview, text: string): Promise<AnswerRead> {
    const plainly = readAnswer(state, text);
    if (plainly.switched) return plainly;
    const explorer = await prisma.explorerSettings.findUnique({ where: { id: 'explorer' }, select: { interviewAI: true, buildyNotes: true } });
    if (explorer?.interviewAI && claudeReady()) {
        const seen = readProfile(lead.profile);
        const read = await claudeMediaTurn(contactKey(lead), await transcript(lead.id), {
            ...toldClaude(lead), asking: state.asking, notes: explorer.buildyNotes,
            about: seen?.researched ? [seen.about, seen.place, seen.audience].filter(Boolean).join(' ') : '',
        });
        if (read) return { answers: Object.fromEntries(read.answers.map(a => [a.question, a.answer])), reply: mediaReplyText(read), wantsTeam: read.wants_team, lang: read.language };
    }
    return plainly;
}

/** Buildy's last question never got to them, not even in a reminder: they haven't seen it. */
async function questionLost(leadId: string, state: MediaInterview) {
    const buildys = await prisma.mediaLeadMessage.findMany({ where: { leadId, author: 'buildy' }, orderBy: { createdAt: 'desc' }, take: 10, select: { body: true, delivery: true } });
    const asks = buildys.filter(m => m.body.includes(state.lastPrompt.trim()));
    return asks.length > 0 && asks.every(m => m.delivery === 'failed');
}

/** The questions are being put to them now. */
function asked(state: MediaInterview) { delete state.unasked; delete state.back; return state; }
/** The call link with their name filled in, when we know it, and their code. */
const linkFor = (base: string, lead: MediaLead) => bookingLink(base, { code: lead.code, name: named(lead.name) ? lead.name : '' });
/** Who they are, for Claude: a number standing in for a name isn't sent. */
const toldClaude = (lead: MediaLead) => ({ name: named(lead.name) ? lead.name : 'not given', business: named(lead.business) ? lead.business : 'not given' });
/** Their business by name; '' when we only know their own. */
const theirBusiness = (lead: MediaLead) => (lead.business === lead.name ? '' : lead.business);
/** "Hi Ana, it's Buildy again!", or who Buildy is when it has never written to them. */
async function helloAgain(lead: MediaLead, lang: Lang) {
    const met = await prisma.mediaLeadMessage.findFirst({ where: { leadId: lead.id, author: 'buildy' }, select: { id: true } });
    return met ? againLine(lang, firstName(lead.name)) : hiLine(lang, lead.name) + ' ';
}

/** A message in a lead's chat. The caller runs it in the person's turn and has checked it's new. */
export async function handleLeadInbound(lead: MediaLead, inbound: Inbound) {
    const settings = await mediaSettings();
    const arrived = await prisma.mediaLeadMessage.create({ data: { leadId: lead.id, direction: 'in', author: 'applicant', body: inbound.text || '[' + (inbound.type || 'message') + ']', waMessageId: inbound.id } });
    lead = await prisma.mediaLead.update({ where: { id: lead.id }, data: {
        // WhatsApp may deliver an older message late: the 24 hours run from the latest.
        lastInboundAt: latest(lead.lastInboundAt, inbound.at), lastMessageAt: new Date(), waUserId: lead.waUserId ?? inbound.waUserId, waId: lead.waId ?? inbound.waId, archivedAt: null, repliedAt: null, repliedById: null,
    } });
    void pingStaff('lead', lead.id);
    const to = recipient(lead, inbound);
    // They stopped answering, and now they're back: Buildy picks it up.
    if (lead.status === 'review' && lead.reviewReason === 'stopped') {
        // Unless the team decides at that very moment.
        await prisma.mediaLead.updateMany({ where: { id: lead.id, status: 'review', reviewReason: 'stopped' }, data: { status: 'screening', reviewReason: '' } });
        lead = await prisma.mediaLead.findUniqueOrThrow({ where: { id: lead.id } });
    }
    const buildysTurn = lead.status === 'awaiting' || (lead.status === 'screening' && !lead.withStaff);
    if (buildysTurn) startTyping(to, inbound.id);

    // Decisions made outside the 24-hour window go out now that it's open: once, and not one changed since.
    for (const held of windowOpen(lead.lastInboundAt) ? await prisma.mediaLeadMessage.findMany({ where: { leadId: lead.id, delivery: 'held' }, orderBy: { createdAt: 'asc' } }) : []) {
        const now = await prisma.mediaLead.findUniqueOrThrow({ where: { id: lead.id } });
        // Decided again since, or back to review.
        if (!decidedLast(now) || decidedLast(now) > held.createdAt.getTime()) { await prisma.mediaLeadMessage.deleteMany({ where: { id: held.id, delivery: 'held' } }); continue; }
        const decision = { status: now.status, decidedAt: now.decidedAt, closedAt: now.closedAt };
        if (!(await prisma.mediaLeadMessage.updateMany({ where: { id: held.id, delivery: 'held', lead: decision }, data: { delivery: '' } })).count) continue;
        const result = await sendText(to, held.body);
        if (result.id) await prisma.mediaLeadMessage.deleteMany({ where: { waMessageId: result.id, NOT: { id: held.id } } });
        await prisma.mediaLeadMessage.update({ where: { id: held.id }, data: { delivery: result.delivery, waMessageId: result.id ?? null, error: result.error || '' } });
        await stored(result.id);
    }

    if (lead.status === 'awaiting') {
        let wording = readWording(lead.wording);
        let state = newMediaInterview(settings.startMonth, wording);
        const wait = looking(lead);
        // Not if the team decided at that very moment. Until the first question goes, a chat they take over can still start with it.
        const { count } = await prisma.mediaLead.updateMany({ where: { id: lead.id, status: 'awaiting' }, data: { status: 'screening', interview: JSON.stringify(wait ? { ...state, unasked: true } : state) } });
        lead = await prisma.mediaLead.findUniqueOrThrow({ where: { id: lead.id } });
        if (!count) { await notifyMessage(lead); return; }
        if (wait) {
            // Buildy is still looking at their pages: hello now, and the questions once it has (or after a short wait, as written).
            await say(lead, mediaHello(lead.name, lead.business), 'buildy', to);
            startTyping(to, inbound.id);
            wording = await wordingSoon(lead.id);
            state = newMediaInterview(settings.startMonth, wording);
            const still = await ifStillBuildys(lead, { interview: JSON.stringify(state) });
            if (!still) return;
            lead = still;
            await say(lead, mediaFirstQuestion(state, wording?.hook?.en), 'buildy', to);
        } else {
            await say(lead, mediaGreeting(lead.name, lead.business, state, wording?.hook?.en), 'buildy', to);
        }
        await alertWatchers(lead.name, 'media', PAGE + '/' + lead.id);
        return;
    }

    let text = inbound.text;
    if (inbound.type === 'audio') {
        text = await voiceTranscript(inbound.id);
        await prisma.mediaLeadMessage.update({ where: { id: arrived.id }, data: { body: text ? '🎤 ' + text : '🎤 [voice note, no transcript]' } });
    }
    if (!buildysTurn) { await notifyMessage(lead); return; }
    const state = readMediaInterview(lead.interview, settings.startMonth);
    if (!text) {
        const audio = inbound.type === 'audio';
        await say(lead, state.lang === 'es'
            ? (audio ? 'Disculpe, no pude entender ese mensaje de voz. ¿Podría escribir su respuesta o grabarlo de nuevo?' : 'Solo puedo leer mensajes de texto y de voz. ¿Podría escribir su respuesta?')
            : (audio ? 'Sorry, I couldn’t make out that voice note. Could you type your answer, or record it again?' : 'I can only read text messages and voice notes. Could you type your answer?'), 'buildy', to);
        return;
    }
    // They came straight to WhatsApp and the team asked Buildy to screen them: hello and the first question, now that they've written.
    if (state.unasked) {
        const still = await ifStillBuildys(lead, { interview: JSON.stringify(asked(state)) });
        if (!still) return;
        lead = still;
        await say(lead, mediaOpening(await helloAgain(lead, state.lang), theirBusiness(lead), state), 'buildy', to);
        return;
    }
    // The code sent again isn't an answer, and neither is what they write when the question never reached them (unless they want a person).
    if (leadCode(text) || (!readAnswer(state, text).wantsTeam && await questionLost(lead.id, state))) { await say(lead, mediaResume(lead.name, state), 'buildy', to); return; }

    // The team handed the chat back and Buildy has said nothing since: it says it's back, once.
    const back = Boolean(state.back);
    delete state.back;
    const turn = mediaTurn(state, text, await readTurn(lead, state, text), settings.startMonth, lead.name, readWording(lead.wording));
    const over = turn.outcome !== 'continue';
    const still = await ifStillBuildys(lead, { interview: JSON.stringify(state), language: state.lang === 'es' ? 'es' : '', ...(over ? { status: 'review', reviewReason: turn.outcome } : {}) });
    if (!still) return;
    lead = still;
    await say(lead, (back ? againLine(state.lang, firstName(lead.name)) : '') + turn.message, 'buildy', to);
    if (!over) return;
    // Someone asking for a person isn't kept waiting for a score: the team hears first.
    if (turn.outcome === 'asked') {
        await alertTeam(lead, 'New media lead', called(lead) + ' asked to talk to the media team on WhatsApp.' + scoreLine(lead.score, true));
        await summarize(lead);
        return;
    }
    const profile = await summarize(lead);
    await alertTeam(lead, 'New media lead', called(lead) + ' finished the WhatsApp screening.' + scoreLine(profile?.score) + ' Tap to review.');
}

/**
 * For the team, when the screening ends: Buildy's assessment with its score,
 * or, with scoring off, its short summary alone (when Claude runs the
 * interviews). Without Claude there's neither, and the page shows the answers.
 */
async function summarize(lead: MediaLead): Promise<LeadProfile | null> {
    if (await scoringOn()) return assessLead(lead.id);
    await summaryOnly(lead);
    return null;
}

async function summaryOnly(lead: MediaLead) {
    if (!claudeReady() || !(await prisma.explorerSettings.findUnique({ where: { id: 'explorer' }, select: { interviewAI: true } }))?.interviewAI) return;
    const summary = await claudeMediaSummary(contactKey(lead), await transcript(lead.id), toldClaude(lead).name, toldClaude(lead).business);
    if (!summary) return;
    await prisma.mediaLead.update({ where: { id: lead.id }, data: { summary } });
    void pingStaff('lead', lead.id);
}

/** A message for the team to answer: at most one notification an hour per lead. */
async function notifyMessage(lead: MediaLead) {
    if (lead.notifiedAt && Date.now() - lead.notifiedAt.getTime() < 60 * 60 * 1000) return;
    await prisma.mediaLead.update({ where: { id: lead.id }, data: { notifiedAt: new Date() } });
    await alertTeam(lead, 'New WhatsApp message', called(lead) + ', a media lead, wrote to the BIES WhatsApp number.');
}

/** A message sent from the WhatsApp Business app on the phone. A person writing takes the chat over from Buildy. */
export async function handleLeadEcho(lead: MediaLead, echo: Echo, automatic: boolean) {
    await prisma.mediaLeadMessage.create({ data: { leadId: lead.id, direction: 'out', author: automatic ? 'auto' : 'team', body: echo.text, waMessageId: echo.id, delivery: 'sent' } });
    const steppedBack = !automatic && ['awaiting', 'screening'].includes(lead.status) && !lead.withStaff;
    // Buildy hadn't started: the team can still hand it the questions.
    const interview = steppedBack && !lead.interview ? JSON.stringify({ ...newMediaInterview((await mediaSettings()).startMonth, readWording(lead.wording)), unasked: true } satisfies MediaInterview) : '';
    await prisma.mediaLead.update({ where: { id: lead.id }, data: {
        lastMessageAt: new Date(), waId: lead.waId ?? echo.waId, waUserId: lead.waUserId ?? echo.waUserId, ...(automatic ? {} : { teamSpokeAt: new Date() }),
        ...(steppedBack ? { status: 'review', reviewReason: 'phone', ...(interview ? { interview } : {}) } : {}),
    } });
    void pingStaff('lead', lead.id);
}

// ─── Every five minutes: follow-ups, days to check in, and leads that went quiet ─

export async function mediaLeadsTick(now = new Date()) {
    const done = { followedUp: 0, stopped: 0, noShows: 0, checkIns: 0 };
    const buildys = { status: 'screening', withStaff: false, archivedAt: null };
    const explorer = await prisma.explorerSettings.findUnique({ where: { id: 'explorer' }, select: { followUps: true } });
    const { startMonth } = await mediaSettings();
    if ((explorer?.followUps ?? true) && whatsappReady()) {
        // None once someone on the team has written to them: the conversation is theirs (a reminder the team sent doesn't count).
        const theirs = { ...buildys, teamSpokeAt: null };
        const rows = await prisma.mediaLead.findMany({ where: { ...theirs, lastInboundAt: { gt: new Date(now.getTime() - WINDOW_MS) } }, take: 200 });
        // In turn with their own messages: an answer arriving right now goes first.
        for (const row of rows) await inTurn(contactKey(row), async () => {
            const lead = await prisma.mediaLead.findFirst({ where: { id: row.id, ...theirs }, include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } } });
            const last = lead?.messages[0];
            if (!lead || last?.direction !== 'out') return;
            // What they were asked never reached them: the team has it, in Needs reply.
            if ((await lostIn('lead', [lead.id])).size) return;
            // They're in another chat with BIES on this number: a question here would mix the two up.
            if ((await leadOfSender(lead, null))?.id !== lead.id || await explorerSince(lead) || await enquirySince(lead)) return;
            const which = followUpDue({ now, lastInboundAt: lead.lastInboundAt, lastOutAt: last.createdAt, remindedAt: lead.remindedAt, windowMs: WINDOW_MS });
            if (!which) return;
            const { count } = await prisma.mediaLead.updateMany({ where: { id: lead.id, ...theirs, remindedAt: lead.remindedAt, lastInboundAt: lead.lastInboundAt }, data: { remindedAt: now } });
            if (!count) return;
            await say(lead, mediaFollowUp(lead.name, readMediaInterview(lead.interview, startMonth), which));
            done.followedUp += 1;
        });
    }
    done.checkIns = await sendDueCheckIns(now);
    // The alerts wait for the morning.
    if (quietHours(now)) return done;
    // Not one the team handed back: Buildy is waiting for them to write, as the team knows.
    for (const lead of await prisma.mediaLead.findMany({ where: { ...buildys, NOT: { interview: { contains: '"back":true' } }, lastInboundAt: { lte: new Date(now.getTime() - WINDOW_MS) } }, take: 50 })) {
        const { count } = await prisma.mediaLead.updateMany({ where: { id: lead.id, ...buildys, lastInboundAt: lead.lastInboundAt }, data: { status: 'review', reviewReason: 'stopped' } });
        if (!count) continue;
        void pingStaff('lead', lead.id);
        await alertTeam(lead, 'Media lead went quiet', called(lead) + ' stopped answering Buildy’s questions. Tap to see what they said.');
        onItsOwn(assessLead(lead.id));
        done.stopped += 1;
    }
    for (const lead of await prisma.mediaLead.findMany({ where: { status: 'awaiting', noShowAlertAt: null, archivedAt: null, createdAt: { lte: new Date(now.getTime() - NO_SHOW_MS) } }, take: 50 })) {
        const { count } = await prisma.mediaLead.updateMany({ where: { id: lead.id, status: 'awaiting', noShowAlertAt: null }, data: { noShowAlertAt: now } });
        if (!count) continue;
        await alertTeam(lead, 'New media lead', called(lead) + ' filled in the form but hasn’t messaged Buildy.' + scoreLine(lead.score, true) + ' You can write to them on WhatsApp.');
        done.noShows += 1;
    }
    return done;
}

/** "Not yet" leads whose day to check in is today (or passed while the server was down): the team is told once, from 8:00 in El Salvador. */
async function sendDueCheckIns(now: Date): Promise<number> {
    if (new Date(now.getTime() - SV_OFFSET).getUTCHours() < REMIND_FROM_HOUR) return 0;
    const today = svDay(now);
    let sent = 0;
    for (const lead of await prisma.mediaLead.findMany({ where: { followUpOn: { not: '', lte: today }, followUpSentAt: null }, orderBy: { followUpOn: 'asc' }, take: 50 })) {
        const { count } = await prisma.mediaLead.updateMany({ where: { id: lead.id, followUpOn: lead.followUpOn, followUpSentAt: null }, data: { followUpSentAt: now } });
        if (!count) continue;
        const chosen = await adminsAmong(readIds(lead.followUpTo));
        const to = chosen.length ? chosen : (await alertRecipients()).map(a => a.id);
        const body = 'Check in with ' + called(lead) + ' ' + (lead.followUpOn === today ? 'today' : '(it was due ' + dayText(lead.followUpOn) + ')') + '.' + (lead.followUpNote ? '\n“' + lead.followUpNote + '”' : '');
        const reached = await Promise.all(to.map(userId => createNotification({ userId, type: 'SYSTEM', title: 'Media lead to check in with', body, data: { link: PAGE + '/' + lead.id } }).then(() => true, () => false)));
        // It reached nobody: not sent, so the next check tries again.
        if (!reached.includes(true)) { await prisma.mediaLead.updateMany({ where: { id: lead.id, followUpSentAt: now }, data: { followUpSentAt: null } }); continue; }
        await prisma.auditLog.create({ data: { action: 'MEDIA_LEAD_CHECK_IN_DUE', resource: 'media-lead:' + lead.code, metadata: JSON.stringify({ on: lead.followUpOn, to: to.length }) } });
        void pingStaff('lead', lead.id);
        sent++;
    }
    return sent;
}

let ticking = false;
export function startMediaLeads() {
    setInterval(() => {
        if (ticking) return;
        ticking = true;
        mediaLeadsTick().catch(err => console.error('[Media Leads] Check failed:', (err as Error)?.message?.slice(0, 200))).finally(() => { ticking = false; });
    }, 5 * 60_000).unref();
}

// ─── Admin ───────────────────────────────────────────────────────────────────

export const LEAD_FILTERS = ['review', 'open', 'scheduled', 'not_yet', 'all', 'archived'] as const;
export type LeadFilter = typeof LEAD_FILTERS[number];
const OPEN = ['awaiting', 'screening'];

const checkInOf = (lead: MediaLead) => (lead.followUpOn ? { on: lead.followUpOn, due: lead.followUpOn <= svDay() } : null);

/** `me`: whose bells to show. */
export async function listLeads(filter: LeadFilter, query: string, me: string) {
    const bells = (await bellsFor(me)).leads;
    const where = filter === 'archived' ? { archivedAt: { not: null } }
        : { archivedAt: null, ...(filter === 'open' ? { status: { in: OPEN } } : filter === 'all' ? {} : { status: filter }) };
    const [rows, counts, archived] = await Promise.all([
        prisma.mediaLead.findMany({ where, orderBy: { createdAt: 'desc' }, take: 1000, include: { messages: { where: NOT_AUTO, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, direction: true, author: true } } } }),
        prisma.mediaLead.groupBy({ by: ['status'], where: { archivedAt: null }, _count: { _all: true } }),
        prisma.mediaLead.count({ where: { archivedAt: { not: null } } }),
    ]);
    const count = (...statuses: string[]) => counts.filter(c => !statuses.length || statuses.includes(c.status)).reduce((n, c) => n + c._count._all, 0);
    const q = normal(query || '');
    // Which filters hold something waiting for me: a dot beside their count.
    const ringing = bells.size ? await prisma.mediaLead.findMany({ where: { id: { in: [...bells.keys()] }, archivedAt: null }, select: { status: true } }) : [];
    const rings = (...statuses: string[]) => ringing.some(r => statuses.includes(r.status));
    // "Not yet": the days to check in first, soonest on top.
    if (filter === 'not_yet') rows.sort((a, b) => (a.followUpOn || '9').localeCompare(b.followUpOn || '9'));
    const shown = rows.filter(l => !q || normal([l.name, l.business, ...linksOf(l), l.code, l.phone].join(' ')).includes(q)).slice(0, 300);
    const [gone, talked, links] = await Promise.all([lostIn('lead', shown.map(l => l.id)), leadTranscripts(shown.filter(canRemindCall)), linksPending('lead', shown)]);
    const waits = (l: typeof rows[number]) => leadWaits(l, l.messages[0], gone.get(l.id)), marked = (l: MediaLead) => settled(l.repliedAt, gone.get(l.id));
    return {
        counts: { review: count('review'), open: count(...OPEN), scheduled: count('scheduled'), notYet: count('not_yet'), all: count(), archived },
        bells: { review: rings('review'), open: rings(...OPEN), scheduled: rings('scheduled'), not_yet: rings('not_yet'), all: ringing.length > 0 },
        leads: shown.map(l => ({
            id: l.id, code: l.code, name: l.name, business: l.business, score: l.score, fit: l.score == null ? null : fitOfScore(l.score), status: l.status, reviewReason: l.reviewReason, withStaff: l.withStaff, language: l.language,
            createdAt: l.createdAt, callStartAt: l.callStartAt, callEndAt: l.callEndAt, callCanceledAt: l.callCanceledAt, closedAt: l.closedAt, archived: Boolean(l.archivedAt),
            closeCode: l.status === 'not_yet' ? l.closeCode : '', checkIn: checkInOf(l),
            // What the row's menu offers, and who on the team is waiting for me here.
            needsReply: waits(l) && !marked(l), replied: waits(l) && marked(l), lastId: l.messages[0]?.id ?? '', canRemindCall: canRemindCall(l) && !talked.has(l.id), linkPending: links.get(l.id) ?? '', bell: bells.get(l.id) ?? null,
            unread: Boolean(l.lastInboundAt && !(l.status === 'screening' && !l.withStaff) && (!l.seenAt || l.lastInboundAt > l.seenAt)),
        })),
    };
}

export async function getLead(id: string, me: string) {
    const lead = await prisma.mediaLead.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!lead) return null;
    // Read up to here: not a message that comes in while the page is being made.
    const lastRead = lead.messages.at(-1);
    await prisma.mediaLead.updateMany({ where: { id, lastInboundAt: lead.lastInboundAt, ...(lastRead ? { messages: { none: newerThan(lastRead) } } : {}) }, data: { seenAt: new Date() } });
    const settings = await mediaSettings();
    const state = readMediaInterview(lead.interview, settings.startMonth);
    const { interview: _state, waUserId: _user, requestId: _request, callInvitee: _invitee, notifiedAt: _n, noShowAlertAt: _s, messages, withStaffById, decidedById, closedById,
        repliedAt, repliedById, callReminders, callRemindedAt, teamSpokeAt: _t, callSince: _c, closeCode, closeNote, crmPersonId: _crm, followUpOn: _on, followUpNote, followUpTo, followUpById, followUpSentAt: _sent,
        links: _links, research: _research, profile: _profile, wording: _wording, ...rest } = lead;
    const research = readResearch(lead.research), profile = readProfile(lead.profile);
    const budget = profile?.parts.find(p => p.key === 'budget')?.score;
    // Nobody picked: whoever gets the media lead alerts is reminded.
    const picked = readIds(followUpTo), checkInTo = lead.followUpOn && !picked.length ? (await alertRecipients()).map(a => a.id) : picked;
    const names = await senderNames([withStaffById, decidedById, closedById, repliedById, followUpById, ...checkInTo, ...messages.map(m => m.sentById)]);
    const name = (by: string | null) => (by ? names.get(by) || '' : '');
    const link = settings.callLink ? linkFor(settings.callLink, lead) : '';
    const gone = lost(messages), waits = leadWaits(lead, messages.filter(m => m.author !== 'auto').at(-1), gone), marked = settled(repliedAt, gone), checkIn = checkInOf(lead);
    const number = digits(lead.waId || lead.phone);
    return {
        ...rest,
        links: linksOf(lead),
        // Buildy's assessment; how the price is likely to land follows from its budget part.
        profile: profile && { ...profile, negotiate: budget == null ? '' : budget >= 4 ? 'unlikely' : budget >= 2 ? 'possible' : 'likely' },
        research: { state: researchState(research), at: research?.at ?? null, notes: research?.notes ?? '', sources: research?.sources ?? [], searches: research?.searches ?? 0 },
        scoring: { on: settings.research, claude: settings.claude },
        messages: messages.map(({ sentById, ...m }) => ({ ...m, sentBy: name(sentById) })),
        withStaffBy: name(withStaffById), decidedBy: name(decidedById), closedBy: name(closedById),
        answers: QUESTIONS.filter(key => state.answers[key]).map(key => ({ key, question: questionText(key, 'en', settings.startMonth), text: state.answers[key]! })),
        questions: QUESTIONS.length,
        // Writing from another number than the form's.
        otherNumber: lead.waId && digits(lead.waId) !== digits(lead.phone) ? '+' + digits(lead.waId) : '',
        // Opens a chat with them in the team member's own WhatsApp.
        whatsappLink: 'https://wa.me/' + number,
        windowOpen: windowOpen(lead.lastInboundAt),
        canHandBack: canHandBackLead(lead),
        needsReply: waits && !marked,
        // Marked as replied: by whom, while their last message still has no answer in the chat.
        replied: waits && marked ? { by: name(repliedById), at: repliedAt } : null,
        // The call link went and no call is booked: a reminder, in either language, and the ones sent so far.
        canRemindCall: canRemindCall(lead) && Boolean(link) && !(await leadTranscripts([lead])).size,
        // The call link is still waiting for them to write, or WhatsApp couldn't deliver it.
        linkPending: linkPending(lead, messages.filter(m => m.direction === 'out')),
        callReminder: { count: callReminders, at: callRemindedAt, language: langOf(lead), link, template: Boolean(settings.callReminderTemplate),
            en: mediaCallReminderText(lead.name, link, 'en'), es: mediaCallReminderText(lead.name, link, 'es') },
        // Why "Not yet" or declined (the team's words, never sent), when and by whom.
        closed: lead.status === 'not_yet' || lead.status === 'declined' ? { code: closeCode, note: closeNote, at: lead.closedAt ?? lead.decidedAt, by: name(closedById ?? decidedById) } : null,
        // The card doesn't say the reason twice: on its own, a check-in's note is the reason, or the note beside it.
        checkIn: checkIn && { ...checkIn, note: followUpNote, repeats: [lead.closeNote.trim(), NOT_YET_WORDS[lead.closeCode as NotYetCode]].includes(followUpNote), by: name(followUpById), to: checkInTo.map(userId => ({ id: userId, name: name(userId) })) },
        // Their CRM record: a potential client, a client or a past one. null when it was deleted there.
        crm: await personForLead(id),
        // Team actions: who asked whom to look at this, their answers, and what's waiting for me.
        actions: await teamActions('lead', id, me),
        calendly: settings.calendly.configured,
        // Theirs: it carries their code, which is how the booking is found.
        callLink: link,
        // Buildy's words, to send as they are or rewrite.
        callMessage: link ? mediaCallText(lead.name, settings.callWith, link, langOf(lead)) : '',
        declineMessage: mediaDeclineText(lead.name, langOf(lead)),
        notYetMessages: Object.fromEntries(NOT_YET_CODES.map(code => [code, mediaNotYetText(lead.name, code, langOf(lead))])) as Record<NotYetCode, string>,
    };
}

const audit = (adminId: string, action: string, lead: { code: string }, metadata?: object) =>
    prisma.auditLog.create({ data: { userId: adminId, action: 'MEDIA_LEAD_' + action, resource: 'media-lead:' + lead.code, ...(metadata ? { metadata: JSON.stringify(metadata) } : {}) } });

const UNDECIDED = ['awaiting', 'screening', 'review'];
/** Buildy is in the middle of the screening: the team takes the chat over before it decides. */
const withBuildy = (lead: MediaLead) => lead.status === 'screening' && !lead.withStaff;

/**
 * The status the admin was looking at when they decided (`from`), so a decision
 * someone else just made isn't undone by a page that hasn't caught up. The team
 * can change its mind about a lead it closed: any other decision, from the ⋯
 * menu's Change status.
 */
export const SEEN_STATUSES = ['awaiting', 'screening', 'review', 'scheduled', 'won', 'lost', 'not_yet', 'declined'] as const;
export type Seen = typeof SEEN_STATUSES[number];
const changedSince = (lead: MediaLead, from: Seen | undefined) => Boolean(from) && lead.status !== from;
const reopens = (lead: MediaLead, from: Seen | undefined) => Boolean(from) && CLOSED.includes(lead.status);
/** When it was last decided. */
const decidedLast = (lead: MediaLead) => Math.max(lead.decidedAt?.getTime() ?? 0, lead.closedAt?.getTime() ?? 0);
const sameDecision = (a: MediaLead, b: MediaLead) => a.status === b.status && decidedLast(a) === decidedLast(b);
/** Waiting for a first decision, in the team's hands. */
const undecided = (lead: MediaLead) => UNDECIDED.includes(lead.status) && !withBuildy(lead);
const noCheckIn = { followUpOn: '', followUpNote: '', followUpTo: '', followUpById: null, followUpSentAt: null };

/** The call link goes to someone again: a call that's over (or canceled) makes room for the next one. A call still ahead stays. */
function anotherCall(lead: MediaLead) {
    const ahead = lead.callStartAt && !lead.callCanceledAt && (lead.callEndAt ?? lead.callStartAt) > new Date();
    return { callReminders: 0, callRemindedAt: null, ...(ahead ? {} : { callInvitee: '', callStartAt: null, callEndAt: null, callBookedAt: null, callHost: '', callCanceledAt: null, callSince: new Date() }) };
}

/** A decision, once: however many admins press at the same moment, one goes through. A message of the last one still waiting for them never goes. The lead as decided, or null. */
async function settle(lead: MediaLead, data: Partial<MediaLead>): Promise<MediaLead | null> {
    const decided = { ...noCheckIn, withStaff: false, withStaffById: null, ...data };
    const { count } = await prisma.mediaLead.updateMany({ where: {
        id: lead.id, status: lead.status, withStaff: lead.withStaff, decidedAt: lead.decidedAt, closedAt: lead.closedAt,
        // Making room for another call: not over one booked at that very moment.
        ...('callStartAt' in data ? { callInvitee: lead.callInvitee, callStartAt: lead.callStartAt, callCanceledAt: lead.callCanceledAt } : {}),
    }, data: decided });
    if (!count) return null;
    // In turn, before this decision's own message and before anything they write next; the page needn't wait for it (Buildy may be thinking).
    inTurn(contactKey(lead), () => prisma.mediaLeadMessage.deleteMany({ where: { leadId: lead.id, delivery: 'held' } }))
        .then(({ count: dropped }) => { if (dropped) void pingStaff('lead', lead.id); }).catch(err => console.error('[Media Leads] Waiting message not dropped:', (err as Error)?.message?.slice(0, 200)));
    return { ...lead, ...decided };
}

/** The decision's message: now, or with their next message when WhatsApp's 24 hours are over. */
function deliver(lead: MediaLead, body: string, adminId: string) {
    return inTurn(contactKey(lead), async () => {
        // It may have waited its turn: how things are now, and not if the decision was changed meanwhile.
        const now = await prisma.mediaLead.findUnique({ where: { id: lead.id } });
        if (!now || !sameDecision(now, lead)) return nothingSent;
        if (windowOpen(now.lastInboundAt)) { const r = await say(now, body, 'team', recipient(now), adminId, true); return { delivery: r.delivery, error: r.error || '' }; }
        await prisma.mediaLeadMessage.create({ data: { leadId: lead.id, direction: 'out', author: 'team', sentById: adminId, body, delivery: 'held', decision: true } });
        return { delivery: 'held', error: '' };
    });
}
const nothingSent = { delivery: 'none', error: '' };

type LeadDecided = { status: 200; delivery: { delivery: string; error: string } } | { status: 400 | 422; error: string } | { status: 404 | 409 };
export interface LeadDecision { approve: boolean; text?: string; quiet?: boolean; note?: string; from?: Seen }
/** Send the call link, or decline: with Buildy's message, the team's own, or none (`quiet`: they told them already). */
export async function decideLead(id: string, adminId: string, decision: LeadDecision, again = false): Promise<LeadDecided> {
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead) return { status: 404 as const };
    const reopened = reopens(lead, decision.from);
    if (changedSince(lead, decision.from) || (reopened ? !decision.approve && lead.status === 'declined' : !undecided(lead))) return { status: 409 as const };
    const quiet = Boolean(decision.quiet), settings = await mediaSettings();
    if (decision.approve && !quiet && !settings.callLink) return { status: 422 as const, error: 'no_call_link' };
    const link = settings.callLink ? linkFor(settings.callLink, lead) : '';
    const body = quiet ? '' : decision.text?.trim() || (decision.approve ? mediaCallText(lead.name, settings.callWith, link, langOf(lead)) : mediaDeclineText(lead.name, langOf(lead)));
    // Their own link, with their code: without it nobody would know whose call it is.
    const problem = quiet ? '' : messageProblem(body, decision.approve ? link : '');
    // Sent the link before: reopened, or back in review after that.
    const another = decision.approve && (reopened || Boolean(lead.callStartAt) || lead.callReminders > 0);
    if (problem) return { status: 400 as const, error: problem };
    const decided = await settle(lead, {
        status: decision.approve ? 'scheduled' : 'declined', decidedById: adminId, decidedAt: new Date(), decidedQuietly: quiet, closedAt: null, closedById: null,
        closeCode: '', closeNote: decision.approve ? '' : (decision.note ?? '').trim(), ...(another ? anotherCall(lead) : {}),
    });
    // A call booked at that very moment isn't lost: decided again, with it.
    if (!decided && another && !again) return decideLead(id, adminId, decision, true);
    if (!decided) return { status: 409 as const };
    const delivery = quiet ? nothingSent : await deliver(decided, body, adminId);
    await audit(adminId, decision.approve ? 'CALL_LINK' : 'DECLINE', lead, { delivery: delivery.delivery, ...(decision.text ? { edited: true } : {}), ...(reopened ? { from: lead.status } : {}) });
    void pingStaff('lead', id);
    return { status: 200 as const, delivery };
}

export interface LeadNotYet { code: NotYetCode; note: string; text?: string; quiet?: boolean; checkIn?: FollowUpInput; from?: Seen }
const NOT_YET_WORDS: Record<NotYetCode, string> = { budget: 'The price is too much for now', later: 'Wants to start later', not_ready: 'Not ready for it yet', other: 'Not yet' };
/**
 * "Not yet": not a client now, but could be later. At review, after the call,
 * or for a lead closed another way before. Buildy reminds the team to check in
 * on the day chosen: the people picked, or whoever gets the media lead alerts.
 */
export async function notYetLead(id: string, adminId: string, d: LeadNotYet) {
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead) return { status: 404 as const };
    const reopened = reopens(lead, d.from);
    if (changedSince(lead, d.from) || (reopened ? lead.status === 'not_yet' : !undecided(lead) && lead.status !== 'scheduled')) return { status: 409 as const };
    const note = d.note.trim(), quiet = Boolean(d.quiet);
    if (d.code === 'other' && note.length < 3) return { status: 400 as const, error: 'Say why in the note.' };
    const body = quiet ? '' : d.text?.trim() || mediaNotYetText(lead.name, d.code, langOf(lead));
    const problem = (quiet ? '' : messageProblem(body)) || (d.checkIn ? followUpProblem(d.checkIn.on) : '');
    if (problem) return { status: 400 as const, error: problem };
    const now = new Date(), afterCall = lead.status === 'scheduled' || Boolean(lead.closedAt);
    const decided = await settle(lead, {
        status: 'not_yet', closeCode: d.code, closeNote: note,
        ...(afterCall ? { closedAt: now, closedById: adminId } : { decidedAt: now, decidedById: adminId, decidedQuietly: quiet }),
        ...(d.checkIn ? { followUpOn: d.checkIn.on, followUpNote: d.checkIn.note.trim() || (note || NOT_YET_WORDS[d.code]).slice(0, 300), followUpTo: JSON.stringify(await adminsAmong(d.checkIn.to)), followUpById: adminId } : {}),
    });
    if (!decided) return { status: 409 as const };
    const delivery = quiet ? nothingSent : await deliver(decided, body, adminId);
    await audit(adminId, 'NOT_YET', lead, { delivery: delivery.delivery, code: d.code, ...(d.checkIn ? { checkIn: d.checkIn.on } : {}), ...(reopened ? { from: lead.status } : {}) });
    void pingStaff('lead', id);
    return { status: 200 as const, delivery };
}

/** The day to check in, changed; or null when it's done or no longer needed. */
export async function setCheckIn(id: string, adminId: string, input: FollowUpInput | null) {
    const problem = input ? followUpProblem(input.on) : '';
    if (problem) return { status: 400 as const, error: problem };
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead) return { status: 404 as const };
    // Only while it's "Not yet": someone may have won it, or sent the call link, meanwhile.
    const { count } = await prisma.mediaLead.updateMany({ where: { id, ...(input ? { status: 'not_yet' } : {}) }, data: input
        ? { followUpOn: input.on, followUpNote: input.note.trim(), followUpTo: JSON.stringify(await adminsAmong(input.to)), followUpById: adminId, followUpSentAt: null } : noCheckIn });
    if (!count) return { status: 409 as const, error: 'changed' };
    await audit(adminId, input ? 'CHECK_IN' : 'CHECK_IN_DONE', lead, { on: input?.on ?? lead.followUpOn });
    void pingStaff('lead', id);
    return { status: 200 as const };
}

/** After the call: won or lost. Either can be corrected, and a "Not yet" or a decline can still turn into one. `review` puts a closed lead back to review. */
export async function setLeadOutcome(id: string, adminId: string, status: 'won' | 'lost' | 'review', seen?: Seen) {
    const from = status === 'review' ? CLOSED : ['scheduled', ...CLOSED].filter(s => s !== status);
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead) return 404 as const;
    if (changedSince(lead, seen) || !from.includes(lead.status)) return 409 as const;
    if (!(await settle(lead, { status, closeCode: '', closeNote: '', ...(status === 'review'
        ? { reviewReason: lead.reviewReason || 'finished', closedAt: null, closedById: null, decidedAt: null, decidedById: null, decidedQuietly: false }
        : { closedAt: new Date(), closedById: adminId }) }))) return 409 as const;
    await audit(adminId, status === 'review' ? 'REOPEN' : status.toUpperCase(), lead, { from: lead.status });
    void pingStaff('lead', id);
    return 200 as const;
}

/**
 * A nudge to book the call, for someone sent the call link who hasn't. Within
 * WhatsApp's 24 hours it's a message the team can edit; after that, the set
 * text, as the template Meta approved (mediaCallReminderText).
 */
export async function remindLeadCall(id: string, adminId: string, lang: Lang, text?: string, seen?: number) {
    const found = await prisma.mediaLead.findUnique({ where: { id } });
    if (!found) return { status: 404 as const };
    const { callLink, callReminderTemplate } = await mediaSettings();
    if (!callLink) return { status: 422 as const, error: 'no_call_link' };
    // In turn, and as things are by then: a booking, a transcript or a colleague's reminder may have come in first.
    return inTurn(contactKey(found), async () => {
        const lead = await prisma.mediaLead.findUnique({ where: { id } });
        if (!lead) return { status: 404 as const };
        if (!canRemindCall(lead) || (await leadTranscripts([lead])).size) return { status: 409 as const };
        const open = windowOpen(lead.lastInboundAt), link = linkFor(callLink, lead);
        if (!open && !callReminderTemplate) return { status: 422 as const, error: 'no_template' };
        // The team saw a message they could change, and it's too late for one: say so rather than send other words.
        if (!open && text?.trim()) return { status: 409 as const, error: 'window_closed' };
        // Meta's template always says a name: without one, "Hi there!".
        const nobody = lang === 'es' ? 'qué tal' : 'there';
        const body = (open && text?.trim()) || mediaCallReminderText(lead.name, link, lang, open ? '' : nobody);
        const problem = messageProblem(body);
        if (problem) return { status: 400 as const, error: problem };
        // Counted before it goes, so two admins (or two taps) can't send the same one.
        const { count } = await prisma.mediaLead.updateMany({ where: { id, status: 'scheduled', callReminders: seen ?? found.callReminders, decidedAt: lead.decidedAt, callInvitee: lead.callInvitee, callCanceledAt: lead.callCanceledAt }, data: { callReminders: { increment: 1 }, callRemindedAt: new Date() } });
        if (!count) return { status: 409 as const, error: 'already_reminded' };
        const templateLanguage = lang === 'es' ? process.env.WHATSAPP_TEMPLATE_LANGUAGE_ES || 'es' : process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en';
        const result = open ? await say(lead, body, 'team', recipient(lead), adminId)
            : await sayTemplate(lead, adminId, callReminderTemplate, templateLanguage, [firstName(lead.name) || (named(lead.name) ? lead.name : nobody), link], body);
        // One that didn't go doesn't count as the last reminder.
        if (undelivered(result)) await prisma.mediaLead.update({ where: { id }, data: { callReminders: lead.callReminders, callRemindedAt: lead.callRemindedAt } });
        await audit(adminId, 'CALL_REMINDER', lead, { delivery: result.delivery, language: lang, template: !open });
        void pingStaff('lead', id);
        return { status: 200 as const, delivery: { delivery: result.delivery, error: result.error || '', template: !open } };
    });
}

/**
 * "Mark as replied": out of "Needs reply" for the whole team until they write
 * again, or until it's moved back. Nothing is sent. `seen`: the last message
 * the admin was looking at, so one that arrived since isn't marked with it.
 */
export async function markLeadReplied(id: string, adminId: string, replied: boolean, seen?: string) {
    const lead = await prisma.mediaLead.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!lead) return 404 as const;
    const last = lead.messages.at(-1), at = lead.messages.findIndex(m => m.id === seen);
    const read = at >= 0 && lead.messages.slice(at + 1).every(m => m.author === 'auto');
    if (replied && !(read && leadWaits(lead, lead.messages.filter(m => m.author !== 'auto').at(-1), lost(lead.messages)))) return 409 as const;
    // Not if they wrote again meanwhile: that message hasn't been read.
    const { count } = await prisma.mediaLead.updateMany({ where: { id, ...(replied ? { messages: { none: newerThan(last!) } } : {}) }, data: replied ? { repliedAt: new Date(), repliedById: adminId } : { repliedAt: null, repliedById: null } });
    if (!count) return 409 as const;
    await audit(adminId, replied ? 'REPLIED' : 'NEEDS_REPLY', lead);
    void pingStaff('lead', id);
    return 200 as const;
}

/** The team asks Buildy to look at their links again and score again (after a lookup failed, or the lead added to what they said). */
export async function rescoreLead(id: string, adminId: string) {
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead) return 404 as const;
    if (!(await scoringOn())) return 503 as const;
    if (researchState(readResearch(lead.research)) === 'running') return 409 as const;
    // Marked here, so the page shows it at once; researchLead writes its own start over it.
    await prisma.mediaLead.update({ where: { id }, data: { research: JSON.stringify({ state: 'running', at: new Date().toISOString() } satisfies Research) } });
    onItsOwn(researchLead(id));
    await audit(adminId, 'RESCORE', lead);
    void pingStaff('lead', id);
    return 202 as const;
}

export async function saveLeadNote(id: string, note: string) {
    const { count } = await prisma.mediaLead.updateMany({ where: { id }, data: { note } });
    if (count) void pingStaff('lead', id);
    return count ? 200 as const : 404 as const;
}

/** The team's own message from the app, inside WhatsApp's 24 hours. Writing during the screening takes the chat over. */
export async function replyToLead(id: string, adminId: string, text: string) {
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead) return { status: 404 as const };
    if (!windowOpen(lead.lastInboundAt)) return { status: 409 as const, error: 'window_closed' };
    const takeOver = () => prisma.mediaLead.updateMany({ where: { id, status: 'screening', withStaff: false }, data: { withStaff: true, withStaffById: adminId } });
    // At once: Buildy may be thinking about the same question.
    await takeOver();
    const result = await inTurn(contactKey(lead), async () => {
        const now = await prisma.mediaLead.findUnique({ where: { id } });
        // It waited its turn: the 24 hours may have run out meanwhile.
        if (!now || !windowOpen(now.lastInboundAt)) return null;
        await takeOver();
        await prisma.mediaLead.update({ where: { id }, data: { seenAt: new Date() } });
        const sent = await say(now, text, 'team', recipient(now), adminId);
        if (sent.delivery !== 'failed') await prisma.mediaLead.update({ where: { id }, data: { teamSpokeAt: new Date() } });
        return sent;
    });
    if (!result) return { status: 409 as const, error: 'window_closed' };
    await audit(adminId, 'REPLY', lead, { delivery: result.delivery });
    return { status: 200 as const, delivery: { delivery: result.delivery, error: result.error || '' } };
}

export async function takeOverLead(id: string, adminId: string) {
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead) return 404 as const;
    const { count } = await prisma.mediaLead.updateMany({ where: { id, status: 'screening', withStaff: false }, data: { withStaff: true, withStaffById: adminId } });
    if (!count) return 409 as const;
    await audit(adminId, 'TAKE_OVER', lead);
    void pingStaff('lead', id);
    return 200 as const;
}

/**
 * Hand the chat back: Buildy reads what they and the team wrote. A question
 * nobody answered is answered now, with the screening's next question; when
 * there's none it sends nothing, and carries on when they next write. One it
 * can't answer stays with the team (handBack, explorer.service.ts, does the same).
 */
export async function handBackLead(id: string, adminId: string) {
    const found = await prisma.mediaLead.findUnique({ where: { id } });
    if (!found) return { status: 404 as const };
    const { startMonth, callLink } = await mediaSettings();
    const explorer = await prisma.explorerSettings.findUnique({ where: { id: 'explorer' }, select: { interviewAI: true, buildyNotes: true } });
    return inTurn(contactKey(found), async () => {
        const lead = await prisma.mediaLead.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
        if (!lead) return { status: 404 as const };
        const state = readMediaInterview(lead.interview, startMonth);
        if (!canHandBackLead(lead)) return { status: 409 as const };
        let outcome: HandBackOutcome | 'asks' = windowOpen(lead.lastInboundAt) ? 'waits' : 'late', about = '', question = '', reply = '';
        // They came straight to WhatsApp: Buildy starts its questions, now or when they next write.
        if (state.unasked) {
            if (outcome === 'waits') { outcome = 'asks'; reply = mediaOpening(await helloAgain(lead, state.lang), theirBusiness(lead), asked(state)); }
        } else if (outcome === 'waits' && explorer?.interviewAI && claudeReady()) {
            const messages = lead.messages.filter(m => m.delivery !== 'held');
            const asks = messages.filter(m => m.author === 'buildy' && m.body.includes(state.lastPrompt.trim()));
            const read = await claudeHandBack(contactKey(lead), chatTranscript(messages), {
                name: named(lead.name) ? lead.name : '', staff: staffFirstName(messages, await senderNames(messages.map(m => m.sentById))), settled: settled(lead.repliedAt, lost(messages)),
                // Only a question that reached them.
                interviewQuestion: asks.length && asks.every(undelivered) ? '' : state.lastPrompt.trim(), interviewFor: 'the BIES Media Engine', notes: explorer.buildyNotes, links: [callLink],
            });
            if (!read) return { status: 503 as const };
            about = read.about; question = read.question;
            outcome = read.open === 'team' ? 'cannot' : read.open === 'answer' ? 'answered' : 'nothing';
            // Money is for the call: Buildy leaves a question about it with the team.
            if (outcome === 'answered' && forTheTeam(read.reply)) outcome = 'cannot';
            if (outcome === 'answered') { state.lang = read.language; reply = againLine(read.language, firstName(lead.name)) + read.reply; }
        }
        const back = (withStaff: boolean, delivery = '') => ({ status: 200 as const, handedBack: { withStaff, outcome, delivery, about, question } satisfies Omit<HandedBack, 'outcome'> & { outcome: HandBackOutcome | 'asks' } });
        if (outcome === 'cannot') return back(true);
        if (reply) delete state.back; else state.back = true;
        const { count } = await prisma.mediaLead.updateMany({ where: { id, status: lead.status, withStaff: lead.withStaff, decidedAt: null }, data: {
            status: 'screening', reviewReason: '', withStaff: false, withStaffById: null, repliedAt: null, repliedById: null, interview: JSON.stringify(state),
        } });
        if (!count) return { status: 409 as const };
        const delivery = reply ? (await say(lead, reply)).delivery : '';
        void pingStaff('lead', id);
        await audit(adminId, 'HAND_BACK', lead, { outcome });
        return back(false, delivery);
    });
}

export async function archiveLead(id: string, adminId: string, archived: boolean) {
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead) return 404 as const;
    await prisma.mediaLead.update({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
    await audit(adminId, archived ? 'ARCHIVE' : 'UNARCHIVE', lead);
    void pingStaff('lead', id);
    return 200 as const;
}

/** A lead and everything about it: its chat, the enquiry it began as, the notifications, and what Buildy's CRM profile took from it (written again without it). */
async function eraseLead(lead: { id: string; crmPersonId: string | null }, only: Prisma.MediaLeadWhereInput = {}): Promise<boolean> {
    return prisma.$transaction(async tx => {
        const chats = await tx.buildyChat.findMany({ where: { mediaLeadId: lead.id }, select: { id: true } });
        // First, and only if it's still one to delete: they may have just written.
        if (!(await tx.mediaLead.deleteMany({ where: { ...only, id: lead.id } })).count) return false;
        for (const link of [PAGE + '/' + lead.id, ...chats.map(c => '/admin/buildy/inbox/' + c.id)]) await tx.notification.deleteMany({ where: { data: { contains: '"' + link + '"' } } });
        if (lead.crmPersonId) for (const change of forgottenBy(lead.crmPersonId, tx)) await change;
        return true;
    });
}
/** What Buildy wrote about a person in the CRM goes, when a lead it used does: it's written again, and one being written now isn't kept. */
function forgottenBy(personId: string, db: Prisma.TransactionClient = prisma) {
    return [
        db.crmPerson.updateMany({ where: { id: personId, profile: { contains: '"kind":"media"' } }, data: { profile: '', profiledAt: null, profileDue: true, profileTriedAt: null, profileError: '' } }),
        db.crmPerson.updateMany({ where: { id: personId, profileDue: true }, data: { profileTriedAt: null } }),
    ];
}

/** Deleted for good (tests and spam). */
export async function deleteLead(id: string, adminId: string) {
    const lead = await prisma.mediaLead.findUnique({ where: { id } });
    if (!lead) return 404 as const;
    await eraseLead(lead);
    await audit(adminId, 'DELETE', lead);
    void pingStaff('lead', id);
    return 200 as const;
}

/** Privacy notice: 12 months after the last message or decision. */
export async function deleteOldMediaLeads(): Promise<number> {
    const before = new Date(Date.now() - 365 * 864e5);
    const old = (field: string) => ({ OR: [{ [field]: null }, { [field]: { lt: before } }] });
    const over = { createdAt: { lt: before }, AND: ['lastMessageAt', 'decidedAt', 'closedAt', 'callStartAt', 'followUpSentAt'].map(old) };
    let gone = 0;
    for (const lead of await prisma.mediaLead.findMany({ where: over, select: { id: true, crmPersonId: true } })) if (await eraseLead(lead, over)) gone++;
    return gone;
}
