// Explorer (free membership) applications: the website creates one, the
// applicant messages its code to the BIES WhatsApp number, Buildy interviews
// them, scores how well they fit and drafts notes for a call, and hands the
// application to the team in Staff → Buildy. Approving sends the link to book
// a call (with Michael, by default); after the call, the team sends the invite
// to Builders in El Salvador, the community group, from the same page.
//
// WhatsApp only allows free-form messages within 24 hours of the applicant's
// last message. A decision made later is held and the applicant gets the
// approved "update" template (WHATSAPP_TEMPLATE_UPDATE); their reply reopens
// the window and the held message goes out then.

import { randomBytes } from 'node:crypto';
import prisma from '../lib/prisma';
import { createNotification } from './notification.service';
import {
    newInterview, greeting, signupGreeting, runTurn, serialize, deserialize, summarize, introduction, fitProfile,
    callInviteText, groupInviteText, declineText, reviewMessage, resumeMessage, normal, paidInterest, BUILDY_VERSION,
    type FitProfile, type InterviewState, type Call,
} from './explorerInterview';
import {
    claudeReady, claudeStatus, claudeModel, claudeInterviewTurn, claudeProfile, interviewReplyText,
    type InterviewAnswer, type ProfileAnswer, type Turn,
} from './buildyClaude';
import {
    findChat, recordEnquiry, recordEnquiryEcho, recordBuildyNote, notifyNewMessage, notifyEnquiry, answerEnquiry, buildyAnswers, alertWatchers, pingStaff,
    senderNames, windowOpen, inTurn, contactKey, WINDOW_MS,
} from './buildyInbox.service';
import { sendText, sendTemplate, chatLink, readWebhook, whatsappStatus, voiceTranscript, startTyping, stopTyping, type Echo, type Inbound, type Recipient, type SendResult } from './whatsappCloud';
import type { BuildyChat } from '@prisma/client';
import type { Lang } from './buildyDesk';

const supportEmail = () => process.env.EXPLORER_SUPPORT_EMAIL || 'info@buildinelsalvador.com';
const applyUrl = () => process.env.EXPLORER_APPLY_URL || 'https://buildinelsalvador.com/memberships';
const codePattern = /\bEXP-([0-9A-F]{6})\b/i;
// The BIES membership interview, as booked from the website (public).
export const DEFAULT_CALL_LINK = 'https://calendly.com/buildinelsalvador/bies-membership-interview';
const DEFAULT_CALL_WITH = 'Michael Ruiz';
const digits = (value: string | null | undefined) => String(value || '').replace(/\D/g, '');

// ─── Settings ────────────────────────────────────────────────────────────────

export async function explorerSettings() {
    const row = await prisma.explorerSettings.upsert({ where: { id: 'explorer' }, create: { id: 'explorer' }, update: {} });
    return {
        autoApprove: row.autoApprove,
        notifyAdmins: row.notifyAdmins,
        inviteLink: row.inviteLink || process.env.EXPLORER_INVITE_LINK || '',
        callLink: row.callLink || process.env.EXPLORER_CALL_LINK || DEFAULT_CALL_LINK,
        callWith: row.callWith || process.env.EXPLORER_CALL_WITH || DEFAULT_CALL_WITH,
        // General enquiries: Buildy's menu, and the call sponsors and media partners book (none: Buildy passes them to the team).
        enquiryMenu: row.enquiryMenu,
        partnerCallLink: row.partnerCallLink,
        partnerCallWith: row.partnerCallWith,
        // Claude writes Buildy's replies to typed enquiries, and runs interviews, when switched on and the key is set.
        deskAI: row.deskAI,
        interviewAI: row.interviewAI,
        buildyNotes: row.buildyNotes,
        claude: claudeStatus(),
        whatsapp: whatsappStatus(),
        updateTemplate: process.env.WHATSAPP_TEMPLATE_UPDATE || '',
    };
}

/** An empty call link or name falls back to the server's, then the default. */
export async function updateExplorerSettings(input: {
    autoApprove?: boolean; notifyAdmins?: boolean; inviteLink?: string; callLink?: string; callWith?: string;
    enquiryMenu?: boolean; partnerCallLink?: string; partnerCallWith?: string;
    deskAI?: boolean; interviewAI?: boolean; buildyNotes?: string;
}) {
    await prisma.explorerSettings.upsert({ where: { id: 'explorer' }, create: { id: 'explorer', ...input }, update: input });
    return explorerSettings();
}

// ─── Applying ────────────────────────────────────────────────────────────────

export interface NewApplication { name: string; email: string; phone: string; publicBio?: string; eventEmails?: boolean }

/**
 * Save an application and return the code the applicant sends on WhatsApp.
 * Applying again with the same email AND number while an interview is still
 * open updates that application and returns its code. Anything less gets a
 * new application: a code is never handed to someone who only knows one of
 * another applicant's contacts.
 */
export async function createApplication(input: NewApplication) {
    const app = await saveApplication(input);
    const message = 'Hi BIES! I’d like to start my Explorer interview. My application code is ' + app.code + '.';
    return { code: app.code, message, whatsappUrl: chatLink(message) };
}

/** A new application, or the open one with the same email and number. */
async function saveApplication(input: NewApplication, statuses = ['awaiting', 'interview']) {
    const email = input.email.trim().toLowerCase();
    const phone = '+' + digits(input.phone);
    // A sign-up in the WhatsApp chat gives no bio or event-email choice: one given on the website stays.
    const details = {
        name: input.name.trim(), consentAt: new Date(),
        ...(input.publicBio !== undefined ? { publicBio: input.publicBio.trim() } : {}),
        ...(input.eventEmails !== undefined ? { eventEmails: Boolean(input.eventEmails) } : {}),
    };
    const open = await prisma.explorerApplication.findFirst({
        where: { status: { in: statuses }, email, phone, createdAt: { gt: new Date(Date.now() - 30 * 864e5) } },
        orderBy: { createdAt: 'desc' },
    });
    if (open) return prisma.explorerApplication.update({ where: { id: open.id }, data: details });
    for (let attempt = 0; attempt < 5; attempt++) {
        const code = 'EXP-' + randomBytes(3).toString('hex').toUpperCase();
        try {
            return await prisma.explorerApplication.create({ data: { code, email, phone, ...details } });
        } catch (err) {
            if ((err as { code?: string })?.code !== 'P2002') throw err; // retry only on a code collision
        }
    }
    throw new Error('Could not allocate an application code');
}

/**
 * Someone signed up for Explorer in the WhatsApp menu (buildyDesk.ts): the
 * application starts at the interview, in the same chat. An application
 * they started on the website and never sent the code for becomes this one.
 */
async function signUpOnWhatsApp(chat: BuildyChat, inbound: Inbound, details: { name: string; email: string; phone: string }, lang: Lang, settings: Settings): Promise<string> {
    const saved = await saveApplication(details, ['awaiting']);
    const state = newInterview(saved.name);
    const app = await prisma.explorerApplication.update({ where: { id: saved.id }, data: {
        status: 'interview', interview: serialize(state), lastInboundAt: inbound.at,
        waId: inbound.waId ?? chat.waId, waUserId: inbound.waUserId ?? chat.waUserId,
    } });
    const spanish = lang === 'es' && settings.interviewAI && claudeReady();
    await say(app, signupGreeting(state, spanish ? 'es' : 'en'), 'buildy', recipient(app, inbound));
    await prisma.auditLog.create({ data: { action: 'EXPLORER_WHATSAPP_SIGNUP', resource: 'explorer:' + app.code } });
    await alertWatchers(app.name, 'interview', '/admin/buildy/explorer/' + app.id);
    return app.id;
}

// ─── WhatsApp ────────────────────────────────────────────────────────────────

type Application = NonNullable<Awaited<ReturnType<typeof prisma.explorerApplication.findUnique>>>;
// Messages go to the WhatsApp account that wrote in, never to the form's number
// instead (someone may write from an account WhatsApp identifies only by user id).
const recipient = (app: Application, inbound?: Inbound): Recipient => {
    const waId = inbound?.waId ?? app.waId, waUserId = inbound?.waUserId ?? app.waUserId;
    return { waId, waUserId, phone: waId || waUserId ? null : app.phone };
};

async function say(app: Application, body: string, author: 'buildy' | 'team' = 'buildy', to: Recipient = recipient(app), sentById: string | null = null): Promise<SendResult> {
    const result = await sendText(to, body);
    const data = { applicationId: app.id, direction: 'out', author, sentById, body, waMessageId: result.id ?? null, delivery: result.delivery, error: result.error || '' };
    // Its echo may have been recorded first (see handleEcho); this record wins.
    if (result.id) await prisma.explorerMessage.upsert({ where: { waMessageId: result.id }, create: data, update: { author, body, sentById } });
    else await prisma.explorerMessage.create({ data });
    void pingStaff('application', app.id);
    return result;
}

// Someone who sends a code that matches no application gets one note a day
// about it; this map keeps a retried webhook from sending it twice. Their
// chat is an enquiry like any other (buildyInbox.service.ts).
const answeredStrangers = new Map<string, number>();
function firstTimeToday(key: string) {
    const now = Date.now();
    for (const [k, at] of answeredStrangers) if (now - at > 864e5) answeredStrangers.delete(k);
    if (answeredStrangers.has(key)) return false;
    answeredStrangers.set(key, now);
    return true;
}

// Work for one person waits its turn (inTurn, buildyInbox.service.ts).

// Statuses can arrive out of order; a message never moves back to an earlier one.
const DELIVERY_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3 };

// Deliveries still being handled: the webhook answers Meta before the work.
const handling = new Set<Promise<void>>();

/** One delivery from Meta's webhook, handled; the route doesn't wait for it. */
export function handleWebhook(payload: unknown): Promise<void> {
    const work = handleDelivery(payload);
    handling.add(work);
    const done = () => { handling.delete(work); };
    work.then(done, done);
    return work;
}

/** Resolves once every delivery received so far is handled (tests wait on this rather than a guess of how long it takes). */
export async function webhooksHandled(): Promise<void> {
    while (handling.size) await Promise.allSettled([...handling]);
}

async function handleDelivery(payload: unknown) {
    const { messages, statuses, echoes } = readWebhook(payload);
    const work = [
        ...messages.map(inbound => inTurn(contactKey(inbound), () => handleInbound(inbound).finally(() => stopTyping(inbound)))
            .catch(err => console.error('[explorer] inbound failed', inbound.id, (err as Error)?.message))),
        ...echoes.map(echo => inTurn(contactKey(echo), () => handleEcho(echo))
            .catch(err => console.error('[explorer] echo failed', echo.id, (err as Error)?.message))),
    ];
    for (const s of statuses) {
        const rank = DELIVERY_RANK[s.status];
        if (!rank && s.status !== 'failed') continue;
        const earlier = rank ? { in: ['', ...Object.keys(DELIVERY_RANK).filter(k => DELIVERY_RANK[k]! < rank)] } : { not: 'read' };
        const update = { where: { waMessageId: s.id, delivery: earlier }, data: { delivery: s.status, ...(s.error ? { error: s.error } : {}) } };
        await prisma.explorerMessage.updateMany(update);
        await prisma.buildyChatMessage.updateMany(update);
    }
    await Promise.all(work);
}

async function findForSender(inbound: Pick<Inbound, 'waId' | 'waUserId'>) {
    const who = [inbound.waUserId ? { waUserId: inbound.waUserId } : null, inbound.waId ? { waId: inbound.waId } : null].filter(Boolean) as object[];
    if (!who.length) return null;
    return prisma.explorerApplication.findFirst({ where: { OR: who, status: { not: 'awaiting' } }, orderBy: { updatedAt: 'desc' } });
}

// Echoes that aren't a person taking over. Meta doesn't say whether the
// WhatsApp Business app's own greeting and away messages are echoed, and
// some providers echo messages sent through the API. So an echo that follows
// the customer's message within seconds is the app answering by itself. The
// app sends those late when the phone was offline, so a text is also
// remembered as automatic once it has followed two different people's
// messages within five seconds: a sentence no one could type that fast.
// When people last wrote is kept in memory for a minute, never stored.
const AUTO_REPLY_MS = 15_000;
const LEARN_MS = 5_000;
const lastHeard = new Map<string, number>();
const fastReplies = new Map<string, Set<string>>(); // text → people it answered within LEARN_MS

function heard(inbound: Inbound) {
    const now = Date.now();
    for (const [k, at] of lastHeard) if (now - at > 60_000) lastHeard.delete(k);
    for (const key of [inbound.waId, inbound.waUserId]) if (key) lastHeard.set(key, inbound.at.getTime());
}

function automatic(echo: Echo, app: { lastInboundAt: Date | null } | null): boolean {
    const text = normal(echo.text);
    if (text && (fastReplies.get(text)?.size ?? 0) >= 2) return true;
    const keys = [echo.waId, echo.waUserId].filter((k): k is string => Boolean(k));
    const last = Math.max(app?.lastInboundAt?.getTime() ?? 0, ...keys.map(k => lastHeard.get(k) ?? 0));
    const gap = echo.at.getTime() - last;
    if (!last || gap < -2000 || gap > AUTO_REPLY_MS) return false;
    if (gap <= LEARN_MS && text.length >= 20 && (fastReplies.has(text) || fastReplies.size < 50)) {
        const people = fastReplies.get(text) ?? new Set<string>();
        if (people.size < 2) people.add(contactKey(echo));
        fastReplies.set(text, people);
    }
    return true;
}

/** Time for Buildy to record a message it just sent before its echo is read. */
const echoSettleMs = () => Number(process.env.EXPLORER_ECHO_SETTLE_MS ?? 3000);

/**
 * A message sent from the WhatsApp Business app on the shared number. It joins
 * the applicant's transcript, and if a person on the team wrote it while
 * Buildy was still interviewing, Buildy steps back: the application waits for
 * the team.
 */
async function handleEcho(echo: Echo) {
    const app = await findForSender(echo);
    const chat = app ? null : await findChat(echo);
    if (app || chat) await new Promise((resolve) => setTimeout(resolve, echoSettleMs()));
    // Buildy's own or the app's own message, or a retried webhook.
    if (await prisma.explorerMessage.findUnique({ where: { waMessageId: echo.id } })) return;
    if (await prisma.buildyChatMessage.findUnique({ where: { waMessageId: echo.id } })) return;
    const byItself = automatic(echo, app ?? chat);
    // Not an applicant: the team's reply joins the enquiry's chat in the inbox.
    if (!app) { await recordEnquiryEcho(echo, byItself); return; }
    await prisma.explorerMessage.create({ data: { applicationId: app.id, direction: 'out', author: 'team', body: echo.text, waMessageId: echo.id, delivery: 'sent' } });
    void pingStaff('application', app.id);
    if (app.status === 'interview' && !byItself) {
        await prisma.explorerApplication.update({ where: { id: app.id }, data: {
            status: 'review', reviewReason: 'A team member replied from the WhatsApp app, so Buildy stepped back.',
        } });
    }
}

async function handleInbound(inbound: Inbound) {
    if (await prisma.explorerMessage.findUnique({ where: { waMessageId: inbound.id } })) return; // a retried webhook
    heard(inbound);
    const settings = await explorerSettings();
    const code = codePattern.exec(inbound.text)?.[0]?.toUpperCase();
    let app = code ? await prisma.explorerApplication.findUnique({ where: { code } }) : await findForSender(inbound);
    const sameSender = (a: Application) => (inbound.waUserId && a.waUserId === inbound.waUserId) || (inbound.waId && a.waId === inbound.waId);

    if (!app || (code && app.status !== 'awaiting' && !sameSender(app))) {
        // Not an applicant: a general enquiry, kept in the inbox. With the
        // menu on, Buildy answers it until the team has it; otherwise the
        // team answers from the app or the phone.
        if (await prisma.buildyChatMessage.findUnique({ where: { waMessageId: inbound.id } })) return; // a retried webhook
        const { chat, text, fresh } = await recordEnquiry(inbound, code ? undefined : (c, isNew) => buildyAnswers(c, isNew, settings));
        if (code) {
            if (settings.notifyAdmins) await notifyEnquiry(chat);
            const key = inbound.waUserId || inbound.waId || inbound.id;
            if (!firstTimeToday(key)) return;
            const note = 'I couldn’t match that application code. Please check it, or apply again at ' + applyUrl() + '. For help, email ' + supportEmail() + '.';
            await recordBuildyNote(chat.id, note, await sendText({ waId: inbound.waId, waUserId: inbound.waUserId }, note));
            return;
        }
        if (await answerEnquiry(chat, inbound, text, fresh, settings, (c, details, lang) => signUpOnWhatsApp(c, inbound, details, lang, settings))) return;
        if (settings.notifyAdmins) await notifyEnquiry(chat);
        return;
    }

    const stored = await prisma.explorerMessage.create({ data: { applicationId: app.id, direction: 'in', author: 'applicant', body: inbound.text || '[' + (inbound.type || 'message') + ']', waMessageId: inbound.id } });
    void pingStaff('application', app.id);
    app = await prisma.explorerApplication.update({ where: { id: app.id }, data: {
        lastInboundAt: inbound.at, waUserId: app.waUserId ?? inbound.waUserId, waId: app.waId ?? inbound.waId,
    } });
    // Buildy is about to answer: "typing…" while it works on it.
    if (app.status === 'awaiting' || (app.status === 'interview' && !app.withStaff)) startTyping(recipient(app, inbound), inbound.id);

    // Decisions made outside the 24-hour window go out now that it's open.
    const held = await prisma.explorerMessage.findMany({ where: { applicationId: app.id, delivery: 'held' }, orderBy: { createdAt: 'asc' } });
    for (const message of held) {
        const result = await sendText(recipient(app, inbound), message.body);
        // If its echo was recorded first, this record replaces it.
        if (result.id) await prisma.explorerMessage.deleteMany({ where: { waMessageId: result.id, NOT: { id: message.id } } });
        await prisma.explorerMessage.update({ where: { id: message.id }, data: { delivery: result.delivery, waMessageId: result.id ?? null, error: result.error || '' } });
    }

    if (app.status === 'awaiting') {
        const state = newInterview(app.name);
        app = await prisma.explorerApplication.update({ where: { id: app.id }, data: { status: 'interview', interview: serialize(state) } });
        await say(app, greeting(state, settings.callWith), 'buildy', recipient(app, inbound));
        await alertWatchers(app.name, 'interview', '/admin/buildy/explorer/' + app.id);
        return;
    }

    // A voice note: Buildy reads its transcript, and the admin screen shows it.
    let text = inbound.text;
    if (inbound.type === 'audio') {
        text = await voiceTranscript(inbound.id);
        await prisma.explorerMessage.update({ where: { id: stored.id }, data: { body: text ? '🎤 ' + text : '🎤 [voice note, no transcript]' } });
    }

    if (app.status === 'interview' && !app.withStaff) {
        if (!text) {
            await say(app, inbound.type === 'audio'
                ? 'Sorry, I couldn’t make out that voice note. Could you type your answer, or record it again?'
                : 'I can only read text messages and voice notes. Could you type your answer?', 'buildy', recipient(app, inbound));
            return;
        }
        const state = deserialize(app.interview, app.name);
        // Claude runs the interview when it's on. An interview Claude started
        // goes to the team if Claude can't carry on; the rules can't pick it up.
        const turn = (settings.interviewAI && claudeReady() ? await claudeTurn(app, state, text, settings) : null)
            ?? (state.ai ? claudeUnavailable(state) : ruleTurn(state, text, settings));
        let { outcome, reviewReason } = turn;
        // The team checks the call booking and the group join request against
        // the number on the application, so a different number goes to the team.
        const formNumber = digits(app.phone), chatNumber = digits(app.waId || inbound.waId);
        const otherNumber = Boolean(chatNumber && formNumber !== chatNumber);
        const numberNote = 'The applicant is messaging from a different WhatsApp number than the one on the application.';
        if (outcome === 'approve' && otherNumber) {
            outcome = 'review';
            reviewReason = 'Buildy would approve, but ' + numberNote[0]!.toLowerCase() + numberNote.slice(1);
        } else if (outcome === 'review' && otherNumber) {
            reviewReason = (reviewReason ? reviewReason + ' ' : '') + numberNote;
        }
        const status = outcome === 'approve' ? 'approved' : outcome === 'review' ? 'review' : 'interview';
        // Buildy's score and notes for the call, kept as they were when the interview ended.
        const profile = status === 'interview' ? null : turn.profile ?? fitProfile(state, turn.paidInterest);
        app = await prisma.explorerApplication.update({ where: { id: app.id }, data: {
            interview: serialize(state), status, reviewReason: status === 'review' ? reviewReason : app.reviewReason,
            ...(turn.call ? { buildyCall: turn.call, buildyReason: turn.callReason, buildyVersion: turn.version } : {}),
            ...(profile ? { buildyProfile: JSON.stringify(profile), paidInterest: turn.paidInterest } : {}),
            ...(status === 'approved' ? { decidedBy: 'buildy', decidedAt: new Date() } : {}),
        } });
        const replies = turn.messages.slice();
        if (outcome === 'review' && turn.rulesApproved && replies.length) {
            const first = state.applicant.preferredName || app.name.split(/\s+/)[0] || app.name;
            replies[replies.length - 1] = replies[replies.length - 1]!.replace(/Thanks, .+ — that’s everything I need!$/, reviewMessage(first));
        }
        for (const text of replies) await say(app, text, 'buildy', recipient(app, inbound));
        if (status === 'approved') {
            await say(app, callInviteText(app.name, settings.callLink, settings.callWith), 'buildy', recipient(app, inbound));
            await prisma.auditLog.create({ data: { action: 'EXPLORER_AUTO_APPROVE', resource: 'explorer:' + app.code } });
        }
        if (status === 'review' && settings.notifyAdmins) await notifyAdmins(app, undefined, profile);
        return;
    }

    // Buildy isn't talking to them (it handed over, a decision was made, or
    // staff took the chat over): the message waits in the inbox for the team.
    if (settings.notifyAdmins) await notifyNewMessage(app.name, '/admin/buildy/explorer/' + app.id, app.notifiedAt,
        (at) => prisma.explorerApplication.update({ where: { id: app!.id }, data: { notifiedAt: at } }));
}

// ─── One interview turn: the rules or Claude ─────────────────────────────────

type Settings = Awaited<ReturnType<typeof explorerSettings>>;
interface EngineTurn {
    messages: string[];
    outcome: 'continue' | 'approve' | 'review';
    reviewReason: string;
    call: Call; callReason: string;
    paidInterest: string;
    /** Claude's profile; null for the rules, whose profile is worked out from the interview. */
    profile: FitProfile | null;
    /** Stored with Buildy's call, so the score can be read per version. */
    version: string;
    /** The rules would approve: the closing line changes when the server sends it to the team instead. */
    rulesApproved: boolean;
}

function ruleTurn(state: InterviewState, text: string, settings: Settings): EngineTurn {
    const r = runTurn(state, text, { autoApprove: settings.autoApprove, supportEmail: supportEmail(), callWith: settings.callWith });
    return { messages: r.messages, outcome: r.outcome, reviewReason: r.reviewReason, call: r.call, callReason: r.callReason,
        paidInterest: r.paidInterest, profile: null, version: BUILDY_VERSION, rulesApproved: r.outcome === 'approve' };
}

function claudeUnavailable(state: InterviewState): EngineTurn {
    state.phase = 'review';
    const first = state.applicant.preferredName || state.applicant.name.split(/\s+/)[0] || state.applicant.name;
    return { messages: [reviewMessage(first)], outcome: 'review', reviewReason: 'Claude couldn’t be reached during the interview, so Buildy passed it to the team.',
        call: '', callReason: '', paidInterest: paidInterest(state.answers), profile: null, version: BUILDY_VERSION, rulesApproved: false };
}

/** What Claude learned, where the admin screens read it (summary, "What Buildy learned"). */
function applyFacts(s: InterviewState, f: InterviewAnswer['facts']) {
    if (f.location === 'lives_here') s.facts.present = true;
    if (f.location === 'abroad' || f.location === 'moving_here' || f.location === 'visiting') s.facts.present = false;
    s.facts.moving = f.location === 'moving_here';
    s.ctx.visiting = f.location === 'visiting';
    if (f.place.trim()) s.ctx.place = f.place.trim();
    if (f.when.trim()) s.ctx.when = f.when.trim();
    const set = (key: keyof InterviewState['profile'], value: string) => { if (value.trim()) s.profile[key] = value.trim(); };
    set('work', f.work); set('purpose', f.building); set('contribution', f.offer); set('goal', f.goal); set('experience', f.experience);
}

/** The question a reply ends with, for "picking up where we left off". */
function lastQuestion(reply: string): string {
    return /([^.!?\n]*\?)\s*$/.exec(reply.trim())?.[1]?.trim() ?? '';
}

/** Claude's profile in the shape the admin screens show; each line is Claude's own words. */
function claudeFitProfile(p: ProfileAnswer): FitProfile {
    const fit = p.score >= 80 ? 'strong' : p.score >= 60 ? 'good' : p.score >= 40 ? 'unclear' : 'weak';
    return {
        score: p.score, fit,
        signals: p.signals.map(s => ({ key: 'claude', points: s.points, value: s.text })),
        talkingPoints: p.talking_points.map(value => ({ key: 'claude', value })),
        upsell: p.upsell.map(value => ({ key: 'claude', value })),
        questions: p.their_questions,
        version: 'claude:' + claudeModel(),
    };
}

/** Claude's turn in an interview; null when Claude didn't answer. */
async function claudeTurn(app: Application, state: InterviewState, text: string, settings: Settings): Promise<EngineTurn | null> {
    const rows = await prisma.explorerMessage.findMany({ where: { applicationId: app.id }, orderBy: { createdAt: 'asc' } });
    const turns: Turn[] = rows.filter(m => m.author !== 'auto' && m.delivery !== 'held')
        .map(m => ({ from: m.direction === 'in' ? 'them' as const : m.author === 'team' ? 'team' as const : 'buildy' as const, text: m.body }));
    const contact = contactKey(app);
    const answer = await claudeInterviewTurn(contact, turns, {
        name: app.name, preferredName: state.applicant.preferredName || '', callWith: settings.callWith, turnsSoFar: state.answers.length + 1, notes: settings.buildyNotes,
    });
    if (!answer) return null;
    state.ai = state.ai ?? {};
    state.answers.push(text);
    state.answerKeys.push('claude');
    applyFacts(state, answer.facts);
    const reply = interviewReplyText(answer, [settings.callLink]);
    state.lastPrompt = lastQuestion(reply) || state.lastPrompt;
    const paid = answer.paid_interest.trim() || paidInterest(state.answers);
    const version = 'claude:' + claudeModel();
    if (answer.status === 'continue') {
        return { messages: [reply], outcome: 'continue', reviewReason: '', call: '', callReason: '', paidInterest: paid, profile: null, version, rulesApproved: false };
    }
    state.phase = 'review';
    const profile = await claudeProfile(contact, [...turns, { from: 'buildy', text: reply }], app.name);
    if (profile?.introduction.trim()) state.ai.introduction = profile.introduction.trim();
    const call: Call = answer.status === 'done' && profile ? (profile.recommendation === 'approve' ? 'approve' : profile.recommendation === 'decline' ? 'decline' : '') : '';
    const reason = answer.status === 'hand_to_team' ? answer.team_reason.trim() || 'Buildy passed the interview to the team.'
        : (call === 'approve' ? 'Buildy recommends approving; auto-approval is off, so the team decides.' : 'Buildy finished the interview.') + (profile?.reason ? ' ' + profile.reason.trim() : '');
    return {
        messages: [reply], outcome: call === 'approve' && settings.autoApprove ? 'approve' : 'review', reviewReason: reason,
        call, callReason: profile?.reason.trim() || '', paidInterest: paid, profile: profile ? claudeFitProfile(profile) : null, version, rulesApproved: false,
    };
}

async function notifyAdmins(app: Application, title = 'Explorer application to review', profile: FitProfile | null = null) {
    const body = app.name + ' finished the WhatsApp interview.' + (profile ? ' Buildy’s compatibility score: ' + profile.score + '/100.' : '');
    const admins = await prisma.user.findMany({ where: { isAdmin: true }, select: { id: true } });
    for (const admin of admins) {
        await createNotification({ userId: admin.id, type: 'SYSTEM', title, body, data: { link: '/admin/buildy/explorer/' + app.id } }).catch(() => {});
    }
}

// ─── Admin ───────────────────────────────────────────────────────────────────

const decidedStatuses = ['approved', 'declined'];

/** Buildy's profile: as stored when the interview ended, or worked out now for older applications. */
function profileOf(row: { status: string; withStaff: boolean; buildyProfile: string; interview: string; name: string; paidInterest: string }): FitProfile | null {
    if (row.status === 'awaiting' || row.status === 'interview' && !row.withStaff) return null;
    try { if (row.buildyProfile) return JSON.parse(row.buildyProfile) as FitProfile; } catch { /* work it out again */ }
    return row.interview ? fitProfile(deserialize(row.interview, row.name), row.paidInterest) : null;
}

// ─── Buildy's score ──────────────────────────────────────────────────────────
//
// While the team decides every application, Buildy's call is compared with
// what they chose. Buildy is ready to approve on its own when it agrees on at
// least 95% of the team's last 50 decisions, counting at least 20.

export const SCORE = { window: 50, minimum: 20, target: 0.95 };

const agrees = (row: { buildyCall: string; status: string }) => (row.buildyCall === 'approve') === (row.status === 'approved');

export async function buildyScore() {
    const scored = { status: { in: decidedStatuses }, decidedBy: { not: 'buildy' }, buildyCall: { in: ['approve', 'decline'] } };
    const [recent, total, noCall] = await Promise.all([
        prisma.explorerApplication.findMany({
            where: scored, orderBy: { decidedAt: 'desc' }, take: 150,
            select: { id: true, name: true, status: true, buildyCall: true, buildyReason: true, teamNote: true, decidedAt: true },
        }),
        prisma.explorerApplication.count({ where: scored }),
        prisma.explorerApplication.count({ where: { status: { in: decidedStatuses }, decidedBy: { not: 'buildy' }, buildyCall: '' } }),
    ]);
    const rows = recent.slice(0, SCORE.window);
    const agreed = rows.filter(agrees).length;
    // The score after each decision, oldest first, for the report's chart and log.
    const oldest = recent.slice().reverse();
    const history = oldest.map((r, i) => {
        const window = oldest.slice(Math.max(0, i + 1 - SCORE.window), i + 1);
        return {
            n: total - oldest.length + i + 1, id: r.id, name: r.name, call: r.buildyCall, decision: r.status, agreed: agrees(r), at: r.decidedAt,
            percent: Math.floor((window.filter(agrees).length / window.length) * 100), counted: window.length,
        };
    }).slice(-100);
    return {
        ...SCORE,
        decisions: rows.length,
        agreed,
        /** Whole percent, rounded down so 94.7% never shows as 95%. */
        percent: rows.length ? Math.floor((agreed / rows.length) * 100) : null,
        ready: rows.length >= SCORE.minimum && agreed / rows.length >= SCORE.target,
        // Buildy would have let them in, the team didn't: the costly kind.
        wouldApprove: rows.filter(r => r.buildyCall === 'approve' && r.status !== 'approved').length,
        // Buildy would have handed them over, the team approved: costs the team time.
        wouldDecline: rows.filter(r => r.buildyCall === 'decline' && r.status === 'approved').length,
        noCall,
        differences: rows.filter(r => !agrees(r)).map(r => ({
            id: r.id, name: r.name, call: r.buildyCall, reason: r.buildyReason, decision: r.status, note: r.teamNote, decidedAt: r.decidedAt,
        })),
        history,
    };
}

/** Tell admins once when Buildy becomes ready, and again only after it slips and recovers. */
async function checkReadiness() {
    const [score, row] = await Promise.all([buildyScore(), prisma.explorerSettings.upsert({ where: { id: 'explorer' }, create: { id: 'explorer' }, update: {} })]);
    if (score.ready && !row.scoreReadyAt) {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { scoreReadyAt: new Date() } });
        if (row.autoApprove) return;
        const admins = await prisma.user.findMany({ where: { isAdmin: true }, select: { id: true } });
        for (const admin of admins) {
            await createNotification({ userId: admin.id, type: 'SYSTEM', title: 'Buildy is ready to approve on its own',
                body: 'Buildy agreed with the team on ' + score.agreed + ' of the last ' + score.decisions + ' Explorer decisions (' + score.percent + '%). You can switch on auto-approval in WhatsApp settings.',
                data: { link: '/admin/buildy/explorer/score' } }).catch(() => {});
        }
    } else if (!score.ready && row.scoreReadyAt) {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { scoreReadyAt: null } });
    }
}

/** The team's note on a decision that differed from Buildy's call: what Buildy should learn. */
export async function saveTeamNote(id: string, note: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, select: { status: true } });
    if (!app) return 404 as const;
    if (!decidedStatuses.includes(app.status)) return 409 as const;
    await prisma.explorerApplication.update({ where: { id }, data: { teamNote: note } });
    return 200 as const;
}

export async function listApplications(filter: 'review' | 'decided' | 'all', query: string) {
    const where = filter === 'review' ? { status: 'review' } : filter === 'decided' ? { status: { in: decidedStatuses } } : {};
    const q = normal(query || '');
    // A search looks further back than the list shows (a year of applications).
    const rows = await prisma.explorerApplication.findMany({ where, orderBy: { updatedAt: 'desc' }, take: q ? 5000 : 300 });
    const counts = await prisma.explorerApplication.groupBy({ by: ['status'], _count: { _all: true } });
    const count = (statuses: string[]) => counts.filter(c => statuses.includes(c.status)).reduce((n, c) => n + c._count._all, 0);
    return {
        counts: { review: count(['review']), decided: count(decidedStatuses), all: counts.reduce((n, c) => n + c._count._all, 0) },
        applications: rows.map(row => {
            const facts = summarize(deserialize(row.interview, row.name));
            return { id: row.id, code: row.code, name: row.name, status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt,
                score: profileOf(row)?.score ?? null, groupInvited: Boolean(row.groupInvitedAt),
                summary: [facts.where, facts.venture || facts.work || facts.experience].filter(Boolean).join(' · ') };
        }).filter(row => !q || normal(row.name + ' ' + row.summary + ' ' + row.code).includes(q)).slice(0, 300),
    };
}

export async function getApplication(id: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!app) return null;
    const state = deserialize(app.interview, app.name);
    const { interview: _state, waUserId: _user, buildyCall, buildyReason, buildyVersion: _version, teamNote, buildyProfile: _profile, notifiedAt: _notified, messages, ...rest } = app;
    const byTeam = decidedStatuses.includes(app.status) && app.decidedBy !== 'buildy';
    const names = await senderNames([app.withStaffById, ...messages.map(m => m.sentById)]);
    await prisma.explorerApplication.update({ where: { id }, data: { seenAt: new Date() } });
    return {
        ...rest,
        messages: messages.map(({ sentById, ...m }) => ({ ...m, sentBy: sentById ? names.get(sentById) || '' : '' })),
        withStaffBy: app.withStaffById ? names.get(app.withStaffById) || '' : '',
        // Staff can hand an unfinished interview back to Buildy.
        canHandBack: canHandBack(app, state),
        // Buildy's score and notes for the call, shown from the start.
        profile: profileOf(app),
        // Buildy's call, and once the team has decided, whether they agreed.
        buildy: !buildyCall ? null : { call: buildyCall, reason: buildyReason, agreed: byTeam ? agrees({ buildyCall, status: app.status }) : null, note: teamNote },
        learned: summarize(state),
        preferredName: state.applicant.preferredName || '',
        // What an admin posts in the community group: a draft while it waits for
        // review, the welcome to use once approved.
        introduction: app.status === 'review' || app.status === 'approved' ? (state.ai?.introduction || introduction(state, app.publicBio)) : '',
        windowOpen: windowOpen(app.lastInboundAt),
    };
}

/** Taken over in the app, or Buildy stepped back because the team replied from the phone, with the interview unfinished. */
function canHandBack(app: Application, state: ReturnType<typeof deserialize>) {
    return state.phase === 'interview' && (app.status === 'interview' && app.withStaff || app.status === 'review' && !app.decidedBy && /team member replied/.test(app.reviewReason));
}

/** Send a team decision now, or hold it for the applicant's next message. */
async function deliverDecision(app: Application, body: string, sentById: string | null = null) {
    if (windowOpen(app.lastInboundAt)) {
        const result = await say(app, body, 'team', recipient(app), sentById);
        return { delivery: result.delivery, error: result.error || '' };
    }
    await prisma.explorerMessage.create({ data: { applicationId: app.id, direction: 'out', author: 'team', sentById, body, delivery: 'held' } });
    const template = process.env.WHATSAPP_TEMPLATE_UPDATE;
    if (!template) return { delivery: 'held', error: 'Outside WhatsApp’s 24-hour window and no update template is set up. The message goes out when the applicant next writes.' };
    const nudge = await sendTemplate(recipient(app), template, process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en', [app.name.split(/\s+/)[0] || app.name]);
    return { delivery: 'held', error: nudge.delivery === 'sent' ? '' : 'The update template could not be sent: ' + (nudge.error || nudge.delivery) };
}

export async function decide(id: string, adminId: string, decision: { approve: true } | { approve: false; reason: string }) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return { status: 404 as const };
    // Waiting for the team, or a chat staff took over from Buildy.
    const open = [{ status: 'review' }, { status: 'interview', withStaff: true }];
    if (app.status !== 'review' && !(app.status === 'interview' && app.withStaff)) return { status: 409 as const };
    const settings = await explorerSettings();
    const approving = decision.approve;
    const reason = approving ? '' : decision.reason.trim();
    // Only one decision goes through, however many admins press at once.
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, OR: open }, data: {
        status: approving ? 'approved' : 'declined', decidedBy: adminId, decidedAt: new Date(), declineReason: reason, withStaff: false,
        ...(app.buildyProfile || !app.interview ? {} : { buildyProfile: JSON.stringify(fitProfile(deserialize(app.interview, app.name), app.paidInterest)) }),
    } });
    if (!count) return { status: 409 as const };
    const updated = await prisma.explorerApplication.findUniqueOrThrow({ where: { id } });
    // Approval is the link to book a call; the group invitation follows the call.
    const body = approving ? callInviteText(app.name, settings.callLink, settings.callWith) : declineText(app.name, reason);
    const delivery = await inTurn(contactKey(updated), () => deliverDecision(updated, body, adminId));
    await prisma.auditLog.create({ data: { userId: adminId, action: approving ? 'EXPLORER_APPROVE' : 'EXPLORER_DECLINE', resource: 'explorer:' + app.code, metadata: JSON.stringify({ delivery: delivery.delivery }) } });
    if (app.buildyCall) await checkReadiness().catch((err) => console.error('[explorer] score check failed', (err as Error)?.message));
    return { status: 200 as const, delivery };
}

/** After the call: send the invitation to the community group, once. */
export async function inviteToGroup(id: string, adminId: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return { status: 404 as const };
    if (app.status !== 'approved' || app.groupInvitedAt) return { status: 409 as const };
    const settings = await explorerSettings();
    if (!settings.inviteLink) return { status: 422 as const };
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, status: 'approved', groupInvitedAt: null }, data: { groupInvitedAt: new Date() } });
    if (!count) return { status: 409 as const };
    const updated = await prisma.explorerApplication.findUniqueOrThrow({ where: { id } });
    const delivery = await inTurn(contactKey(updated), () => deliverDecision(updated, groupInviteText(app.name, settings.inviteLink), adminId));
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_GROUP_INVITE', resource: 'explorer:' + app.code, metadata: JSON.stringify({ delivery: delivery.delivery }) } });
    return { status: 200 as const, delivery };
}

/**
 * Staff's own message to an applicant, from the app. Writing to someone Buildy
 * is interviewing takes the chat over. Outside the 24-hour window it's held
 * for their next message, with the update template as a nudge.
 */
export async function replyToApplicant(id: string, adminId: string, text: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return { status: 404 as const };
    if (app.status === 'awaiting') return { status: 409 as const };
    const delivery = await inTurn(contactKey(app), async () => {
        let current = await prisma.explorerApplication.findUniqueOrThrow({ where: { id } });
        if (current.status === 'interview' && !current.withStaff) {
            current = await prisma.explorerApplication.update({ where: { id }, data: { withStaff: true, withStaffById: adminId } });
        }
        const result = await deliverDecision(current, text, adminId);
        await prisma.explorerApplication.update({ where: { id }, data: { seenAt: new Date() } });
        return result;
    });
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_REPLY', resource: 'explorer:' + app.code, metadata: JSON.stringify({ delivery: delivery.delivery }) } });
    return { status: 200 as const, delivery };
}

/** Hand off to staff: Buildy stops replying to this applicant until it's handed back. */
export async function takeOver(id: string, adminId: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return 404 as const;
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, status: 'interview', withStaff: false }, data: { withStaff: true, withStaffById: adminId } });
    if (!count) return 409 as const;
    void pingStaff('application', id);
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_TAKE_OVER', resource: 'explorer:' + app.code } });
    return 200 as const;
}

/** Hand the chat back: Buildy picks the interview up again where it left off. */
export async function handBack(id: string, adminId: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return { status: 404 as const };
    const state = deserialize(app.interview, app.name);
    if (!canHandBack(app, state)) return { status: 409 as const };
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, status: app.status, withStaff: app.withStaff, decidedBy: null }, data: {
        status: 'interview', withStaff: false, withStaffById: null, reviewReason: '',
    } });
    if (!count) return { status: 409 as const };
    const updated = await prisma.explorerApplication.findUniqueOrThrow({ where: { id } });
    // Inside the window Buildy says it's back; otherwise it carries on at their next message.
    let delivery = '';
    if (windowOpen(updated.lastInboundAt)) delivery = (await inTurn(contactKey(updated), () => say(updated, resumeMessage(state)))).delivery;
    void pingStaff('application', id);
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_HAND_BACK', resource: 'explorer:' + app.code } });
    return { status: 200 as const, delivery };
}

/**
 * Privacy notice: Explorer applications and their WhatsApp interviews are kept
 * 12 months after the last activity or decision, then deleted with their
 * messages. Runs with the server's other cleanups.
 */
export async function deleteOldExplorerApplications(): Promise<number> {
    const { count } = await prisma.explorerApplication.deleteMany({ where: { updatedAt: { lt: new Date(Date.now() - 365 * 864e5) } } });
    return count;
}
