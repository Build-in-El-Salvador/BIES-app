// Explorer membership applications: the website creates one, the
// applicant messages its code to the BIES WhatsApp number, Buildy interviews
// them, scores how well they fit and drafts notes for a call, and hands the
// application to the team in Staff → Buildy. "Send call link" sends the link to
// book a call (with a member of the BIES core team, by default): status
// scheduled (shown as "Call link sent"). After the call, the team adds its transcript and approves (they're
// added to Builders in El Salvador, the community group: with the invite link,
// or by the team without a message) or declines. The team can rewrite the
// messages for the person first, or record one as done when someone sent it
// from the phone. With automatic introductions on, the digest bot posts an
// approved member's introduction when they join the group (buildyBot.routes.ts).
//
// WhatsApp only allows free-form messages within 24 hours of the applicant's
// last message. A decision made later is held and the applicant gets the
// approved "update" template (WHATSAPP_TEMPLATE_UPDATE); their reply reopens
// the window and the held message goes out then. An applicant who stops
// answering mid-interview gets up to two follow-ups from Buildy inside the
// window, so those need no template (sendDueFollowUps).

import { randomBytes } from 'node:crypto';
import prisma from '../lib/prisma';
import { createNotification } from './notification.service';
import {
    newInterview, greeting, signupGreeting, runTurn, serialize, deserialize, summarize, introduction, introductionFrom, fitProfile,
    callInviteText, groupInviteText, declineText, reviewMessage, reminderText, reminderTemplateText, callReminderText, followUpDue, followUpText, wantsPerson, ASKED_FOR_PERSON, normal, paidInterest, BUILDY_VERSION,
    type FitProfile, type InterviewState, type Call,
} from './explorerInterview';
import {
    claudeReady, claudeStatus, claudeModel, claudeInterviewTurn, claudeHandBack, claudeProfile, interviewReplyText,
    type InterviewAnswer, type ProfileAnswer, type Turn,
} from './buildyClaude';
import {
    findChat, recordEnquiry, recordEnquiryEcho, recordBuildyNote, notifyNewMessage, notifyEnquiry, answerEnquiry, buildyAnswers, alertWatchers,
    staffFirstName, chatTranscript, settled, lost, lostIn, stored, newerThan, callTranscripts, canRemindCall, applicationWaits, latest, linkPending, linksPending, windowOpen, inTurn, contactKey, messageProblem, NOT_AUTO, REACHED, WINDOW_MS, type HandBackOutcome, type HandedBack,
} from './buildyInbox.service';
import { everyAdmin, pingStaff, senderNames } from './staffTeam.service';
import { bellsFor, flatAlerts, teamActions } from './teamActions.service';
import { sendText, sendTemplate, chatLink, readWebhook, whatsappReady, whatsappStatus, voiceTranscript, startTyping, stopTyping, type Echo, type Inbound, type Recipient, type SendResult, noteFailure, takeFailure, undelivered } from './whatsappCloud';
import type { BuildyChat } from '@prisma/client';
import { readDesk, isAgreeTap, againLine, type Lang, type SignUpDetails } from './buildyDesk';
import { awaitingLeadByNumber, enquirySince, handleLeadEcho, handleLeadInbound, leadByCode, leadCode, leadFromChat, leadHasMessage, leadOfSender } from './mediaLeads.service';
import { bookingLink, calendlyConfigured, calendlyStatus, forgetCalendlyBookings, startCalendlySync } from './calendly';
import { callScore, clearFollowUp, crmForExplorer, fitOfScore, followUpProblem, personForExplorer, renameFromExplorer, setFollowUp, stageFromApplication, talkedSince, type DeclineCode, type FollowUpInput, type NotYetCode } from './crm.service';

const supportEmail = () => process.env.EXPLORER_SUPPORT_EMAIL || 'info@buildinelsalvador.com';
const applyUrl = () => process.env.EXPLORER_APPLY_URL || 'https://buildinelsalvador.com/memberships';
const mediaUrl = 'https://buildinelsalvador.com/media';
const codePattern = /\bEXP-([0-9A-F]{6})\b/i;
// The BIES membership interview, as booked from the website (public).
export const DEFAULT_CALL_LINK = 'https://calendly.com/buildinelsalvador/bies-membership-interview';
const DEFAULT_CALL_WITH = 'a member of the BIES core team';
const digits = (value: string | null | undefined) => String(value || '').replace(/\D/g, '');

// ─── Settings ────────────────────────────────────────────────────────────────

export async function explorerSettings() {
    const row = await prisma.explorerSettings.upsert({ where: { id: 'explorer' }, create: { id: 'explorer' }, update: {} });
    return {
        autoApprove: row.autoApprove,
        notifyAdmins: row.notifyAdmins,
        // Buildy follows up when an applicant stops answering (within WhatsApp's 24 hours).
        followUps: row.followUps,
        // Buildy posts an approved member's introduction when they join the community group.
        autoIntroductions: row.autoIntroductions,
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
        // The approved template a reminder uses after WhatsApp's 24 hours.
        reminderTemplate: process.env.WHATSAPP_TEMPLATE_REMINDER || '',
        // The one a reminder to book the call uses after them.
        callReminderTemplate: process.env.WHATSAPP_TEMPLATE_CALL_REMINDER || '',
        // Bookings read from Calendly (CALENDLY_TOKEN), shown under "Call link sent".
        calendly: calendlyStatus(),
    };
}

/** An empty call link or name falls back to the server's, then the default. */
export async function updateExplorerSettings(input: {
    autoApprove?: boolean; notifyAdmins?: boolean; followUps?: boolean; autoIntroductions?: boolean; inviteLink?: string; callLink?: string; callWith?: string;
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
    const app = await saveApplication(input, 'website');
    const message = 'Hi BIES! I’d like to start my Explorer interview. My application code is ' + app.code + '.';
    return { code: app.code, message, whatsappUrl: chatLink(message) };
}

/**
 * A new application, or the open one with the same email and number.
 * `consentVia`: how they agreed to the terms just now.
 */
async function saveApplication(input: NewApplication, consentVia: 'website' | 'whatsapp_button' | 'whatsapp_typed', statuses = ['awaiting', 'interview']) {
    const email = input.email.trim().toLowerCase();
    const phone = '+' + digits(input.phone);
    // A sign-up in the WhatsApp chat gives no bio or event-email choice: one given on the website stays.
    const details = {
        name: input.name.trim(), consentAt: new Date(), consentVia,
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
 * Someone signed up for Explorer in the WhatsApp menu (buildyDesk.ts) and
 * agreed to the terms: the application starts at the interview, in the same
 * chat. An application they started on the website and never sent the code
 * for becomes this one.
 */
async function signUpOnWhatsApp(chat: BuildyChat, inbound: Inbound, details: SignUpDetails, lang: Lang, settings: Settings): Promise<string> {
    const { agreed, ...contact } = details;
    const saved = await saveApplication(contact, agreed === 'typed' ? 'whatsapp_typed' : 'whatsapp_button', ['awaiting']);
    const state = newInterview(saved.name);
    const app = await prisma.explorerApplication.update({ where: { id: saved.id }, data: {
        status: 'interview', interview: serialize(state), lastInboundAt: latest(chat.lastInboundAt, inbound.at),
        waId: inbound.waId ?? chat.waId, waUserId: inbound.waUserId ?? chat.waUserId,
    } });
    if (lang === 'es') await tagSpanish(app.id);
    const spanish = lang === 'es' && settings.interviewAI && claudeReady();
    await say(app, signupGreeting(state, spanish ? 'es' : 'en'), 'buildy', recipient(app, inbound));
    await prisma.auditLog.create({ data: { action: 'EXPLORER_WHATSAPP_SIGNUP', resource: 'explorer:' + app.code, metadata: JSON.stringify({ agreed }) } });
    await alertWatchers(app.name, 'interview', '/admin/buildy/explorer/' + app.id);
    return app.id;
}

function tagSpanish(id: string) {
    return prisma.explorerApplication.updateMany({ where: { id, language: '' }, data: { language: 'es' } });
}

// ─── WhatsApp ────────────────────────────────────────────────────────────────

type Application = NonNullable<Awaited<ReturnType<typeof prisma.explorerApplication.findUnique>>>;
// Messages go to the WhatsApp account that wrote in, never to the form's number
// instead (someone may write from an account WhatsApp identifies only by user id).
const recipient = (app: Application, inbound?: Inbound): Recipient => {
    const waId = inbound?.waId ?? app.waId, waUserId = inbound?.waUserId ?? app.waUserId;
    return { waId, waUserId, phone: waId || waUserId ? null : app.phone };
};

async function say(app: Application, body: string, author: 'buildy' | 'team' = 'buildy', to: Recipient = recipient(app), sentById: string | null = null, decision = false): Promise<SendResult> {
    const result = await sendText(to, body);
    const data = { applicationId: app.id, direction: 'out', author, sentById, body, decision, waMessageId: result.id ?? null, delivery: result.delivery, error: result.error || '' };
    // Its echo may have been recorded first (see handleEcho); this record wins.
    if (result.id) await prisma.explorerMessage.upsert({ where: { waMessageId: result.id }, create: data, update: { author, body, sentById, decision } });
    else await prisma.explorerMessage.create({ data });
    await stored(result.id);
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
        // It may not be stored yet: whoever stores it finds the failure (stored).
        if (s.status === 'failed') noteFailure(s.id, s.error || '');
        const found = (await prisma.explorerMessage.updateMany(update)).count + (await prisma.buildyChatMessage.updateMany(update)).count
            + (await prisma.mediaLeadMessage.updateMany(update)).count;
        // It needs a reply again (lost): the lists staff have open show it.
        if (s.status === 'failed' && found) {
            takeFailure(s.id);
            const lost = await prisma.explorerMessage.findUnique({ where: { waMessageId: s.id }, select: { applicationId: true } });
            const inChat = lost ? null : await prisma.buildyChatMessage.findUnique({ where: { waMessageId: s.id }, select: { chatId: true } });
            const media = lost || inChat ? null : await prisma.mediaLeadMessage.findUnique({ where: { waMessageId: s.id }, select: { leadId: true } });
            if (lost) void pingStaff('application', lost.applicationId);
            else if (inChat) void pingStaff('enquiry', inChat.chatId);
            else if (media) void pingStaff('lead', media.leadId);
        }
    }
    await Promise.all(work);
}

async function findForSender(inbound: Pick<Inbound, 'waId' | 'waUserId'>) {
    const who = [inbound.waUserId ? { waUserId: inbound.waUserId } : null, inbound.waId ? { waId: inbound.waId } : null].filter(Boolean) as object[];
    if (!who.length) return null;
    return prisma.explorerApplication.findFirst({ where: { OR: who, status: { not: 'awaiting' } }, orderBy: { updatedAt: 'desc' } });
}

/** The sender's media lead, when that chat is more recent than their Explorer one (any of them, counting what got through). */
async function mediaLeadFor(sender: Pick<Inbound, 'waId' | 'waUserId'>, app: Application | null) {
    const who = [sender.waUserId ? { waUserId: sender.waUserId } : null, sender.waId ? { waId: sender.waId } : null].filter(Boolean) as object[];
    const last = app && await prisma.explorerMessage.findFirst({ where: { application: { OR: who }, ...REACHED }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    return leadOfSender(sender, app ? last?.createdAt ?? app.createdAt : null);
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
    let app = await findForSender(echo);
    // A media lead's chat (mediaLeads.service.ts), unless the team is writing to them about an enquiry.
    let lead = await mediaLeadFor(echo, app);
    if (lead) app = null;
    if (lead && await enquirySince(lead, echo)) lead = null;
    // The team writing first to someone whose Media Engine form is waiting.
    const waiting = app || lead ? null : await awaitingLeadByNumber(echo.waId);
    const chat = app || lead ? null : await findChat(echo);
    if (app || lead || waiting || chat) await new Promise((resolve) => setTimeout(resolve, echoSettleMs()));
    // Buildy's own or the app's own message, or a retried webhook.
    if (await prisma.explorerMessage.findUnique({ where: { waMessageId: echo.id } })) return;
    if (await prisma.buildyChatMessage.findUnique({ where: { waMessageId: echo.id } })) return;
    if (await leadHasMessage(echo.id)) return;
    const byItself = automatic(echo, app ?? lead ?? chat);
    if (!byItself) lead ??= waiting;
    if (lead) { await handleLeadEcho(await prisma.mediaLead.findUniqueOrThrow({ where: { id: lead.id } }), echo, byItself); return; }
    // Not an applicant: the team's reply joins the enquiry's chat in the inbox.
    if (!app) { await recordEnquiryEcho(echo, byItself); return; }
    await prisma.explorerMessage.create({ data: { applicationId: app.id, direction: 'out', author: byItself ? 'auto' : 'team', body: echo.text, waMessageId: echo.id, delivery: 'sent' } });
    void pingStaff('application', app.id);
    if (byItself) return;
    await prisma.explorerApplication.update({ where: { id: app.id }, data: {
        teamSpokeAt: new Date(),
        ...(app.status === 'interview' ? { status: 'review', reviewReason: 'A team member replied from the WhatsApp app, so Buildy stepped back.' } : {}),
    } });
}

async function handleInbound(inbound: Inbound) {
    // A retried webhook, whichever chat it was in: they may be in another one by now.
    if (await prisma.explorerMessage.findUnique({ where: { waMessageId: inbound.id } })) return;
    if (await prisma.buildyChatMessage.findUnique({ where: { waMessageId: inbound.id } })) return;
    if (await leadHasMessage(inbound.id)) return;
    heard(inbound);
    const settings = await explorerSettings();
    const mediaCode = leadCode(inbound.text);
    const code = codePattern.exec(inbound.text)?.[0]?.toUpperCase() ?? mediaCode;
    let app = mediaCode ? null : code ? await prisma.explorerApplication.findUnique({ where: { code } }) : await findForSender(inbound);
    // A Media Engine application (mediaLeads.service.ts): its code, or the chat they're in now.
    let lead = mediaCode ? await leadByCode(mediaCode, inbound) : code ? null : await mediaLeadFor(inbound, app);
    // Unless the team has just written to them about an enquiry: they're answering that.
    if (lead && !mediaCode && await enquirySince(lead, inbound)) lead = app = null;
    // A button or a menu row they tapped: Buildy's media questions have none, so it's from signing up for Explorer or from an enquiry.
    if (lead && !mediaCode && inbound.choice && (isAgreeTap(inbound.choice) || (await findChat(inbound))?.mediaLeadId === null)) lead = null;
    if (lead) { await handleLeadInbound(lead, inbound); return; }
    const sameSender = (a: Application) => (inbound.waUserId && a.waUserId === inbound.waUserId) || (inbound.waId && a.waId === inbound.waId);

    if (!app || (code && app.status !== 'awaiting' && !sameSender(app))) {
        // Not an applicant: a general enquiry, kept in the inbox. With the
        // menu on, Buildy answers it until the team has it; otherwise the
        // team answers from the app or the phone.
        const { chat, text, fresh } = await recordEnquiry(inbound, code ? undefined : (c, isNew) => buildyAnswers(c, isNew, settings));
        if (code) {
            if (settings.notifyAdmins) await notifyEnquiry(chat);
            const key = inbound.waUserId || inbound.waId || inbound.id;
            if (!firstTimeToday(key)) return;
            const note = 'I couldn’t match that application code. Please check it, or apply again at ' + (mediaCode ? mediaUrl : applyUrl()) + '. For help, email ' + supportEmail() + '.';
            await recordBuildyNote(chat.id, note, await sendText({ waId: inbound.waId, waUserId: inbound.waUserId }, note));
            return;
        }
        if (await answerEnquiry(chat, inbound, text, fresh, settings, (c, details, lang) => signUpOnWhatsApp(c, inbound, details, lang, settings), (c) => leadFromChat(c))) return;
        if (settings.notifyAdmins) await notifyEnquiry(chat);
        return;
    }

    const arrived = await prisma.explorerMessage.create({ data: { applicationId: app.id, direction: 'in', author: 'applicant', body: inbound.text || '[' + (inbound.type || 'message') + ']', waMessageId: inbound.id } });
    void pingStaff('application', app.id);
    app = await prisma.explorerApplication.update({ where: { id: app.id }, data: {
        lastInboundAt: latest(app.lastInboundAt, inbound.at), waUserId: app.waUserId ?? inbound.waUserId, waId: app.waId ?? inbound.waId, archivedAt: null, repliedAt: null, repliedById: null,
    } });
    // Another tap on I agree or Not now from signing up: not an answer to the interview.
    const agreeTap = isAgreeTap(inbound.choice) && app.status !== 'awaiting';
    // Buildy is about to answer: "typing…" while it works on it.
    if (!agreeTap && (app.status === 'awaiting' || (app.status === 'interview' && !app.withStaff))) startTyping(recipient(app, inbound), inbound.id);

    // Decisions made outside the 24-hour window go out now that it's open.
    const held = windowOpen(app.lastInboundAt) ? await prisma.explorerMessage.findMany({ where: { applicationId: app.id, delivery: 'held' }, orderBy: { createdAt: 'asc' } }) : [];
    for (const message of held) {
        // A decision changed since never goes; one another delivery has taken goes once.
        const now = await prisma.explorerApplication.findUniqueOrThrow({ where: { id: app.id } });
        if (message.decision && decidedLast(now) > message.createdAt.getTime()) { await prisma.explorerMessage.deleteMany({ where: { id: message.id, delivery: 'held' } }); continue; }
        if (!(await prisma.explorerMessage.updateMany({ where: { id: message.id, delivery: 'held' }, data: { delivery: '' } })).count) continue;
        const result = await sendText(recipient(app, inbound), message.body);
        // If its echo was recorded first, this record replaces it.
        if (result.id) await prisma.explorerMessage.deleteMany({ where: { waMessageId: result.id, NOT: { id: message.id } } });
        await prisma.explorerMessage.update({ where: { id: message.id }, data: { delivery: result.delivery, waMessageId: result.id ?? null, error: result.error || '' } });
        await stored(result.id);
    }
    if (agreeTap) return;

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
        await prisma.explorerMessage.update({ where: { id: arrived.id }, data: { body: text ? '🎤 ' + text : '🎤 [voice note, no transcript]' } });
    }

    if (app.status === 'interview' && !app.withStaff) {
        if (!text) {
            await say(app, inbound.type === 'audio'
                ? 'Sorry, I couldn’t make out that voice note. Could you type your answer, or record it again?'
                : 'I can only read text messages and voice notes. Could you type your answer?', 'buildy', recipient(app, inbound));
            return;
        }
        const state = deserialize(app.interview, app.name);
        // Buildy's question never reached them, so this isn't an answer to it: the question again.
        const again = await questionAgain(app, state, text, settings);
        if (again) {
            delete state.back;
            const { count } = await prisma.explorerApplication.updateMany({ where: { id: app.id, status: 'interview', withStaff: false }, data: { interview: serialize(state) } });
            if (count) await say(app, again, 'buildy', recipient(app, inbound));
            else void pingStaff('application', app.id);
            return;
        }
        // The team handed the chat back and Buildy has said nothing since: it says it's back, once.
        const back = Boolean(state.back);
        // Claude runs the interview when it's on. An interview Claude started
        // goes to the team if Claude can't carry on; the rules can't pick it up.
        const turn = (settings.interviewAI && claudeReady() ? await claudeTurn(app, state, text, settings) : null)
            ?? (state.ai ? await claudeUnavailable(app, state) : ruleTurn(state, text, settings));
        let { outcome, reviewReason } = turn;
        delete state.back;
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
        // Buildy approving a clear application schedules the call; the team approves after it.
        const status = outcome === 'approve' ? 'scheduled' : outcome === 'review' ? 'review' : 'interview';
        // Buildy's score and notes for the call, kept as they were when the interview ended.
        // An interview Claude ran is scored by Claude only: the rules would misread it.
        const profile = status === 'interview' ? null : turn.profile ?? (state.ai ? null : fitProfile(state, turn.paidInterest));
        // Not if the team took it over, or decided, while Buildy was thinking: the chat is theirs.
        const { count } = await prisma.explorerApplication.updateMany({ where: { id: app.id, status: 'interview', withStaff: false }, data: {
            interview: serialize(state), status, reviewReason: status === 'review' ? reviewReason : app.reviewReason,
            ...(turn.call ? { buildyCall: turn.call, buildyReason: turn.callReason, buildyVersion: turn.version } : {}),
            ...(profile ? { buildyProfile: JSON.stringify(profile), paidInterest: turn.paidInterest } : {}),
            ...(status === 'scheduled' ? { decidedBy: 'buildy', decidedAt: new Date() } : {}),
        } });
        if (!count) { void pingStaff('application', app.id); return; }
        app = await prisma.explorerApplication.findUniqueOrThrow({ where: { id: app.id } });
        // Spanish shows staff a tag, unless the team set the language themselves (maybe while Claude was answering).
        if (turn.spanish && !app.language) await tagSpanish(app.id);
        const replies = turn.messages.slice();
        if (outcome === 'review' && turn.rulesApproved && replies.length) {
            const first = state.applicant.preferredName || app.name.split(/\s+/)[0] || app.name;
            replies[replies.length - 1] = replies[replies.length - 1]!.replace(/Thanks, .+ — that’s everything I need!$/, reviewMessage(first));
        }
        if (back && replies.length) {
            const spanish = turn.spanish ?? /[¿¡]/.test(replies[0]!);
            replies[0] = againLine(spanish ? 'es' : 'en', state.applicant.preferredName || app.name.trim().split(/\s+/)[0] || '') + replies[0]!;
        }
        for (const text of replies) await say(app, text, 'buildy', recipient(app, inbound));
        if (status === 'scheduled') {
            await say(app, callInviteText(app.name, bookingLink(settings.callLink, app)), 'buildy', recipient(app, inbound), null, true);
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
    /** They wrote in Spanish: staff see a Spanish tag. */
    spanish?: boolean;
}

/** Buildy's question as it's kept, whichever way it was put: asked again, it starts in lower case and without its "And". */
const plainQuestion = (question: string) => question.trim().replace(/^(?:And|Great!|Nice!) /, '').toLowerCase();

/**
 * What to put to them again when Buildy's question never reached them: the
 * first message as it was, when nothing of Buildy's did, or its last question.
 * '' when it got there, or when what they wrote needs no question: they want a
 * person, to stop, or Spanish. Claude reads only what reached them, so once
 * they've met Buildy it carries on by itself.
 */
async function questionAgain(app: Application, state: InterviewState, text: string, settings: Settings): Promise<string> {
    const buildys = await prisma.explorerMessage.findMany({ where: { applicationId: app.id, author: 'buildy' }, orderBy: { createdAt: 'asc' }, select: { body: true, delivery: true } });
    const met = buildys.some(m => m.delivery !== 'failed'), claude = Boolean(state.ai) || settings.interviewAI && claudeReady();
    if (!buildys.length || met && claude) return '';
    const question = plainQuestion(state.lastPrompt), asks = buildys.filter(m => m.body.toLowerCase().includes(question));
    if (met && !(question && asks.length && asks.every(m => m.delivery === 'failed'))) return '';
    if (claude ? wantsPerson(text) : endsWithoutAnswer(ruleTurn(deserialize(app.interview, app.name), text, settings))) return '';
    return met ? againLine('en', state.applicant.preferredName || firstWord(app.name)) + state.lastPrompt.trim() : buildys[0]!.body;
}
/** They asked for a person, to stop, or for Spanish: it went to the team, with no view on the application. */
const endsWithoutAnswer = (turn: EngineTurn) => turn.outcome === 'review' && !turn.call;

function ruleTurn(state: InterviewState, text: string, settings: Settings): EngineTurn {
    const r = runTurn(state, text, { autoApprove: settings.autoApprove, supportEmail: supportEmail(), callWith: settings.callWith });
    return { messages: r.messages, outcome: r.outcome, reviewReason: r.reviewReason, call: r.call, callReason: r.callReason,
        paidInterest: r.paidInterest, profile: null, version: BUILDY_VERSION, rulesApproved: r.outcome === 'approve', spanish: r.spanish };
}

/**
 * Claude didn't answer mid-interview: the team takes it from here. Claude
 * still scores what was said, when it can; otherwise the application waits
 * unscored, with Score again on its page (never the rules' score: they can't
 * read an interview Claude ran).
 */
async function claudeUnavailable(app: Application, state: InterviewState): Promise<EngineTurn> {
    state.phase = 'review';
    const first = state.applicant.preferredName || state.applicant.name.split(/\s+/)[0] || state.applicant.name;
    const answer = await claudeProfile(contactKey(app), await transcript(app.id), app.name);
    if (answer?.introduction.trim()) state.ai = { ...state.ai, introduction: answer.introduction.trim() };
    return { messages: [reviewMessage(first)], outcome: 'review', reviewReason: 'Claude couldn’t carry on with the interview, so Buildy passed it to the team.',
        call: '', callReason: '', paidInterest: paidInterest(state.answers), profile: answer ? claudeFitProfile(answer) : null, version: BUILDY_VERSION, rulesApproved: false };
}

/** The interview as Claude reads it. */
async function transcript(applicationId: string): Promise<Turn[]> {
    const rows = await prisma.explorerMessage.findMany({ where: { applicationId }, orderBy: { createdAt: 'asc' } });
    return rows.filter(m => m.author !== 'auto' && m.delivery !== 'held' && !undelivered(m))
        .map(m => ({ from: m.direction === 'in' ? 'them' as const : m.author === 'team' ? 'team' as const : 'buildy' as const, text: m.body }));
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
    const turns = await transcript(app.id);
    const contact = contactKey(app);
    const answer = await claudeInterviewTurn(contact, turns, {
        name: app.name, preferredName: state.applicant.preferredName || '', callWith: settings.callWith, back: Boolean(state.back), turnsSoFar: state.answers.length + 1, notes: settings.buildyNotes,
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
    const spanish = answer.language === 'es';
    if (answer.status === 'continue') {
        return { messages: [reply], outcome: 'continue', reviewReason: '', call: '', callReason: '', paidInterest: paid, profile: null, version, rulesApproved: false, spanish };
    }
    state.phase = 'review';
    const profile = await claudeProfile(contact, [...turns, { from: 'buildy', text: reply }], app.name);
    if (profile?.introduction.trim()) state.ai.introduction = profile.introduction.trim();
    const call: Call = answer.status === 'done' && profile ? (profile.recommendation === 'approve' ? 'approve' : profile.recommendation === 'decline' ? 'decline' : '') : '';
    const reason = answer.status === 'hand_to_team' ? [wantsPerson(text) && ASKED_FOR_PERSON, answer.team_reason.trim()].filter(Boolean).join(' ') || 'Buildy passed the interview to the team.'
        : (call === 'approve' ? 'Buildy recommends approving; auto-approval is off, so the team decides.' : 'Buildy finished the interview.') + (profile?.reason ? ' ' + profile.reason.trim() : '');
    return {
        messages: [reply], outcome: call === 'approve' && settings.autoApprove ? 'approve' : 'review', reviewReason: reason,
        call, callReason: profile?.reason.trim() || '', paidInterest: paid, profile: profile ? claudeFitProfile(profile) : null, version, rulesApproved: false, spanish,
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

// Decided at review: the call scheduled (then approved, "Not yet" or declined after it), "Not yet", or declined.
const decidedStatuses = ['scheduled', 'approved', 'not_yet', 'declined'];

/**
 * Buildy's profile: as stored when the interview ended, or worked out now for
 * older applications. None for an interview Claude ran that Claude couldn't
 * score: the rules would misread it (its page offers Score again).
 */
function profileOf(row: { status: string; withStaff: boolean; buildyProfile: string; interview: string; name: string; paidInterest: string }): FitProfile | null {
    if (row.status === 'awaiting' || row.status === 'interview' && !row.withStaff) return null;
    try { if (row.buildyProfile) return JSON.parse(row.buildyProfile) as FitProfile; } catch { /* work it out again */ }
    if (!row.interview) return null;
    const state = deserialize(row.interview, row.name);
    return state.ai ? null : fitProfile(state, row.paidInterest);
}

// ─── Buildy's score ──────────────────────────────────────────────────────────
//
// While the team decides every application, Buildy's call is compared with
// what they chose. Buildy is ready to schedule calls on its own when it agrees
// on at least 95% of the team's last 50 decisions, counting at least 20.
//
// Buildy's call is whether a call is worth having, so it's scored against the
// decision at review: a call scheduled counts as "approve", even when the team
// declines after the call.

export const SCORE = { window: 50, minimum: 20, target: 0.95 };

type Scored = { buildyCall: string; status: string; afterCallAt: Date | null };
/** The team's decision at review: a call ('approve'), or no call ('decline'): declined, or "Not yet". */
const teamCall = (row: Scored) => (row.status === 'declined' || row.status === 'not_yet') && !row.afterCallAt ? 'decline' : 'approve';
const agrees = (row: Scored) => (row.buildyCall === 'approve') === (teamCall(row) === 'approve');

export async function buildyScore() {
    // Decisions the team took out of the score (a test, say) don't count.
    const scored = { status: { in: decidedStatuses }, decidedBy: { not: 'buildy' }, buildyCall: { in: ['approve', 'decline'] }, scoreRemovedAt: null };
    const [recent, total, noCall, removedRows] = await Promise.all([
        prisma.explorerApplication.findMany({
            where: scored, orderBy: { decidedAt: 'desc' }, take: 150,
            select: { id: true, name: true, status: true, buildyCall: true, buildyReason: true, teamNote: true, decidedAt: true, afterCallAt: true },
        }),
        prisma.explorerApplication.count({ where: scored }),
        prisma.explorerApplication.count({ where: { status: { in: decidedStatuses }, decidedBy: { not: 'buildy' }, buildyCall: '', scoreRemovedAt: null } }),
        prisma.explorerApplication.findMany({
            where: { scoreRemovedAt: { not: null } }, orderBy: { scoreRemovedAt: 'desc' }, take: 50,
            select: { id: true, name: true, status: true, buildyCall: true, decidedAt: true, afterCallAt: true, scoreRemovedAt: true, scoreRemovedById: true },
        }),
    ]);
    const removers = await senderNames(removedRows.map(r => r.scoreRemovedById));
    const rows = recent.slice(0, SCORE.window);
    const agreed = rows.filter(agrees).length;
    // The score after each decision, oldest first, for the report's chart and log.
    const oldest = recent.slice().reverse();
    const history = oldest.map((r, i) => {
        const window = oldest.slice(Math.max(0, i + 1 - SCORE.window), i + 1);
        return {
            n: total - oldest.length + i + 1, id: r.id, name: r.name, call: r.buildyCall, decision: r.status, agreed: agrees(r), at: r.decidedAt,
            afterCall: Boolean(r.afterCallAt),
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
        // Buildy would have scheduled a call, the team didn't: the costly kind.
        wouldApprove: rows.filter(r => r.buildyCall === 'approve' && teamCall(r) === 'decline').length,
        // Buildy would have handed them over, the team scheduled a call: costs the team time.
        wouldDecline: rows.filter(r => r.buildyCall === 'decline' && teamCall(r) === 'approve').length,
        noCall,
        differences: rows.filter(r => !agrees(r)).map(r => ({
            id: r.id, name: r.name, call: r.buildyCall, reason: r.buildyReason, decision: r.status, afterCall: Boolean(r.afterCallAt), note: r.teamNote, decidedAt: r.decidedAt,
        })),
        history,
        removed: removedRows.map(r => ({ id: r.id, name: r.name, call: r.buildyCall, decision: r.status, afterCall: Boolean(r.afterCallAt), decidedAt: r.decidedAt,
            removedAt: r.scoreRemovedAt, removedBy: r.scoreRemovedById ? removers.get(r.scoreRemovedById) || '' : '' })),
    };
}

/** Take a decision out of Buildy's score (a test application, say), or put it back. The application itself doesn't change. */
export async function setScoreRemoved(id: string, adminId: string, removed: boolean) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, select: { code: true, scoreRemovedAt: true } });
    if (!app) return 404 as const;
    if (Boolean(app.scoreRemovedAt) === removed) return 200 as const;
    await prisma.explorerApplication.update({ where: { id }, data: removed ? { scoreRemovedAt: new Date(), scoreRemovedById: adminId } : { scoreRemovedAt: null, scoreRemovedById: null } });
    await prisma.auditLog.create({ data: { userId: adminId, action: removed ? 'EXPLORER_SCORE_REMOVE' : 'EXPLORER_SCORE_RESTORE', resource: 'explorer:' + app.code } });
    await checkReadiness().catch((err) => console.error('[explorer] score check failed', (err as Error)?.message));
    return 200 as const;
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

export type ApplicationFilter = 'review' | 'scheduled' | 'decided' | 'all' | 'archived';

/** The last message anyone wrote: the WhatsApp Business app's automatic ones answer nobody. */
const lastSaid = <T extends { author: string }>(messages: T[]) => messages.filter(m => m.author !== 'auto').at(-1);

/** Buildy asked them something in an interview it's running, and they haven't answered: the team can send a reminder. */
const owesReply = (app: { status: string; withStaff: boolean }, last: { direction: string } | undefined) =>
    app.status === 'interview' && !app.withStaff && last?.direction === 'out';

/** `me`: whose bells to show. */
export async function listApplications(filter: ApplicationFilter, query: string, me: string) {
    const bells = await bellsFor(me);
    // Archived ones are only under Archived, until they write again.
    const shelf = filter === 'archived' ? { archivedAt: { not: null } } : { archivedAt: null };
    const where = { ...shelf, ...(filter === 'review' || filter === 'scheduled' ? { status: filter } : filter === 'decided' ? { status: { in: decidedStatuses } } : {}) };
    const q = normal(query || '');
    // A search looks further back than the list shows (a year of applications).
    const rows = await prisma.explorerApplication.findMany({
        where, orderBy: { updatedAt: 'desc' }, take: q ? 5000 : 300,
        include: { messages: { where: NOT_AUTO, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, direction: true, author: true } } },
    });
    const [gone, talked, links] = await Promise.all([lostIn('application', rows.map(r => r.id)), callTranscripts(rows.filter(canRemindCall)), linksPending('application', rows)]);
    const [counts, archived] = await Promise.all([
        prisma.explorerApplication.groupBy({ by: ['status'], where: { archivedAt: null }, _count: { _all: true } }),
        prisma.explorerApplication.count({ where: { archivedAt: { not: null } } }),
    ]);
    const count = (statuses: string[]) => counts.filter(c => statuses.includes(c.status)).reduce((n, c) => n + c._count._all, 0);
    const people = await prisma.crmPerson.findMany({
        where: { explorerApplicationId: { in: rows.map(r => r.id) } },
        select: { explorerApplicationId: true, profile: true, calls: { where: { status: { not: 'failed' } }, select: { createdAt: true } } },
    });
    const since = new Map(rows.map(r => [r.id, r.callSince]));
    // Which filters hold something waiting for me: a dot beside their count.
    const ringing = bells.applications.size
        ? await prisma.explorerApplication.findMany({ where: { id: { in: [...bells.applications.keys()] }, archivedAt: null }, select: { status: true } }) : [];
    const rings = (statuses: string[]) => ringing.some(r => statuses.includes(r.status));
    const crm = new Map(people.map(p => [p.explorerApplicationId, { score: callScore(p.profile)?.total, transcript: p.calls.some(c => talkedSince(c, since.get(p.explorerApplicationId!))) }]));
    // A search finds them by email and WhatsApp number too (never sent to the list).
    const emails = new Map(rows.map(r => [r.id, r.email + ' ' + r.phone + ' ' + r.phone.replace(/\D/g, '')]));
    return {
        counts: { review: count(['review']), scheduled: count(['scheduled']), decided: count(decidedStatuses), all: counts.reduce((n, c) => n + c._count._all, 0), archived },
        bells: { review: rings(['review']), scheduled: rings(['scheduled']), decided: rings(decidedStatuses), all: ringing.length > 0 },
        applications: rows.map(row => {
            const state = deserialize(row.interview, row.name);
            const facts = summarize(state);
            const profile = profileOf(row);
            const person = crm.get(row.id);
            const after = person?.score ?? null;
            const waits = applicationWaits(row, row.messages[0], gone.get(row.id));
            return { id: row.id, code: row.code, name: row.name, status: row.status, declineCode: row.declineCode, createdAt: row.createdAt, updatedAt: row.updatedAt,
                // Decided after the call (else at review), and decided without a message.
                afterCall: Boolean(row.afterCallAt), decidedQuietly: row.decidedQuietly,
                score: after ?? profile?.score ?? null, fit: after !== null ? fitOfScore(after) : profile?.fit ?? null, scoredAfterCall: after !== null,
                groupInvited: Boolean(row.groupInvitedAt),
                // What the row's menu offers (Staff → Buildy, press and hold).
                withStaff: row.withStaff, owesReply: owesReply(row, row.messages[0]), canRemindCall: canRemindCall(row) && !talked.has(row.id),
                // The call link is still waiting for them to write, or WhatsApp couldn't deliver it.
                linkPending: links.get(row.id) ?? '',
                needsReply: waits && !settled(row.repliedAt, gone.get(row.id)), replied: waits && settled(row.repliedAt, gone.get(row.id)), lastId: row.messages[0]?.id ?? '',
                // Someone on the team is waiting for me here: their name.
                bell: bells.applications.get(row.id) ?? null, canHandBack: canHandBack(row, state), archived: Boolean(row.archivedAt),
                // The call they booked on Calendly, if they have, and whether its transcript is in.
                callStartAt: row.callStartAt, callEndAt: row.callEndAt, callCanceledAt: row.callCanceledAt, transcript: person?.transcript ?? false,
                // "es": staff see a Spanish tag.
                language: row.language,
                summary: [facts.where, facts.venture || facts.work || facts.experience].filter(Boolean).join(' · ') };
        }).filter(row => !q || normal(row.name + ' ' + row.summary + ' ' + row.code + ' ' + (emails.get(row.id) ?? '')).includes(q)).slice(0, 300),
    };
}

/** The group introduction Buildy drafted: Claude's, for an interview Claude ran, else from the applicant's own words. */
const draftIntroduction = (app: { publicBio: string }, state: InterviewState) =>
    state.ai?.introduction ? introductionFrom(state, state.ai.introduction) : introduction(state, app.publicBio);

export async function getApplication(id: string, me: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!app) return null;
    const state = deserialize(app.interview, app.name);
    const { interview: _state, waUserId: _user, buildyCall, buildyReason, buildyVersion: _version, teamNote, buildyProfile: _profile, notifiedAt: _notified,
        intro: _intro, introById, introducedById, afterCallById, repliedAt, repliedById, callReminders, callRemindedAt, alerts: _alerts, callInvitee: _invitee, messages, ...rest } = app;
    const byTeam = decidedStatuses.includes(app.status) && app.decidedBy !== 'buildy';
    const names = await senderNames([app.withStaffById, introById, introducedById, afterCallById, repliedById, app.decidedBy, ...messages.map(m => m.sentById)]);
    const settings = await explorerSettings();
    await prisma.explorerApplication.update({ where: { id }, data: { seenAt: new Date() } });
    const profile = profileOf(app);
    const draft = introStatuses.includes(app.status) ? draftIntroduction(app, state) : '';
    const [actions, crm] = await Promise.all([teamActions('application', id, me), crmForExplorer(id)]);
    const last = lastSaid(messages), gone = lost(messages), waits = applicationWaits(app, last, gone), marked = settled(repliedAt, gone);
    return {
        ...rest,
        messages: messages.map(({ sentById, ...m }) => ({ ...m, sentBy: sentById ? names.get(sentById) || '' : '' })),
        withStaffBy: app.withStaffById ? names.get(app.withStaffById) || '' : '',
        // Who approved or declined after the call.
        afterCallBy: afterCallById ? names.get(afterCallById) || '' : '',
        // Who decided at review ('' when Buildy did).
        decidedByName: names.get(app.decidedBy ?? '') || '',
        needsReply: waits && !marked,
        // Marked as replied: by whom, while their last message still has no answer in the chat.
        replied: waits && marked ? { by: names.get(repliedById ?? '') || '', at: repliedAt } : null,
        // The call link went and no call is booked: a reminder, in either language, and the ones sent so far.
        canRemindCall: canRemindCall(app) && !(await callTranscripts([app])).size,
        linkPending: linkPending(app, messages.filter(m => m.direction === 'out')),
        callReminder: { count: callReminders, at: callRemindedAt, language: app.language === 'es' ? 'es' : 'en', link: settings.callLink,
            en: callReminderText(app.name, settings.callLink, 'en'), es: callReminderText(app.name, settings.callLink, 'es') },
        // Staff can hand an unfinished interview back to Buildy.
        canHandBack: canHandBack(app, state),
        // Buildy's score and notes for the call, shown from the start.
        profile,
        // An interview Claude ran that Claude couldn't score yet: Score again.
        canScore: Boolean(state.ai) && !profile && app.status !== 'awaiting' && !(app.status === 'interview' && !app.withStaff),
        // Buildy's call, and once the team has decided, whether they agreed.
        buildy: !buildyCall ? null : { call: buildyCall, reason: buildyReason, agreed: byTeam ? agrees({ buildyCall, status: app.status, afterCallAt: app.afterCallAt }) : null, note: teamNote },
        learned: summarize(state),
        preferredName: state.applicant.preferredName || '',
        // The introduction Buildy posts in the community group when they join:
        // as the team edited it, else Buildy's draft (a draft while it waits for review).
        introduction: introStatuses.includes(app.status) ? app.intro || draft : '',
        introductionDraft: draft,
        introEditedBy: app.intro ? names.get(introById ?? '') || '' : null,
        // Marked as introduced by staff (null: Buildy posted it).
        introducedBy: introducedById ? names.get(introducedById) || '' : null,
        // Whether the digest bot posts it when they join (its key is set up), or staff copy it into the group.
        botIntroductions: Boolean(process.env.BUILDY_BOT_KEY),
        // Whether the bot posts it on its own when they join (Staff → Buildy → WhatsApp settings).
        autoIntroductions: settings.autoIntroductions,
        // The reminder a stalled interview can get.
        owesReply: owesReply(app, last),
        reminder: reminderText(app.name, state.lastPrompt),
        reminderTemplate: reminderTemplateText(app.name),
        // Team actions: who asked whom to look at this, their answers, and what's waiting for me.
        actions, alerts: flatAlerts(actions),
        windowOpen: windowOpen(app.lastInboundAt),
        // Their call link (name, email and code filled in for Calendly), and whether bookings are read from Calendly.
        callLink: bookingLink(settings.callLink, app),
        calendly: calendlyConfigured(),
        // Their CRM record: the follow-up, email updates, and the day Buildy read in the call to get back to them.
        crm,
    };
}

/**
 * Staff correct the name or email they applied with (a typo on the form), or the
 * language they'd rather speak. Their CRM record follows, and Calendly bookings
 * are matched again by the new email.
 */
export async function editDetails(id: string, adminId: string, input: { name?: string; email?: string; language?: 'en' | 'es' }) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, select: { id: true, code: true, name: true, email: true, language: true } });
    if (!app) return 404 as const;
    const next = { name: input.name?.trim() || app.name, email: input.email?.trim().toLowerCase() || app.email };
    // Once the team sets it (English too), Buildy no longer changes it. The app sends it only when they changed it.
    const language = input.language && input.language !== app.language ? input.language : app.language;
    const fields = [next.name !== app.name && 'name', next.email !== app.email && 'email', language !== app.language && 'language'].filter((f): f is string => Boolean(f));
    if (!fields.length) return 200 as const;
    await prisma.explorerApplication.update({ where: { id }, data: {
        ...(fields.includes('name') && { name: next.name }),
        ...(fields.includes('email') && { email: next.email }),
        ...(fields.includes('language') && { language }),
    } });
    if (next.name !== app.name || next.email !== app.email) await renameFromExplorer(id, app, next);
    if (fields.includes('email')) forgetCalendlyBookings();
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_EDIT', resource: 'explorer:' + app.code, metadata: JSON.stringify({ fields }) } });
    void pingStaff('application', id);
    return 200 as const;
}

/** Taken over in the app, or Buildy stepped back because the team replied from the phone, with the interview unfinished. */
function canHandBack(app: { status: string; withStaff: boolean; decidedBy: string | null; reviewReason: string }, state: ReturnType<typeof deserialize>) {
    return state.phase === 'interview' && (app.status === 'interview' && app.withStaff || app.status === 'review' && !app.decidedBy && /team member replied/.test(app.reviewReason));
}

/**
 * Send a team decision now, or hold it for the applicant's next message and
 * nudge them to reply with the update template. Without `withNudge` it just waits:
 * a "not now" after the call, which they already heard on the call.
 */
async function deliverDecision(decided: Application, body: string, sentById: string | null = null, withNudge = true, decision = true) {
    // It may have waited its turn: how things are now, and not if the decision was changed meanwhile.
    const app = await prisma.explorerApplication.findUnique({ where: { id: decided.id } });
    if (!app || decision && !sameDecision(app, decided)) return { delivery: 'none', error: '' };
    if (windowOpen(app.lastInboundAt)) {
        const result = await say(app, body, 'team', recipient(app), sentById, decision);
        return { delivery: result.delivery, error: result.error || '' };
    }
    await prisma.explorerMessage.create({ data: { applicationId: app.id, direction: 'out', author: 'team', sentById, body, delivery: 'held', decision } });
    if (!withNudge) return { delivery: 'held', error: '' };
    const template = process.env.WHATSAPP_TEMPLATE_UPDATE;
    if (!template) return { delivery: 'held', error: 'Outside WhatsApp’s 24-hour window and no update template is set up. The message goes out when the applicant next writes.' };
    const nudge = await sendTemplate(recipient(app), template, process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en', [app.name.split(/\s+/)[0] || app.name]);
    return { delivery: 'held', error: nudge.delivery === 'sent' ? '' : 'The update template could not be sent: ' + (nudge.error || nudge.delivery) };
}

/**
 * The team's decision at review. "Send call link" (approve) sends the link to
 * book a call, in Buildy's words or as the team rewrote them; `quiet` sends
 * nothing, for when someone already sent it from the phone. Declining sends
 * the reason, at review or after the call (approving after the call is
 * approveAfterCall).
 */
export type Decision = { approve: true; text?: string; quiet?: boolean; from?: Seen } | Decline;
/**
 * The status the admin was looking at when they decided, so a decision
 * someone else just made isn't undone by a page that hasn't caught up. The
 * team can change its mind about someone it declined or said "Not yet" to:
 * any other decision, from the ⋯ menu's Change status. Older apps don't say.
 */
export const SEEN_STATUSES = ['interview', 'review', 'scheduled', 'approved', 'declined', 'not_yet'] as const;
export type Seen = typeof SEEN_STATUSES[number];
const isClosed = (app: Application) => app.status === 'declined' || app.status === 'not_yet';
/**
 * Declining. Before the call, `reason` is the team's note (never sent), and
 * `message` the WhatsApp message they wrote, or `quiet` sends nothing (a
 * screening that stopped early, say). After the call the team picks why from
 * the list (`code`) and may add a note (`reason`, required for "other"); a
 * message goes out only when they write one (they've usually been told on the
 * call), and a follow-up puts a reminder in the CRM. An older app sends only
 * `reason`, which goes to them in Buildy's words, as it did.
 */
export type Decline = { approve: false; reason: string; code?: DeclineCode; message?: string; followUp?: FollowUpInput; quiet?: boolean; from?: Seen };

/** When it was last decided. */
const decidedLast = (app: Application) => Math.max(app.decidedAt?.getTime() ?? 0, app.afterCallAt?.getTime() ?? 0);
const sameDecision = (a: Application, b: Application) => a.status === b.status && decidedLast(a) === decidedLast(b);

/** Waiting for the team at review, or a chat staff took over from Buildy. */
const undecidedWhere = [{ status: 'review' }, { status: 'interview', withStaff: true }];
const undecided = (app: Application) => app.status === 'review' || (app.status === 'interview' && app.withStaff);

/**
 * The call link goes to someone again after a decision: what was decided
 * after the last call goes, and a call that's over (or canceled) makes room
 * for the next one. A call still ahead stays.
 */
function anotherCall(app: Application) {
    const ahead = app.callStartAt && !app.callCanceledAt && (app.callEndAt ?? app.callStartAt) > new Date();
    return {
        afterCallAt: null, afterCallById: null, callReminders: 0, callRemindedAt: null,
        ...(ahead ? {} : { callInvitee: '', callStartAt: null, callEndAt: null, callBookedAt: null, callHost: '', callCanceledAt: null, callSince: new Date() }),
    };
}

type Decided = { status: 200; delivery: { delivery: string; error: string }; followUpError?: string } | { status: 400; error: string } | { status: 404 | 409 };

/** The decision before no longer holds: its message still waiting for them never goes, and its follow-up and any stage staff set in the CRM are cleared. */
async function undoDecision(app: Application, adminId: string) {
    await dropHeldDecision(app);
    const person = await prisma.crmPerson.findUnique({ where: { explorerApplicationId: app.id }, select: { id: true } });
    if (!person) return;
    await clearFollowUp(adminId, person.id, 'changed');
    await stageFromApplication(person.id);
}

/** Decision messages held for their next message (the team's own replies stay). */
const dropHeldDecision = (app: Application) =>
    prisma.explorerMessage.deleteMany({ where: { applicationId: app.id, decision: true, delivery: 'held', createdAt: { lt: new Date() } } });

export async function decide(id: string, adminId: string, decision: Decision, again = false): Promise<Decided> {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return { status: 404 as const };
    if (decision.from && decision.from !== app.status) return { status: 409 as const };
    // Declining after the call: the call was scheduled.
    if (app.status === 'scheduled') return decision.approve ? { status: 409 as const } : declineAfterCall(app, adminId, decision);
    const reopened = Boolean(decision.from) && isClosed(app);
    if (reopened && !decision.approve && app.status === 'declined') return { status: 409 as const };
    if (reopened && !decision.approve && app.afterCallAt) return declineAfterCall(app, adminId, decision);
    // Waiting for the team, or a chat staff took over from Buildy. Anything else was decided already (by someone else, say).
    if (!reopened && !undecided(app)) return { status: 409 as const };
    // A reason from the list and a follow-up are for after the call.
    if (!decision.approve && (decision.code || decision.followUp)) return { status: 400 as const, error: 'Pick a reason from the list after the call.' };
    // An older app: the reason goes to them in Buildy's words, so it needs one.
    const legacy = !decision.approve && decision.message === undefined && !decision.quiet;
    // This app's note is never sent: without a message it has to say so.
    if (legacy && decision.from) return { status: 400 as const, error: 'Write the message first.' };
    if (legacy && decision.reason.trim().length < 3) return { status: 400 as const, error: 'Give the applicant a reason (3–550 characters).' };
    if (!decision.approve && decision.quiet && decision.message !== undefined) return { status: 400 as const, error: 'Send a message, or decline without one.' };
    const settings = await explorerSettings();
    const approving = decision.approve;
    const quiet = Boolean(decision.quiet);
    const edited = decision.approve ? Boolean(decision.text?.trim()) : !legacy && !quiet;
    const reason = approving ? '' : decision.reason.trim();
    const body = quiet ? '' : !decision.approve ? (legacy ? declineText(app.name, reason) : (decision.message ?? '').trim())
        : decision.text?.trim() || callInviteText(app.name, bookingLink(settings.callLink, app));
    // The call link must stay (its name, email and code for Calendly may be taken out).
    const problem = quiet || legacy ? '' : messageProblem(body, approving ? settings.callLink : '');
    if (problem) return { status: 400 as const, error: problem };
    const state = app.interview ? deserialize(app.interview, app.name) : null;
    // Only one decision goes through, however many admins press at once.
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, ...(reopened ? { status: app.status, decidedAt: app.decidedAt, afterCallAt: app.afterCallAt, callInvitee: app.callInvitee, callStartAt: app.callStartAt, callCanceledAt: app.callCanceledAt } : { OR: undecidedWhere }) }, data: {
        status: approving ? 'scheduled' : 'declined', decidedBy: adminId, decidedAt: new Date(), declineReason: reason, declineCode: '', withStaff: false, decidedQuietly: quiet,
        ...(reopened && approving ? anotherCall(app) : {}),
        ...(app.buildyProfile || !state || state.ai ? {} : { buildyProfile: JSON.stringify(fitProfile(state, app.paidInterest)) }),
    } });
    // A call booked at that very moment isn't lost: decided again, with it.
    if (!count && reopened && !again) return decide(id, adminId, decision, true);
    if (!count) return { status: 409 as const };
    const updated = await prisma.explorerApplication.findUniqueOrThrow({ where: { id } });
    if (reopened) await undoDecision(app, adminId);
    const delivery = quiet ? { delivery: 'none', error: '' } : await inTurn(contactKey(updated), () => deliverDecision(updated, body, adminId));
    await prisma.auditLog.create({ data: { userId: adminId, action: approving ? 'EXPLORER_APPROVE' : 'EXPLORER_DECLINE', resource: 'explorer:' + app.code,
        metadata: JSON.stringify({ delivery: delivery.delivery, ...(quiet ? { quiet } : {}), ...(edited ? { edited } : {}), ...(reopened ? { from: app.status } : {}) }) } });
    void pingStaff('application', id);
    if (app.buildyCall) await checkReadiness().catch((err) => console.error('[explorer] score check failed', (err as Error)?.message));
    return { status: 200 as const, delivery };
}

/**
 * Declined after the call: why (from the list; the app now sends "not_fit",
 * the others are "Not yet"), the team's note, and maybe a message and a
 * follow-up. They keep their score, and stay in the CRM.
 */
async function declineAfterCall(app: Application, adminId: string, d: Decline): Promise<Decided> {
    if (d.quiet && d.message !== undefined) return { status: 400 as const, error: 'Send a message, or decline without one.' };
    // A review sheet may still be open when another admin schedules the call.
    // Only the old reason-only request belongs to both stages.
    if (!d.code && (d.message !== undefined || d.quiet !== undefined || d.followUp)) return { status: 409 as const };
    const note = d.reason.trim();
    if (d.code === 'other' && note.length < 3) return { status: 400 as const, error: 'Say why in the note.' };
    if (!d.code && d.from) return { status: 400 as const, error: 'Pick a reason from the list.' };
    if (!d.code && note.length < 3) return { status: 400 as const, error: 'Give the applicant a reason (3–550 characters).' };

    // An older app sends the reason to them, as it did; with a reason from the list, only the message they wrote.
    const body = d.quiet ? '' : d.code ? (d.message ?? '').trim() : declineText(app.name, note);
    const problem = (body ? messageProblem(body) : '') || (d.followUp ? followUpProblem(d.followUp.on) : '');
    if (problem) return { status: 400 as const, error: problem };
    const { count } = await prisma.explorerApplication.updateMany({ where: { id: app.id, status: app.status, decidedAt: app.decidedAt, afterCallAt: app.afterCallAt }, data: {
        status: 'declined', declineReason: note, declineCode: d.code ?? '', afterCallAt: new Date(), afterCallById: adminId,
    } });
    if (!count) return { status: 409 as const };
    const updated = await prisma.explorerApplication.findUniqueOrThrow({ where: { id: app.id } });
    if (app.status === 'not_yet') await undoDecision(app, adminId); else await dropHeldDecision(app);
    const delivery = body ? await inTurn(contactKey(updated), () => deliverDecision(updated, body, adminId, !d.code)) : { delivery: 'none', error: '' };
    // The follow-up lives on their CRM record (made now if the sync hasn't yet).
    const followUp = d.followUp ? await followUpFor(updated, adminId, d.followUp) : null;
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_DECLINE', resource: 'explorer:' + app.code,
        metadata: JSON.stringify({ delivery: delivery.delivery, afterCall: true, ...(d.code ? { code: d.code } : {}), ...(d.quiet ? { quiet: true } : {}), ...(followUp ? { followUp: followUp.ok ? d.followUp!.on : 'failed' } : {}) }) } });
    void pingStaff('application', app.id);
    return { status: 200 as const, delivery, ...(followUp && !followUp.ok ? { followUpError: followUp.error } : {}) };
}

export interface NotYet { code: NotYetCode; note: string; message?: string; quiet?: boolean; followUp?: FollowUpInput; from?: Seen }
const NOT_YET_WORDS: Record<NotYetCode, string> = { moving_later: 'Moving to El Salvador later', event_first: 'Wants to come to an event first', not_paying: 'Not ready to pay yet', other: 'Not yet' };

/**
 * "Not yet": not a fit right now, but could be later. At review, after the
 * call, or for someone declined before. They keep their own tag in the CRM,
 * and Buildy reminds the team to check in on the day chosen. The message is
 * the one the team saw, or none; outside WhatsApp's 24 hours it waits for
 * their next message, without a nudge.
 */
export async function notYet(id: string, adminId: string, d: NotYet) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return { status: 404 as const };
    const changing = Boolean(d.from) && app.status === 'declined';
    if (d.from && d.from !== app.status || !changing && !undecided(app) && app.status !== 'scheduled') return { status: 409 as const };
    const note = d.note.trim();
    if (d.code === 'other' && note.length < 3) return { status: 400 as const, error: 'Say why in the note.' };
    if (d.quiet && d.message !== undefined) return { status: 400 as const, error: 'Send a message, or save it without one.' };
    const body = d.quiet ? '' : (d.message ?? '').trim();
    const problem = (d.quiet ? '' : messageProblem(body)) || (d.followUp ? followUpProblem(d.followUp.on) : '');
    if (problem) return { status: 400 as const, error: problem };
    const afterCall = app.status === 'scheduled' || (changing && Boolean(app.afterCallAt));
    const state = app.interview ? deserialize(app.interview, app.name) : null;
    const now = new Date();
    // Only one decision goes through, however many admins press at once.
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, status: app.status, withStaff: app.withStaff, decidedAt: app.decidedAt, afterCallAt: app.afterCallAt }, data: {
        status: 'not_yet', declineCode: d.code, declineReason: note, withStaff: false,
        ...(afterCall ? { afterCallAt: now, afterCallById: adminId } : { decidedBy: adminId, decidedAt: now, decidedQuietly: Boolean(d.quiet) }),
        ...(app.buildyProfile || !state || state.ai ? {} : { buildyProfile: JSON.stringify(fitProfile(state, app.paidInterest)) }),
    } });
    if (!count) return { status: 409 as const };
    const updated = await prisma.explorerApplication.findUniqueOrThrow({ where: { id } });
    if (changing) await undoDecision(app, adminId); else await dropHeldDecision(app);
    const delivery = body ? await inTurn(contactKey(updated), () => deliverDecision(updated, body, adminId, false)) : { delivery: 'none', error: '' };
    // Any admin may have time that day: everyone is reminded, unless they chose who.
    const followUp = d.followUp ? await followUpFor(updated, adminId, {
        on: d.followUp.on, note: d.followUp.note || (note || NOT_YET_WORDS[d.code]).slice(0, 300), to: d.followUp.to.length ? d.followUp.to : await everyAdmin(),
    }) : null;
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_NOT_YET', resource: 'explorer:' + app.code,
        metadata: JSON.stringify({ delivery: delivery.delivery, code: d.code, ...(afterCall ? { afterCall } : {}), ...(changing ? { from: app.status } : {}), ...(followUp ? { followUp: followUp.ok ? d.followUp!.on : 'failed' } : {}) }) } });
    void pingStaff('application', id);
    if (app.buildyCall) await checkReadiness().catch((err) => console.error('[explorer] score check failed', (err as Error)?.message));
    return { status: 200 as const, delivery, ...(followUp && !followUp.ok ? { followUpError: followUp.error } : {}) };
}

async function followUpFor(decided: Application, adminId: string, input: FollowUpInput) {
    const holds = async () => { const now = await prisma.explorerApplication.findUnique({ where: { id: decided.id } }); return now && (sameDecision(now, decided) ? 'yes' : now.status); };
    // Changed meanwhile: the day to check in went with the decision.
    if (await holds() !== 'yes') return { ok: true, error: '' };
    const person = await personForExplorer(decided.id);
    if (!person) return { ok: false, error: 'Their CRM record isn’t ready yet: set the follow-up from the CRM.' };
    const result = await setFollowUp(adminId, person.id, input);
    const now = await holds();
    if (now === 'approved' || now === 'scheduled') await clearFollowUp(adminId, person.id, 'changed');
    return result.status === 200 ? { ok: true, error: '' } : { ok: false, error: 'error' in result ? result.error : 'The follow-up couldn’t be saved.' };
}

/**
 * After the call: approved, and added to the community group. With the
 * invitation link, in Buildy's words or as the team rewrote them; `quiet`
 * sends nothing, for when the team adds them to the group themselves. With
 * automatic introductions on, Buildy introduces them when they join.
 */
export async function approveAfterCall(id: string, adminId: string, options: { text?: string; quiet?: boolean; from?: Seen; olderApp?: boolean } = {}) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return { status: 404 as const };
    // Declined or "Not yet", then back (ready to pay now): approved after all. An
    // older app says nothing about where from, and only for a decline after the call.
    const reopened = isClosed(app) && (options.from ? true : Boolean(options.olderApp && app.afterCallAt));
    if (options.from && options.from !== app.status || app.status !== 'scheduled' && !reopened) return { status: 409 as const };
    const settings = await explorerSettings();
    const quiet = Boolean(options.quiet);
    if (!quiet && !settings.inviteLink) return { status: 422 as const };
    const body = quiet ? '' : options.text?.trim() || groupInviteText(app.name, settings.inviteLink);
    const problem = quiet ? '' : messageProblem(body, settings.inviteLink);
    if (problem) return { status: 400 as const, error: problem };
    const now = new Date();
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, status: app.status, decidedAt: app.decidedAt, afterCallAt: app.afterCallAt }, data: {
        status: 'approved', groupInvitedAt: now, invitedQuietly: quiet, afterCallAt: now, afterCallById: adminId,
        // Declined or "Not yet" at review: approved with no call link, so both decisions are this one.
        ...(reopened && !app.afterCallAt ? { decidedAt: now, decidedBy: adminId, decidedQuietly: true } : {}),
    } });
    if (!count) return { status: 409 as const };
    const updated = await prisma.explorerApplication.findUniqueOrThrow({ where: { id } });
    // The message and the follow-up the earlier decision left no longer hold.
    if (reopened) await undoDecision(app, adminId); else await dropHeldDecision(app);
    const delivery = quiet ? { delivery: 'none', error: '' } : await inTurn(contactKey(updated), () => deliverDecision(updated, body, adminId));
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_GROUP_INVITE', resource: 'explorer:' + app.code,
        metadata: JSON.stringify({ delivery: delivery.delivery, ...(quiet ? { quiet } : {}), ...(options.text?.trim() && !quiet ? { edited: true } : {}), ...(reopened ? { from: app.status } : {}) }) } });
    void pingStaff('application', id);
    return { status: 200 as const, delivery };
}

/**
 * A nudge for an interview that stalled on the applicant's reply. Within
 * WhatsApp's 24 hours it's a message (Buildy's, or as the team rewrote it);
 * after that, the reminder template Meta approved. It doesn't take the chat
 * over: when they reply, Buildy carries on with the interview.
 */
export async function remind(id: string, adminId: string, text?: string) {
    const found = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!found) return { status: 404 as const };
    // In turn, and as things are by then: they may have answered, or the 24 hours run out, while it waited.
    return inTurn(contactKey(found), async () => {
        const app = await prisma.explorerApplication.findUnique({ where: { id }, include: { messages: { where: NOT_AUTO, orderBy: { createdAt: 'desc' }, take: 1, select: { direction: true } } } });
        if (!app) return { status: 404 as const };
        if (!owesReply(app, app.messages[0])) return { status: 409 as const };
        const state = deserialize(app.interview, app.name);
        const open = windowOpen(app.lastInboundAt);
        const template = process.env.WHATSAPP_TEMPLATE_REMINDER || '';
        if (!open && !template) return { status: 422 as const, error: 'no_template' };
        const body = open ? text?.trim() || reminderText(app.name, state.lastPrompt) : reminderTemplateText(app.name);
        const problem = open ? messageProblem(body) : '';
        if (problem) return { status: 400 as const, error: problem };
        const result = open ? await say(app, body, 'team', recipient(app), adminId)
            : await sayTemplate(app, adminId, template, process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en', [firstWord(app.name)], body);
        await prisma.explorerApplication.update({ where: { id }, data: { reminders: { increment: 1 }, remindedAt: new Date() } });
        await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_REMINDER', resource: 'explorer:' + app.code,
            metadata: JSON.stringify({ delivery: result.delivery, template: !open, ...(open && text?.trim() ? { edited: true } : {}) }) } });
        return { status: 200 as const, delivery: { delivery: result.delivery, error: result.error || '', template: !open } };
    });
}

const firstWord = (name: string) => name.trim().split(/\s+/)[0] || name;

/** A template Meta approved, sent for staff; `body` is its words as the transcript shows them. */
async function sayTemplate(app: Application, adminId: string, template: string, language: string, params: string[], body: string): Promise<SendResult> {
    const sent = await sendTemplate(recipient(app), template, language, params);
    await prisma.explorerMessage.create({ data: { applicationId: app.id, direction: 'out', author: 'team', sentById: adminId, body, waMessageId: sent.id ?? null, delivery: sent.delivery, error: sent.error || '' } });
    await stored(sent.id);
    void pingStaff('application', app.id);
    return sent;
}

/**
 * A nudge to book the call, for someone sent the call link who hasn't. Within
 * WhatsApp's 24 hours it's a message the team can edit; after that, the set
 * text, as the template Meta approved (callReminderText).
 */
export async function remindCall(id: string, adminId: string, language: 'en' | 'es', text?: string, seen?: number) {
    const found = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!found) return { status: 404 as const };
    const { callLink, callReminderTemplate } = await explorerSettings();
    // In turn, and as things are by then: a booking, a transcript or a colleague's reminder may have come in first.
    return inTurn(contactKey(found), async () => {
        const app = await prisma.explorerApplication.findUnique({ where: { id } });
        if (!app) return { status: 404 as const };
        if (!canRemindCall(app) || (await callTranscripts([app])).size) return { status: 409 as const };
        const open = windowOpen(app.lastInboundAt);
        if (!open && !callReminderTemplate) return { status: 422 as const, error: 'no_template' };
        // The team saw a message they could change, and it's too late for one: say so rather than send other words.
        if (!open && text?.trim()) return { status: 409 as const, error: 'window_closed' };
        const body = open && text?.trim() || callReminderText(app.name, callLink, language);
        const problem = messageProblem(body);
        if (problem) return { status: 400 as const, error: problem };
        // Counted before it goes, so two admins (or two taps) can't send the same one.
        const { count } = await prisma.explorerApplication.updateMany({ where: { id, status: 'scheduled', callReminders: seen ?? found.callReminders }, data: { callReminders: { increment: 1 }, callRemindedAt: new Date() } });
        if (!count) return { status: 409 as const, error: 'already_reminded' };
        const templateLanguage = language === 'es' ? process.env.WHATSAPP_TEMPLATE_LANGUAGE_ES || 'es' : process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en';
        const result = open ? await say(app, body, 'team', recipient(app), adminId)
            : await sayTemplate(app, adminId, callReminderTemplate, templateLanguage, [firstWord(app.name), callLink], body);
        // One that didn't go doesn't count as the last reminder.
        if (['failed', 'not_sent'].includes(result.delivery)) await prisma.explorerApplication.update({ where: { id }, data: { callReminders: app.callReminders, callRemindedAt: app.callRemindedAt } });
        await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_CALL_REMINDER', resource: 'explorer:' + app.code,
            metadata: JSON.stringify({ delivery: result.delivery, language, template: !open }) } });
        return { status: 200 as const, delivery: { delivery: result.delivery, error: result.error || '', template: !open } };
    });
}

/**
 * "Mark as replied": answered some other way, or needing no answer. Out of
 * "Needs reply" for the whole team until they write again, or until it's
 * moved back. Nothing is sent. `seen`: the last message the admin was looking
 * at, so one that arrived since isn't marked with it.
 */
export async function markReplied(id: string, adminId: string, replied: boolean, seen?: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!app) return 404 as const;
    const last = app.messages.at(-1), at = app.messages.findIndex(m => m.id === seen);
    // The phone may have answered by itself after what they saw.
    const read = at >= 0 && app.messages.slice(at + 1).every(m => m.author === 'auto');
    if (replied && !(read && applicationWaits(app, lastSaid(app.messages), lost(app.messages)))) return 409 as const;
    // Not if they wrote again meanwhile: that message hasn't been read.
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, ...(replied ? { messages: { none: newerThan(last!) } } : {}) }, data: replied ? { repliedAt: new Date(), repliedById: adminId } : { repliedAt: null, repliedById: null } });
    if (!count) return 409 as const;
    await prisma.auditLog.create({ data: { userId: adminId, action: replied ? 'EXPLORER_REPLIED' : 'EXPLORER_NEEDS_REPLY', resource: 'explorer:' + app.code } });
    void pingStaff('application', id);
    return 200 as const;
}

// ─── Buildy's follow-ups ─────────────────────────────────────────────────────

/**
 * Interviews Buildy is running where its question has gone unanswered get a
 * follow-up when one is due (followUpDue: at most two, within WhatsApp's 24
 * hours, never at night), as an ordinary message. When they reply, Buildy
 * carries on with the interview. None once someone on the team has written to
 * them: the conversation is theirs (a reminder the team sent doesn't count).
 */
export async function sendDueFollowUps(now = new Date()): Promise<number> {
    const { followUps } = await explorerSettings();
    if (!followUps || !whatsappReady()) return 0;
    const rows = await prisma.explorerApplication.findMany({
        where: { status: 'interview', withStaff: false, teamSpokeAt: null, archivedAt: null, lastInboundAt: { gt: new Date(now.getTime() - WINDOW_MS) } },
        select: { id: true, waId: true, waUserId: true }, orderBy: { lastInboundAt: 'asc' }, take: 500,
    });
    let sent = 0;
    // In turn with the person's own messages: if they're answering right now, theirs goes first.
    for (const row of rows) if (await inTurn(contactKey(row), () => followUp(row.id, now))) sent++;
    return sent;
}

async function followUp(id: string, now: Date): Promise<boolean> {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, include: { messages: { where: NOT_AUTO, orderBy: { createdAt: 'desc' }, take: 1, select: { direction: true, createdAt: true } } } });
    const last = app?.messages[0];
    // What they were asked never reached them: the team has it, in Needs reply.
    if ((await lostIn('application', [id])).size) return false;
    if (!app || !last || app.archivedAt || app.teamSpokeAt || !owesReply(app, last)) return false;
    // They're answering Buildy about the Media Engine now: a question here would mix the two up.
    if (await mediaLeadFor(app, app)) return false;
    const which = followUpDue({ now, lastInboundAt: app.lastInboundAt, lastOutAt: last.createdAt, remindedAt: app.remindedAt, windowMs: WINDOW_MS });
    if (!which) return false;
    // Claimed before it goes, so it can't go twice.
    const claimed = await prisma.explorerApplication.updateMany({ where: { id, remindedAt: app.remindedAt }, data: { reminders: { increment: 1 }, remindedAt: now } });
    if (!claimed.count) return false;
    const result = await say(app, followUpText(deserialize(app.interview, app.name), which));
    await prisma.auditLog.create({ data: { action: 'EXPLORER_FOLLOW_UP', resource: 'explorer:' + app.code, metadata: JSON.stringify({ which, delivery: result.delivery }) } });
    return result.delivery === 'sent';
}

/** The calls applicants book with the call link, read from Calendly (services/calendly.ts). */
export function startExplorerCalendly() {
    startCalendlySync(async () => (await explorerSettings()).callLink);
}

let followingUp = false;
/** Every five minutes. */
export function startExplorerFollowUps() {
    const tick = async () => {
        if (followingUp) return;
        followingUp = true;
        try {
            const sent = await sendDueFollowUps();
            if (sent) console.log(`[Explorer] Buildy followed up on ${sent} unfinished interview${sent === 1 ? '' : 's'}`);
        } catch (err) {
            console.error('[Explorer] Follow-ups failed:', (err as Error)?.message?.slice(0, 200));
        } finally {
            followingUp = false;
        }
    };
    setInterval(() => { void tick(); }, 5 * 60_000).unref();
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
        const result = await deliverDecision(current, text, adminId, true, false);
        await prisma.explorerApplication.update({ where: { id }, data: { seenAt: new Date(), ...(result.delivery === 'failed' ? {} : { teamSpokeAt: new Date() }) } });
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

/**
 * Hand the chat back: Buildy reads what they and the team wrote. A question
 * nobody answered is answered now, with the interview's next question; when
 * there's none it sends nothing, and carries on when they next write
 * (handBackChat, buildyInbox.service.ts, does the same for an enquiry).
 */
export async function handBack(id: string, adminId: string) {
    const found = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!found) return { status: 404 as const };
    const settings = await explorerSettings();
    return inTurn(contactKey(found), async () => {
        const app = await prisma.explorerApplication.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
        if (!app) return { status: 404 as const };
        const state = deserialize(app.interview, app.name);
        if (!canHandBack(app, state)) return { status: 409 as const };
        let outcome: HandBackOutcome = windowOpen(app.lastInboundAt) ? 'waits' : 'late', about = '', question = '', reply = '';
        if (outcome === 'waits' && settings.interviewAI && claudeReady()) {
            const messages = app.messages.filter(m => m.delivery !== 'held');
            const asks = messages.filter(m => m.author === 'buildy' && m.body.toLowerCase().includes(plainQuestion(state.lastPrompt)));
            const read = await claudeHandBack(contactKey(app), chatTranscript(messages), {
                name: state.applicant.preferredName || app.name, staff: staffFirstName(messages, await senderNames(messages.map(m => m.sentById))), settled: settled(app.repliedAt, lost(messages)),
                // Only a question that reached them.
                interviewQuestion: asks.length && asks.every(undelivered) ? '' : state.lastPrompt.trim(), notes: settings.buildyNotes, links: [settings.callLink],
            });
            if (!read) return { status: 503 as const };
            about = read.about; question = read.question;
            outcome = read.open === 'team' ? 'cannot' : read.open === 'answer' ? 'answered' : 'nothing';
            if (outcome === 'answered') reply = againLine(read.language, state.applicant.preferredName || firstWord(app.name)) + read.reply;
        }
        const back = (withStaff: boolean, delivery = '') => ({ status: 200 as const, handedBack: { withStaff, outcome, delivery, about, question } satisfies HandedBack });
        if (outcome === 'cannot') return back(true);
        if (reply) { state.lastPrompt = lastQuestion(reply) || state.lastPrompt; delete state.back; } else state.back = true;
        const { count } = await prisma.explorerApplication.updateMany({ where: { id, status: app.status, withStaff: app.withStaff, decidedBy: null }, data: {
            status: 'interview', withStaff: false, withStaffById: null, reviewReason: '', repliedAt: null, repliedById: null, interview: serialize(state),
        } });
        if (!count) return { status: 409 as const };
        const delivery = reply ? (await say(app, reply)).delivery : '';
        void pingStaff('application', id);
        await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_HAND_BACK', resource: 'explorer:' + app.code, metadata: JSON.stringify({ outcome }) } });
        return back(false, delivery);
    });
}

// ─── The group introduction ──────────────────────────────────────────────────
//
// Buildy drafts it from the interview; the team can rewrite it for the person.
// When they join Builders in El Salvador, the digest bot (the only Buildy in
// that group) asks for it by their number and posts it, with a mention
// (buildyBot.routes.ts). "Post it now" is for someone who joined from another
// number: the bot posts it on its next look.

const introStatuses = ['review', 'scheduled', 'approved'];

/** The team's own introduction for this person ('' goes back to Buildy's draft). */
export async function saveIntroduction(id: string, adminId: string, text: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return 404 as const;
    if (!introStatuses.includes(app.status) || app.introducedAt) return 409 as const;
    await prisma.explorerApplication.update({ where: { id }, data: { intro: text.trim(), introById: text.trim() ? adminId : null } });
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_INTRO_EDIT', resource: 'explorer:' + app.code, metadata: JSON.stringify({ draft: !text.trim() }) } });
    return 200 as const;
}

/** "Post it now": they're in the group, but the bot didn't recognise them. It posts on its next look. */
export async function requestIntroduction(id: string, adminId: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return 404 as const;
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, status: 'approved', groupInvitedAt: { not: null }, introducedAt: null }, data: { introRequestedAt: new Date() } });
    if (!count) return 409 as const;
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_INTRO_REQUEST', resource: 'explorer:' + app.code } });
    void pingStaff('application', id);
    return 200 as const;
}

/** What the bot posts: the introduction, and who it's about (their first name, as "@Name" in it, and their number). */
function forTheBot(app: Application) {
    const state = deserialize(app.interview, app.name);
    return {
        id: app.id,
        first: state.applicant.preferredName || app.name.trim().split(/\s+/)[0] || app.name,
        number: digits(app.waId || app.phone),
        text: app.intro || draftIntroduction(app, state),
    };
}

const awaitingIntroduction = { status: 'approved', groupInvitedAt: { not: null }, introducedAt: null };

/**
 * Someone joined the community group: their introduction, if they're an
 * Explorer the team approved who hasn't been introduced, and automatic
 * introductions are on.
 */
export async function introductionFor(number: string) {
    const wanted = digits(number);
    if (wanted.length < 8 || !(await explorerSettings()).autoIntroductions) return null;
    const rows = await prisma.explorerApplication.findMany({ where: awaitingIntroduction, orderBy: { groupInvitedAt: 'desc' }, take: 500 });
    const app = rows.find(r => digits(r.phone) === wanted || digits(r.waId) === wanted);
    return app ? forTheBot(app) : null;
}

/** Introductions the team asked to post now. */
export async function requestedIntroductions() {
    const rows = await prisma.explorerApplication.findMany({ where: { ...awaitingIntroduction, introRequestedAt: { not: null } }, orderBy: { introRequestedAt: 'asc' }, take: 20 });
    return rows.map(forTheBot);
}

/** Introduced in the group by hand: Buildy won't post it. */
export async function markIntroducedByTeam(id: string, adminId: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, select: { code: true } });
    if (!app) return 404 as const;
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, status: 'approved', introducedAt: null }, data: {
        introducedAt: new Date(), introducedById: adminId, introRequestedAt: null,
    } });
    if (!count) return 409 as const;
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_INTRO_MARKED', resource: 'explorer:' + app.code } });
    void pingStaff('application', id);
    return 200 as const;
}

/** The bot posted it. */
export async function markIntroduced(id: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, select: { code: true } });
    if (!app) return 404 as const;
    const { count } = await prisma.explorerApplication.updateMany({ where: { id, introducedAt: null }, data: { introducedAt: new Date() } });
    if (!count) return 409 as const;
    await prisma.auditLog.create({ data: { action: 'EXPLORER_INTRODUCED', resource: 'explorer:' + app.code } });
    void pingStaff('application', id);
    return 200 as const;
}

// ─── Scoring again ───────────────────────────────────────────────────────────

/** An interview Claude ran that Claude couldn't score when it ended: try again. */
export async function scoreAgain(id: string, adminId: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id } });
    if (!app) return 404 as const;
    const state = deserialize(app.interview, app.name);
    if (!state.ai || app.buildyProfile || app.status === 'awaiting' || (app.status === 'interview' && !app.withStaff)) return 409 as const;
    const answer = await claudeProfile(contactKey(app), await transcript(app.id), app.name);
    if (!answer) return 503 as const;
    if (answer.introduction.trim()) state.ai.introduction = answer.introduction.trim();
    // The score and notes only: Buildy's call stays as it was, so its agreement score isn't skewed by hindsight.
    await prisma.explorerApplication.update({ where: { id }, data: { buildyProfile: JSON.stringify(claudeFitProfile(answer)), interview: serialize(state) } });
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_SCORE_AGAIN', resource: 'explorer:' + app.code } });
    return 200 as const;
}

// ─── The row menu: archive and delete ────────────────────────────────────────

/** Out of the lists (Archived) until they write again, or back in them. */
export async function archiveApplication(id: string, adminId: string, archived: boolean) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, select: { code: true } });
    if (!app) return 404 as const;
    await prisma.explorerApplication.update({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
    await prisma.auditLog.create({ data: { userId: adminId, action: archived ? 'EXPLORER_ARCHIVE' : 'EXPLORER_UNARCHIVE', resource: 'explorer:' + app.code } });
    void pingStaff('application', id);
    return 200 as const;
}

/**
 * Deleted for good (tests and spam): the application, its interview, the
 * WhatsApp chat they signed up in, and the notifications about it. A decision
 * leaves Buildy's score with it.
 */
export async function deleteApplication(id: string, adminId: string) {
    const app = await prisma.explorerApplication.findUnique({ where: { id }, select: { code: true, buildyCall: true } });
    if (!app) return 404 as const;
    const chats = await prisma.buildyChat.findMany({ where: { desk: { contains: id } }, select: { id: true, desk: true } });
    const signedUpIn = chats.filter(c => readDesk(c.desk)?.applicationId === id).map(c => c.id);
    const links = ['/admin/buildy/explorer/' + id, ...signedUpIn.map(c => '/admin/buildy/inbox/' + c)];
    await prisma.$transaction([
        prisma.notification.deleteMany({ where: { OR: links.map(link => ({ data: { contains: '"' + link + '"' } })) } }),
        prisma.buildyChat.deleteMany({ where: { id: { in: signedUpIn } } }),
        prisma.explorerApplication.delete({ where: { id } }),
    ]);
    await prisma.auditLog.create({ data: { userId: adminId, action: 'EXPLORER_DELETE', resource: 'explorer:' + app.code, metadata: JSON.stringify({ chats: signedUpIn.length }) } });
    void pingStaff('application', id);
    if (app.buildyCall) await checkReadiness().catch((err) => console.error('[explorer] score check failed', (err as Error)?.message));
    return 200 as const;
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
