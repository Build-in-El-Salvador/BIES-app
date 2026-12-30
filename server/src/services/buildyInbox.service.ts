// Staff → Buildy → Inbox: every WhatsApp chat on the BIES number, read and
// answered from the app. Explorer applicants' chats live with their
// applications (explorer.service.ts); everyone else's (general enquiries) is
// a BuildyChat here.
//
// With the enquiry menu switched on (WhatsApp settings), Buildy greets a new
// conversation with WhatsApp's tappable menu and answers from it
// (buildyDesk.ts); with Claude switched on too, typed messages get an answer
// Claude writes (buildyClaude.ts). Buildy answers until it hands the chat to
// the team, or staff take it over:
// by replying from the app or the phone, or with Hand off to staff. Hand back
// to Buildy returns it. With the menu off, Buildy never answers an enquiry.
// While Buildy works on an answer, they see "typing…" (whatsappCloud.ts).
//
// WhatsApp only takes free-form replies within 24 hours of the person's last
// message. An enquiry older than that is answered from the phone, where the
// WhatsApp Business app has no such limit.

import type { BuildyChat } from '@prisma/client';
import prisma from '../lib/prisma';
import { createNotification } from './notification.service';
import { pingStaff, senderNames } from './staffTeam.service';
import { bellsFor, flatAlerts, teamActions } from './teamActions.service';
import { ASKED_FOR_PERSON, normal } from './explorerInterview';
import { deskTurn, readDesk, newDesk, storedBody, listParts, isRoutine, isTap, wantsDesk, hiLine, againLine, firstName, choiceId, type DeskOptions, type DeskResult, type DeskState, type Lang, type Reply, type SignUpDetails, type TeamTopic } from './buildyDesk';
import { claudeReady, claudeDeskAnswer, claudeHandBack, deskReplyText, type DeskAnswer, type Turn } from './buildyClaude';
import { sendText, sendMenu, sendButtons, startTyping, voiceTranscript, type Echo, type Inbound, type SendResult, takeFailure, undelivered } from './whatsappCloud';

export const WINDOW_MS = 23.5 * 60 * 60 * 1000; // a margin inside WhatsApp's 24 hours
/** At most one "new message" notification per chat in this time. */
const NOTIFY_EVERY_MS = 60 * 60 * 1000;
/** A conversation is new after this long with no messages either way (WhatsApp's own rule for greeting messages). */
const NEW_CONVERSATION_MS = 14 * 864e5;
/** Buildy's chat counts as live while its last message is this recent. */
const LIVE_MS = 10 * 60 * 1000;
/** The later of when they last wrote, as stored, and a message that just came in: WhatsApp may deliver an older one late, and the 24 hours run from the latest. */
export const latest = (stored: Date | null | undefined, at: Date) => (stored && stored > at ? stored : at);
/** Sent the call link, and no call booked: the team can remind them to book. */
export const canRemindCall = (app: { status: string; callStartAt: Date | null; callCanceledAt: Date | null }) =>
    app.status === 'scheduled' && !(app.callStartAt && !app.callCanceledAt);
/** Buildy can go on with a media lead's unfinished screening, which the team has (mediaLeads.service.ts). */
export function canHandBackLead(lead: { interview: string; status: string; withStaff: boolean; reviewReason: string; decidedAt: Date | null }) {
    const phase = (() => { try { return (JSON.parse(lead.interview) as { phase?: string }).phase; } catch { return ''; } })();
    return phase === 'interview' && !lead.decidedAt && ((lead.status === 'screening' && lead.withStaff) || (lead.status === 'review' && lead.reviewReason !== 'finished'));
}
/**
 * Which of these applicants have had their call already: a transcript is in
 * since the call link last went, even one Buildy hasn't read (or couldn't).
 */
export async function callTranscripts(apps: { id: string; callSince: Date | null }[]): Promise<Set<string>> {
    const people = apps.length ? await prisma.crmPerson.findMany({ where: { explorerApplicationId: { in: apps.map(a => a.id) }, calls: { some: {} } }, select: { explorerApplicationId: true, calls: { select: { createdAt: true } } } }) : [];
    const since = new Map(apps.map(a => [a.id, a.callSince]));
    return new Set(people.filter(p => p.calls.some(c => { const from = since.get(p.explorerApplicationId!); return !from || c.createdAt >= from; })).map(p => p.explorerApplicationId!));
}
/** The same for media leads: a transcript is on their CRM record since the call link last went. */
export async function leadTranscripts(leads: { id: string; crmPersonId: string | null; decidedAt: Date | null }[]): Promise<Set<string>> {
    const people = leads.flatMap(l => l.crmPersonId ?? []);
    const calls = people.length ? await prisma.crmCall.findMany({ where: { personId: { in: people } }, select: { personId: true, createdAt: true } }) : [];
    return new Set(leads.filter(l => calls.some(c => c.personId === l.crmPersonId && (!l.decidedAt || c.createdAt >= l.decidedAt))).map(l => l.id));
}
/** What became of a call link that hasn't reached them: waiting for their next message, or refused by WhatsApp. '' when it has. */
export type LinkPending = '' | 'held' | 'failed';
type LinkMessage = { decision: boolean; delivery: string; body: string; createdAt: Date };
/** The link is there once a message with it got through: the decision's own, or one after it (a reminder, or the team's). */
export function linkPending(row: { status: string; callStartAt: Date | null; callCanceledAt: Date | null; decidedAt: Date | null }, messages: LinkMessage[]): LinkPending {
    if (!canRemindCall(row) || !row.decidedAt) return '';
    const since = messages.filter(m => m.createdAt >= row.decidedAt!), sent = since.find(m => m.decision);
    if (!sent || sent.delivery !== 'held' && !undelivered(sent)) return '';
    const link = /https?:\/\/[^\s?]+/.exec(sent.body)?.[0];
    if (link && since.some(m => m.delivery && m.delivery !== 'held' && !undelivered(m) && m.body.includes(link))) return '';
    return sent.delivery === 'held' ? 'held' : 'failed';
}
/** The same for a list, by id (few have one, so only those are read). */
export async function linksPending(kind: 'application' | 'lead', rows: ({ id: string } & Parameters<typeof linkPending>[0])[]): Promise<Map<string, LinkPending>> {
    const ids = rows.filter(r => canRemindCall(r) && r.decidedAt).map(r => r.id), out = new Map<string, LinkPending>();
    const stuck = { decision: true, delivery: { in: ['held', 'failed', 'not_sent'] } }, order = { orderBy: { createdAt: 'asc' as const } };
    const byChat = new Map<string, LinkMessage[]>();
    const add = (id: string, m: LinkMessage) => byChat.set(id, [...(byChat.get(id) ?? []), m]);
    if (kind === 'lead') {
        const found = [...new Set((await prisma.mediaLeadMessage.findMany({ where: { leadId: { in: ids }, ...stuck }, select: { leadId: true } })).map(m => m.leadId))];
        if (found.length) for (const m of await prisma.mediaLeadMessage.findMany({ where: { leadId: { in: found }, direction: 'out' }, ...order })) add(m.leadId, m);
    } else {
        const found = [...new Set((await prisma.explorerMessage.findMany({ where: { applicationId: { in: ids }, ...stuck }, select: { applicationId: true } })).map(m => m.applicationId))];
        if (found.length) for (const m of await prisma.explorerMessage.findMany({ where: { applicationId: { in: found }, direction: 'out' }, ...order })) add(m.applicationId, m);
    }
    for (const row of rows) { const state = linkPending(row, byChat.get(row.id) ?? []); if (state) out.set(row.id, state); }
    return out;
}
/** Messages that got to the other side, or that they wrote (`delivery` is '' then). */
export const REACHED = { delivery: { notIn: ['held', 'failed', 'not_sent'] } };
/** Without the WhatsApp Business app's own greeting and away messages: they answer nobody. */
export const NOT_AUTO = { author: { not: 'auto' } };
/**
 * An applicant's chat needs the team: they wrote last and Buildy isn't the
 * one answering, or they asked for a person and only Buildy has said so since.
 * Or a message to them never got there (`gone`: lost). `last` leaves out
 * automatic ones.
 */
export const applicationWaits = (app: { status: string; withStaff: boolean; reviewReason: string }, last: { direction: string; author: string } | undefined, gone: unknown) =>
    app.status !== 'awaiting' && (Boolean(gone) || !(app.status === 'interview' && !app.withStaff) && last?.direction === 'in'
        || app.status === 'review' && app.reviewReason.startsWith(ASKED_FOR_PERSON) && last?.author === 'buildy');
/**
 * A media lead's chat needs the team: they wrote last and Buildy isn't the one
 * answering, or they asked for a person and only Buildy has said so since. Or
 * a message to them never got there (`gone`: lost). `last` leaves out automatic ones.
 */
export const leadWaits = (lead: { status: string; withStaff: boolean; reviewReason: string }, last: { direction: string; author: string } | undefined, gone: unknown) =>
    lead.status !== 'awaiting' && (Boolean(gone) || !(lead.status === 'screening' && !lead.withStaff) && last?.direction === 'in'
        || lead.status === 'review' && lead.reviewReason === 'asked' && last?.author === 'buildy');
export const windowOpen = (lastInboundAt: Date | null | undefined) => Boolean(lastInboundAt && Date.now() - lastInboundAt.getTime() < WINDOW_MS);

// Each webhook is handled as it arrives, so two quick messages from one
// person would otherwise run side by side and one answer could be lost. Work
// for the same person (their messages, the team's echoes to them, a decision
// or a staff reply going out) waits its turn; different people don't wait
// for each other.
const queues = new Map<string, Promise<unknown>>();
export function inTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
    const run = (queues.get(key) ?? Promise.resolve()).then(task, task);
    const tail = run.catch(() => {});
    queues.set(key, tail);
    void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return run;
}
/**
 * A message the team rewrote before it goes: what's wrong with it, or ''.
 * The link it carries (the call booking, the group invitation) must stay in it.
 */
export function messageProblem(text: string, link = ''): string {
    const body = text.trim();
    if (!body) return 'Write the message first.';
    if (body.length > 4096) return 'WhatsApp messages can be up to 4,096 characters.';
    if (link && !body.includes(link)) return 'Keep the link in the message: ' + link;
    return '';
}

export const contactKey = (c: { waId?: string | null; waUserId?: string | null; id: string }) => c.waId || c.waUserId || c.id;

/** Admins who switched on live alerts: someone just started talking to Buildy. */
export async function alertWatchers(name: string, kind: 'enquiry' | 'interview' | 'media', link: string) {
    const watchers = await prisma.userSettings.findMany({ where: { notifyBuildyLive: true, user: { isAdmin: true } }, select: { userId: true } });
    const who = name || 'Someone';
    const body = kind === 'media' ? who + ' started the Media Engine screening with Buildy. Tap to watch.' : kind === 'interview' ? who + ' started the Explorer interview with Buildy. Tap to watch.' : who + ' started chatting with Buildy. Tap to watch.';
    for (const w of watchers) {
        await createNotification({ userId: w.userId, type: 'SYSTEM', title: 'Live on WhatsApp', body, data: { link } }).catch(() => {});
    }
}

export async function liveAlerts(userId: string): Promise<boolean> {
    const row = await prisma.userSettings.findUnique({ where: { userId }, select: { notifyBuildyLive: true } });
    return Boolean(row?.notifyBuildyLive);
}

export async function setLiveAlerts(userId: string, on: boolean): Promise<boolean> {
    await prisma.userSettings.upsert({ where: { userId }, create: { userId, notifyBuildyLive: on }, update: { notifyBuildyLive: on } });
    return on;
}

type Sender = { waId?: string | null; waUserId?: string | null };
export async function findChat(sender: Sender) {
    const who = [sender.waUserId ? { waUserId: sender.waUserId } : null, sender.waId ? { waId: sender.waId } : null].filter(Boolean) as object[];
    if (!who.length) return null;
    return prisma.buildyChat.findFirst({ where: { OR: who }, orderBy: { lastMessageAt: 'desc' } });
}

async function admins() {
    return prisma.user.findMany({ where: { isAdmin: true }, select: { id: true } });
}

/** Tell admins about a new message, at most once an hour per chat, without its text. */
export async function notifyNewMessage(name: string, link: string, notifiedAt: Date | null, mark: (at: Date) => Promise<unknown>) {
    if (notifiedAt && Date.now() - notifiedAt.getTime() < NOTIFY_EVERY_MS) return;
    await mark(new Date());
    for (const admin of await admins()) {
        await createNotification({ userId: admin.id, type: 'SYSTEM', title: 'New WhatsApp message', body: (name || 'Someone') + ' wrote to the BIES WhatsApp number.', data: { link } }).catch(() => {});
    }
}

/** A new message in an enquiry the team has: at most one notification an hour. */
export function notifyEnquiry(chat: BuildyChat) {
    return notifyNewMessage(chat.name, '/admin/buildy/inbox/' + chat.id, chat.notifiedAt,
        (at) => prisma.buildyChat.update({ where: { id: chat.id }, data: { notifiedAt: at } }));
}

/**
 * A message from someone who isn't an Explorer applicant: into their chat.
 * `text` is what Buildy reads (a voice note's transcript); `fresh` says it
 * starts a new conversation. When `buildyAnswers` says Buildy will answer,
 * they see "typing…" while it does, from before any wait for a transcript.
 */
export async function recordEnquiry(inbound: Inbound, buildyAnswers?: (chat: BuildyChat, fresh: boolean) => boolean) {
    const current = await findChat(inbound);
    // That one became a media lead, and stays with it: this is a new enquiry.
    const found = current?.mediaLeadId ? null : current;
    const fresh = !found || Date.now() - found.lastMessageAt.getTime() > NEW_CONVERSATION_MS;
    const chat = found
        ? await prisma.buildyChat.update({ where: { id: found.id }, data: {
            lastInboundAt: latest(found.lastInboundAt, inbound.at), lastMessageAt: new Date(), name: inbound.name || found.name,
            waUserId: found.waUserId ?? inbound.waUserId, waId: found.waId ?? inbound.waId, archivedAt: null,
        } })
        : await prisma.buildyChat.create({ data: { waUserId: inbound.waUserId ?? current?.waUserId, waId: inbound.waId ?? current?.waId, name: inbound.name || current?.name || '', lastInboundAt: latest(current?.lastInboundAt, inbound.at), lastMessageAt: new Date() } });
    if (buildyAnswers?.(chat, fresh)) startTyping({ waId: chat.waId, waUserId: chat.waUserId }, inbound.id);
    // Stored before a voice note's transcript is in, so the team sees it's there.
    const message = await prisma.buildyChatMessage.create({ data: { chatId: chat.id, direction: 'in', author: 'contact', body: inbound.text || '[' + (inbound.type || 'message') + ']', waMessageId: inbound.id } });
    await prisma.buildyChat.update({ where: { id: chat.id }, data: { repliedAt: null, repliedById: null } });
    void pingStaff('enquiry', chat.id);
    let text = inbound.text;
    if (inbound.type === 'audio') {
        text = await voiceTranscript(inbound.id);
        await prisma.buildyChatMessage.update({ where: { id: message.id }, data: { body: text ? '🎤 ' + text : '🎤 [voice note, no transcript]' } });
        void pingStaff('enquiry', chat.id);
    }
    return { chat, text, fresh };
}

/** What Buildy sent someone who isn't an applicant: kept in their chat. */
export async function recordBuildyNote(chatId: string, body: string, result: SendResult) {
    const data = { chatId, direction: 'out', author: 'buildy', body, waMessageId: result.id ?? null, delivery: result.delivery, error: result.error || '' };
    // Its echo may have been recorded first; this record wins.
    if (result.id) await prisma.buildyChatMessage.upsert({ where: { waMessageId: result.id }, create: data, update: { author: 'buildy', body } });
    else await prisma.buildyChatMessage.create({ data });
    await stored(result.id);
    await prisma.buildyChat.update({ where: { id: chatId }, data: { lastMessageAt: new Date() } });
    void pingStaff('enquiry', chatId);
}

/** Send one of Buildy's replies: a text, a list (the menu, or the team's topics), or a question with buttons. */
async function deskSay(chat: BuildyChat, reply: Reply) {
    const to = { waId: chat.waId, waUserId: chat.waUserId };
    const list = listParts(reply);
    const result = reply.kind === 'menu' || reply.kind === 'list' ? await sendMenu(to, reply.body, list.button, list.section, list.rows)
        : reply.kind === 'buttons' ? await sendButtons(to, reply.body, reply.options || [])
        : await sendText(to, reply.body);
    await recordBuildyNote(chat.id, storedBody(reply), result);
    return result;
}

export interface DeskSettings {
    enquiryMenu: boolean; notifyAdmins: boolean; partnerCallLink: string; partnerCallWith: string; deskAI?: boolean; buildyNotes?: string;
    /** Who Explorers have their call with, and whether Claude runs interviews (so they can be in Spanish). */
    callWith?: string; interviewAI?: boolean;
}

/** Someone finished signing up for Explorer in the chat: make the application and start the interview. Returns its id. */
export type SignUp = (chat: BuildyChat, details: SignUpDetails, lang: Lang) => Promise<string | null>;
/** A business that wants media or advertising, once Buildy has asked what about: it becomes a media lead, and the team is told. */
export type ToLead = (chat: BuildyChat) => Promise<unknown>;

const deskOptions = (settings: DeskSettings): DeskOptions => ({
    partnerLink: settings.partnerCallLink, partnerWith: settings.partnerCallWith, callWith: settings.callWith,
    spanishInterview: Boolean(settings.interviewAI && claudeReady()),
});

/** Buildy answers an enquiry with the menu on, in a new conversation or one that's still Buildy's. */
export const buildyAnswers = (chat: BuildyChat, fresh: boolean, settings: Pick<DeskSettings, 'enquiryMenu'>) =>
    settings.enquiryMenu && (fresh || !chat.withStaff);

/** Buildy's turn in an enquiry. False when the team has the chat. */
export async function answerEnquiry(chat: BuildyChat, inbound: Inbound, text: string, fresh: boolean, settings: DeskSettings, signUp?: SignUp, toLead?: ToLead): Promise<boolean> {
    if (!buildyAnswers(chat, fresh, settings)) return false;
    const prev = fresh ? null : readDesk(chat.desk);
    const number = chat.waId || inbound.waId || '';
    // Typed questions go to Claude when it's on; taps, greetings, thanks and
    // the answers to Buildy's set questions (signing up, talking to the team)
    // keep the set answers.
    const result = (settings.deskAI && claudeReady() && text.trim() && !isTap(inbound.choice) && !isRoutine(text, !prev) && !wantsDesk(prev, text)
        ? await claudeDesk(chat, prev, settings, number) : null)
        ?? deskTurn(prev, { text, choice: inbound.choice, name: chat.name, number, voice: inbound.type === 'audio' }, deskOptions(settings));
    // The team handed the chat back and Buildy has said nothing since: it says it's back, once.
    if (prev?.back) {
        delete result.state.back;
        if (result.replies[0]) result.replies[0] = await sayAgain(chat, result.state.lang, result.replies[0]);
    }
    const lead = result.state.topic && (result.handOff === 'partner' || result.state.step === 'company' || result.state.step === 'idea');
    // Not if someone on the team took the chat while Buildy was thinking.
    const { count } = await prisma.buildyChat.updateMany({ where: { id: chat.id, withStaff: chat.withStaff, withStaffById: chat.withStaffById }, data: {
        desk: JSON.stringify(result.state), withStaff: Boolean(result.handOff), withStaffById: null,
        ...(lead ? { topic: result.state.topic } : {}),
        // The team's notification below stands for this message too.
        ...(result.handOff && settings.notifyAdmins ? { notifiedAt: new Date() } : {}),
    } });
    if (!count) return false;
    const updated = await prisma.buildyChat.findUniqueOrThrow({ where: { id: chat.id } });
    for (const reply of result.replies) await deskSay(updated, reply);
    if (fresh) await alertWatchers(updated.name, 'enquiry', '/admin/buildy/inbox/' + updated.id);
    // The team hears about a media lead once, as a lead.
    if (result.handOff === 'partner' && result.state.topic === 'media' && toLead) {
        const now = await prisma.buildyChat.findUniqueOrThrow({ where: { id: updated.id } });
        try { await toLead(now); return true; } catch (err) { console.error('[buildy] media lead not made', chat.id, (err as Error)?.message); }
    }
    if (result.handOff && settings.notifyAdmins) await notifyHandOff(updated, result);
    if (result.signUp && signUp) await finishSignUp(updated, result, settings, signUp);
    return true;
}

/** A reply that starts by saying Buildy is back (or who it is, when it has never written to them). */
async function sayAgain(chat: BuildyChat, lang: Lang, reply: Reply): Promise<Reply> {
    const met = await prisma.buildyChatMessage.findFirst({ where: { chatId: chat.id, author: 'buildy' }, select: { id: true } });
    const body = (met ? againLine(lang, firstName(chat.name)) : hiLine(lang, chat.name) + ' ') + reply.body;
    return { ...reply, body: body.slice(0, reply.kind === 'text' ? 4000 : 1024) };
}

/** They've given their name, email and number, and agreed to the terms: the application takes the chat from here. */
async function finishSignUp(chat: BuildyChat, result: DeskResult, settings: DeskSettings, signUp: SignUp) {
    let applicationId: string | null = null;
    try {
        applicationId = await signUp(chat, result.signUp!, result.state.lang);
    } catch (err) {
        console.error('[buildy] sign-up failed', chat.id, (err as Error)?.message);
    }
    if (applicationId) {
        await prisma.buildyChat.update({ where: { id: chat.id }, data: { desk: JSON.stringify({ ...result.state, applicationId }) } });
        return;
    }
    // Something went wrong: the team picks it up with what they gave.
    const state: DeskState = { ...result.state, step: 'done', teamReason: 'Signing up for Explorer didn’t go through, so Buildy passed the chat on.' };
    const failed = await prisma.buildyChat.update({ where: { id: chat.id }, data: { desk: JSON.stringify(state), withStaff: true, withStaffById: null } });
    await deskSay(failed, { kind: 'text', lang: state.lang, body: state.lang === 'es'
        ? 'Disculpe, algo falló al guardar su solicitud. Ya le avisé al equipo y alguien le responderá por aquí pronto.'
        : 'Sorry, something went wrong saving your application. I’ve let the team know, and someone will reply here soon.' });
    if (settings.notifyAdmins) await notifyHandOff(failed, { ...result, state, handOff: 'team', reason: 'claude' });
}

/** The chat so far in this conversation (the last 14 days), as Claude reads it. */
async function conversation(chatId: string): Promise<Turn[]> {
    const rows = await prisma.buildyChatMessage.findMany({ where: { chatId, createdAt: { gte: new Date(Date.now() - NEW_CONVERSATION_MS) } }, orderBy: { createdAt: 'desc' }, take: 24 });
    return rows.reverse().filter(m => m.author !== 'auto' && !undelivered(m))
        .map(m => ({ from: m.direction === 'in' ? 'them' as const : m.author === 'team' ? 'team' as const : 'buildy' as const, text: m.body }));
}

/** Claude's answer to a typed message, as a turn of the menu: null when Claude didn't answer. */
async function claudeDesk(chat: BuildyChat, prev: DeskState | null, settings: DeskSettings, number: string): Promise<DeskResult | null> {
    const first = !prev;
    const answer = await claudeDeskAnswer(contactKey(chat), await conversation(chat.id), {
        first, back: Boolean(prev?.back), name: chat.name, topic: prev?.topic || '', company: prev?.company || '', idea: prev?.idea || '',
        partnerWith: settings.partnerCallWith, hasLink: Boolean(settings.partnerCallLink), notes: settings.buildyNotes || '',
    });
    return answer ? fromClaude(prev, answer, chat.name, { ...deskOptions(settings), number }) : null;
}

/**
 * What the server makes of Claude's answer: who has the chat next, and the
 * message to send. Joining and talking to the team start Buildy's set
 * questions instead of Claude's words.
 */
export function fromClaude(prev: DeskState | null, a: DeskAnswer, name: string, options: Partial<DeskOptions> & { number?: string }): DeskResult {
    if (a.action === 'join' || a.action === 'talk_to_team') {
        return deskTurn(prev, { text: '', choice: choiceId(a.action === 'join' ? 'join' : 'team'), name, number: options.number, lang: a.language },
            { partnerLink: options.partnerLink || '', partnerWith: options.partnerWith || '', callWith: options.callWith, spanishInterview: options.spanishInterview });
    }
    const settings = { partnerCallLink: options.partnerLink || '' };
    const s: DeskState = { ...(prev ?? newDesk(a.language)), lang: a.language, misses: 0 };
    if (a.topic !== 'none') s.topic = a.topic;
    if (a.company.trim()) s.company = a.company.trim().slice(0, 120);
    if (a.idea.trim()) s.idea = a.idea.trim().slice(0, 500);
    const link = settings.partnerCallLink;
    let body = deskReplyText(a, link ? [link] : []);
    // An answer carries the menu, so the topics are one tap away.
    let kind: Reply['kind'] = 'menu', handOff: DeskResult['handOff'] = '', reason: DeskResult['reason'] = '';
    if (a.action === 'book_call' && s.topic) {
        kind = 'text'; handOff = 'partner'; reason = 'partner'; s.step = 'done'; s.linkSent = Boolean(link);
        if (link && !body.includes(link)) body += '\n' + link;
    } else if (a.action === 'hand_to_team' || a.action === 'book_call') {
        kind = 'text'; handOff = 'team'; reason = 'claude'; s.step = 'done'; s.teamReason = a.team_reason.trim().slice(0, 300);
    } else {
        s.step = s.topic && (!s.company || !s.idea) ? (s.company ? 'idea' : 'company') : 'menu';
    }
    if (!prev) body = hiLine(s.lang, name) + (kind === 'menu' ? ' ' : '\n\n') + body;
    return { state: s, replies: [{ kind, body: body.slice(0, kind === 'text' ? 4000 : 1024), lang: s.lang }], handOff, reason };
}

const TEAM_TOPIC_WORDS: Record<TeamTopic, string> = { membership: 'membership', events: 'events', sponsor: 'sponsorship', media: 'media and advertising', other: 'something else' };

/** Buildy handed an enquiry to the team: tell admins why. */
async function notifyHandOff(chat: BuildyChat, result: DeskResult) {
    const name = chat.name || 'Someone', s = result.state;
    let title = 'WhatsApp enquiry for the team', body = name + ' asked to talk to the team.';
    if (result.reason === 'unclear') body = name + ' asked something Buildy couldn’t answer.';
    if (result.reason === 'file') body = name + ' sent a photo or file.';
    if (result.reason === 'claude') body = name + ' needs the team. Buildy passed the chat on.';
    if (result.reason === 'asked' && s.teamTopic) body = name + ' wants to talk to the team about ' + TEAM_TOPIC_WORDS[s.teamTopic] + '.';
    if (result.reason === 'partner') {
        const who = name + (s.company ? ' (' + s.company + ')' : '');
        title = s.topic === 'media' ? 'Media and advertising enquiry' : 'Sponsorship enquiry';
        body = who + (s.topic === 'media' ? ' is asking about media and advertising. ' : ' wants to sponsor an event. ')
            + (s.linkSent ? 'Buildy sent them the link to book a call.' : 'Buildy passed it to the team.');
    }
    for (const admin of await admins()) {
        await createNotification({ userId: admin.id, type: 'SYSTEM', title, body, data: { link: '/admin/buildy/inbox/' + chat.id } }).catch(() => {});
    }
}

/**
 * A message sent from the WhatsApp Business app to someone who isn't an
 * applicant. A person on the team writing takes the chat over from Buildy.
 */
export async function recordEnquiryEcho(echo: Echo, automatic: boolean) {
    const current = await findChat(echo);
    const chat = (current?.mediaLeadId ? null : current) ?? await prisma.buildyChat.create({ data: { waUserId: echo.waUserId ?? current?.waUserId, waId: echo.waId ?? current?.waId, name: current?.name || '', lastMessageAt: new Date() } });
    await prisma.buildyChatMessage.create({ data: { chatId: chat.id, direction: 'out', author: automatic ? 'auto' : 'team', body: echo.text, waMessageId: echo.id, delivery: 'sent' } });
    await prisma.buildyChat.update({ where: { id: chat.id }, data: { lastMessageAt: new Date(), ...(automatic ? {} : { withStaff: true, withStaffById: null }) } });
    void pingStaff('enquiry', chat.id);
}

/**
 * Staff's reply from the app. Writing while Buildy has the chat takes it
 * over. Outside the 24-hour window it can only go from the phone.
 */
export async function replyToChat(id: string, adminId: string, text: string) {
    const chat = await prisma.buildyChat.findUnique({ where: { id } });
    if (!chat) return { status: 404 as const };
    if (chat.mediaLeadId) return { status: 'lead' as const, lead: chat.mediaLeadId };
    if (!windowOpen(chat.lastInboundAt)) return { status: 409 as const };
    const result = await inTurn(contactKey(chat), async () => {
        // It became a media lead (maybe just now, before its turn came): the lead has the chat.
        const now = await prisma.buildyChat.findUnique({ where: { id }, select: { mediaLeadId: true, lastInboundAt: true } });
        if (now?.mediaLeadId) return { lead: now.mediaLeadId };
        // The 24 hours may have run out while it waited.
        if (!windowOpen(now?.lastInboundAt)) return null;
        await prisma.buildyChat.updateMany({ where: { id, withStaff: false }, data: { withStaff: true, withStaffById: adminId } });
        const sent = await sendText({ waId: chat.waId, waUserId: chat.waUserId }, text);
        const data = { chatId: chat.id, direction: 'out', author: 'team', sentById: adminId, body: text, waMessageId: sent.id ?? null, delivery: sent.delivery, error: sent.error || '' };
        // Its echo may have been recorded first; this record wins.
        if (sent.id) await prisma.buildyChatMessage.upsert({ where: { waMessageId: sent.id }, create: data, update: { author: 'team', sentById: adminId, body: text } });
        else await prisma.buildyChatMessage.create({ data });
        await stored(sent.id);
        await prisma.buildyChat.update({ where: { id }, data: { lastMessageAt: new Date(), seenAt: new Date() } });
        return sent;
    });
    if (!result) return { status: 409 as const };
    if ('lead' in result) return { status: 'lead' as const, lead: result.lead };
    void pingStaff('enquiry', id);
    await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_CHAT_REPLY', resource: 'buildy-chat:' + id, metadata: JSON.stringify({ delivery: result.delivery }) } });
    return { status: 200 as const, delivery: { delivery: result.delivery, error: result.error || '' } };
}

/** Hand off to staff: Buildy stops answering this enquiry until it's handed back. */
export async function takeOverChat(id: string, adminId: string) {
    const chat = await prisma.buildyChat.findUnique({ where: { id } });
    if (!chat) return 404 as const;
    const { count } = await prisma.buildyChat.updateMany({ where: { id, withStaff: false }, data: { withStaff: true, withStaffById: adminId } });
    if (!count) return 409 as const;
    void pingStaff('enquiry', id);
    await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_CHAT_TAKE_OVER', resource: 'buildy-chat:' + id } });
    return 200 as const;
}

/**
 * What came of handing a chat back to Buildy. `answered`: something they asked
 * the team was still open, and Buildy answered it. `nothing`: all of it was
 * dealt with, so nothing was sent. `cannot`: something is open that Buildy
 * can't answer, so the chat stays with the team. `late`: they last wrote more
 * than 24 hours ago. `waits`: Claude is off, so Buildy can't read the chat.
 */
export type HandBackOutcome = 'answered' | 'nothing' | 'cannot' | 'late' | 'waits';
export interface HandedBack { withStaff: boolean; outcome: HandBackOutcome; delivery: string; about: string; question: string }

/** The person on the team they were writing with, for "While you were chatting with Max…". '' when it isn't known (the phone). */
export const staffFirstName = (messages: { author: string; sentById: string | null }[], names: Map<string, string>) =>
    firstName(names.get(messages.filter(m => m.author === 'team').at(-1)?.sentById ?? '') || '');

type Sent = { direction: string; author: string; body: string; delivery: string; createdAt: Date };
/**
 * The last message that never reached them, while it still matters: they
 * haven't written since, and nothing from the team has got through. Buildy's
 * next question doesn't make up for an answer that was lost.
 */
export function lost<T extends Sent>(messages: T[]): T | null {
    let found: T | null = null;
    for (const m of messages) {
        if (undelivered(m)) found = m;
        else if (m.direction === 'in' || m.author === 'team' && m.delivery !== 'held') found = null;
    }
    return found;
}

/** The same for a list of chats, by id (few have a failed message, so only those are read in full). */
export async function lostIn(kind: 'enquiry' | 'application' | 'lead', ids: string[]): Promise<Map<string, Sent>> {
    const failed = { delivery: { in: ['failed', 'not_sent'] } }, order = { orderBy: { createdAt: 'asc' as const } }, out = new Map<string, Sent>();
    const byChat = new Map<string, Sent[]>();
    if (kind === 'enquiry') {
        const found = [...new Set((await prisma.buildyChatMessage.findMany({ where: { chatId: { in: ids }, ...failed }, select: { chatId: true } })).map(m => m.chatId))];
        if (found.length) for (const m of await prisma.buildyChatMessage.findMany({ where: { chatId: { in: found } }, ...order })) byChat.set(m.chatId, [...(byChat.get(m.chatId) ?? []), m]);
    } else if (kind === 'lead') {
        const found = [...new Set((await prisma.mediaLeadMessage.findMany({ where: { leadId: { in: ids }, ...failed }, select: { leadId: true } })).map(m => m.leadId))];
        if (found.length) for (const m of await prisma.mediaLeadMessage.findMany({ where: { leadId: { in: found } }, ...order })) byChat.set(m.leadId, [...(byChat.get(m.leadId) ?? []), m]);
    } else {
        const found = [...new Set((await prisma.explorerMessage.findMany({ where: { applicationId: { in: ids }, ...failed }, select: { applicationId: true } })).map(m => m.applicationId))];
        if (found.length) for (const m of await prisma.explorerMessage.findMany({ where: { applicationId: { in: found } }, ...order })) byChat.set(m.applicationId, [...(byChat.get(m.applicationId) ?? []), m]);
    }
    for (const [id, messages] of byChat) { const m = lost(messages); if (m) out.set(id, m); }
    return out;
}

/** Marked as replied, and nothing sent since has failed to reach them. */
export const settled = (repliedAt: Date | null, gone: { createdAt: Date } | null | undefined) => Boolean(repliedAt && !(gone && gone.createdAt > repliedAt));

/** A message was just stored: if WhatsApp already said it failed, it's marked now. */
export async function stored(waMessageId: string | null | undefined) {
    const failure = takeFailure(waMessageId);
    if (!failure) return;
    const update = { where: { waMessageId: waMessageId! }, data: { delivery: 'failed', ...(failure.error ? { error: failure.error } : {}) } };
    await prisma.explorerMessage.updateMany(update);
    await prisma.buildyChatMessage.updateMany(update);
    await prisma.mediaLeadMessage.updateMany(update);
}

/** A chat as Claude reads it back: who wrote what, in order. What never reached them is left out. */
export const chatTranscript = (messages: { direction: string; author: string; body: string; delivery: string }[]) => messages.filter(m => m.author !== 'auto' && !undelivered(m))
    .map(m => (m.direction === 'in' ? 'Them' : m.author === 'team' ? 'BIES team' : 'Buildy') + ': ' + m.body).join('\n');

/**
 * Hand the chat back. Buildy reads what they and the team wrote: a question
 * nobody answered is answered now, in one message; when there's none it sends
 * nothing and answers when they next write. Only with the menu on.
 */
export async function handBackChat(id: string, adminId: string, settings: DeskSettings) {
    const found = await prisma.buildyChat.findUnique({ where: { id } });
    if (!found) return { status: 404 as const };
    if (!settings.enquiryMenu) return { status: 409 as const, error: 'menu_off' };
    return inTurn(contactKey(found), async () => {
        const chat = await prisma.buildyChat.findUnique({ where: { id } });
        if (!chat?.withStaff) return { status: 409 as const };
        const desk = readDesk(chat.desk) ?? newDesk();
        let outcome: HandBackOutcome = windowOpen(chat.lastInboundAt) ? 'waits' : 'late', about = '', question = '', reply: Reply | null = null;
        if (outcome === 'waits' && settings.deskAI && claudeReady()) {
            const messages = (await prisma.buildyChatMessage.findMany({ where: { chatId: id, createdAt: { gte: new Date(Date.now() - NEW_CONVERSATION_MS) } }, orderBy: { createdAt: 'desc' }, take: 60 })).reverse();
            const read = await claudeHandBack(contactKey(chat), chatTranscript(messages), {
                name: chat.name, staff: staffFirstName(messages, await senderNames(messages.map(m => m.sentById))), settled: settled(chat.repliedAt, lost(messages)), interviewQuestion: '', notes: settings.buildyNotes || '', links: [settings.partnerCallLink],
            });
            if (!read) return { status: 503 as const };
            about = read.about; question = read.question;
            outcome = read.open === 'team' ? 'cannot' : read.open === 'answer' ? 'answered' : 'nothing';
            if (outcome === 'answered') {
                desk.lang = read.language;
                const long = read.reply.length > 900;
                reply = await sayAgain(chat, read.language, { kind: long ? 'text' : 'menu', body: read.reply, lang: read.language });
            }
        }
        const back = (withStaff: boolean, delivery = '') => ({ status: 200 as const, handedBack: { withStaff, outcome, delivery, about, question } satisfies HandedBack });
        if (outcome === 'cannot') return back(true);
        // What they asked the team for was dealt with: the next request starts fresh.
        const next: DeskState = { ...desk, step: 'menu', misses: 0, teamReason: '', teamTopic: '', teamDetails: '', back: !reply };
        const { count } = await prisma.buildyChat.updateMany({ where: { id, withStaff: true }, data: { withStaff: false, withStaffById: null, repliedAt: null, repliedById: null, desk: JSON.stringify(next) } });
        if (!count) return { status: 409 as const };
        const delivery = reply ? (await deskSay(chat, reply)).delivery : '';
        void pingStaff('enquiry', id);
        await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_CHAT_HAND_BACK', resource: 'buildy-chat:' + id, metadata: JSON.stringify({ outcome }) } });
        return back(false, delivery);
    });
}

/**
 * Whether an enquiry the team has is waiting for them. Buildy's "I've passed
 * this to the team", or the phone's own automatic reply, isn't an answer: the
 * chat still needs the team, unless a lead got the booking link. (A message
 * that never reached them needs the team too, whoever has the chat: lost.)
 */
const enquiryWaits = (chat: { topic: string }, desk: DeskState | null, last: { direction: string; author: string } | undefined) =>
    last?.direction === 'in' || ((last?.author === 'buildy' || last?.author === 'auto') && !(chat.topic && desk?.linkSent));

/**
 * "Mark as replied": answered some other way (on a call, say), or needing no
 * answer. Out of "Needs reply" for the whole team until they write again, or
 * until it's moved back. Nothing is sent. `seen`: the last message the admin
 * was looking at, so one that arrived since isn't marked with it.
 */
export async function markChatReplied(id: string, adminId: string, replied: boolean, seen?: string) {
    const chat = await prisma.buildyChat.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!chat) return 404 as const;
    const last = chat.messages.at(-1);
    if (replied && !(last && last.id === seen && (lost(chat.messages) || chat.withStaff && enquiryWaits(chat, readDesk(chat.desk), last)))) return 409 as const;
    // Not if they wrote again meanwhile: that message hasn't been read.
    const { count } = await prisma.buildyChat.updateMany({ where: { id, ...(replied ? { messages: { none: newerThan(last!) } } : {}) }, data: replied ? { repliedAt: new Date(), repliedById: adminId } : { repliedAt: null, repliedById: null } });
    if (!count) return 409 as const;
    await prisma.auditLog.create({ data: { userId: adminId, action: replied ? 'BUILDY_CHAT_REPLIED' : 'BUILDY_CHAT_NEEDS_REPLY', resource: 'buildy-chat:' + id } });
    void pingStaff('enquiry', id);
    return 200 as const;
}
/** Theirs, and not the one the admin was looking at, or before it. */
export const newerThan = (last: { id: string; createdAt: Date }) => ({ direction: 'in', id: { not: last.id }, createdAt: { gte: last.createdAt } });

const isLive = (withStaff: boolean, lastAt: Date) => !withStaff && Date.now() - lastAt.getTime() < LIVE_MS;

export async function getChat(id: string, me: string, enquiryMenu = false) {
    const chat = await prisma.buildyChat.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!chat) return null;
    const names = await senderNames([...chat.messages.map(m => m.sentById), chat.withStaffById, chat.repliedById]);
    const { waUserId: _user, notifiedAt: _notified, desk: _desk, withStaffById, repliedAt, repliedById, alerts: _alerts, messages, ...rest } = chat;
    const desk = readDesk(chat.desk);
    const gone = lost(messages), waits = !chat.mediaLeadId && (Boolean(gone) || chat.withStaff && enquiryWaits(chat, desk, messages.at(-1))), marked = settled(repliedAt, gone);
    const actions = await teamActions('enquiry', id, me);
    await prisma.buildyChat.update({ where: { id }, data: { seenAt: new Date() } });
    return {
        ...rest,
        number: chat.waId ? '+' + chat.waId : '',
        windowOpen: windowOpen(chat.lastInboundAt),
        withStaffBy: withStaffById ? names.get(withStaffById) || '' : '',
        canHandBack: chat.withStaff && enquiryMenu,
        needsReply: waits && !marked,
        // Marked as replied: by whom, while their last message still has no answer in the chat.
        replied: waits && marked ? { by: names.get(repliedById ?? '') || '', at: repliedAt } : null,
        // Why Claude passed the chat to the team, while the team has it.
        teamReason: chat.withStaff ? desk?.teamReason || '' : '',
        live: isLive(chat.withStaff, chat.lastMessageAt),
        // A sponsorship or media lead: what Buildy found out for the team.
        lead: chat.topic ? { topic: chat.topic, company: desk?.company || '', idea: desk?.idea || '', linkSent: Boolean(desk?.linkSent) } : null,
        // They picked a topic to talk to the team about, and wrote what they need.
        request: desk?.teamTopic ? { topic: desk.teamTopic, details: desk.teamDetails || '' } : null,
        // It became a media lead: the conversation goes on there.
        mediaLead: chat.mediaLeadId ? { id: chat.mediaLeadId } : null,
        // They signed up for Explorer here; the interview carries on with the application.
        application: desk?.applicationId ? { id: desk.applicationId } : null,
        actions, alerts: flatAlerts(actions),
        messages: messages.map(({ sentById, ...m }) => ({ ...m, sentBy: sentById ? names.get(sentById) || '' : '' })),
    };
}

export type InboxFilter = 'reply' | 'buildy' | 'enquiries' | 'all' | 'archived';
/** What a chat is about: joining BIES, the Media Engine (or media and advertising), sponsoring, or anything else. */
export const INBOX_TYPES = ['membership', 'media', 'sponsor', 'other'] as const;
export type InboxType = typeof INBOX_TYPES[number];
const enquiryType = (topic: string, desk: DeskState | null): InboxType =>
    INBOX_TYPES.find(type => type === topic) ?? (desk?.applicationId ? 'membership' : INBOX_TYPES.find(type => type === desk?.teamTopic) ?? 'other');

/**
 * The inbox: enquiries and Explorer applicants' chats, newest first. A chat
 * needs a reply when the last message is theirs and Buildy isn't the one
 * talking to them, or when the last one to them wasn't delivered; "With Buildy" lists the chats Buildy has, live ones first
 * in time like everything else. Archived chats are only under Archived, until
 * they write again. `handBack` says whether Buildy can take an enquiry back
 * (its menu is on), for the row's menu. `me`: whose bells to show. `type`:
 * only chats about that. `media`: false for an app from before media leads,
 * which gets the enquiry a lead started as instead.
 */
export async function listInbox(filter: InboxFilter, query: string, me: string, handBack = false, { type = null, media = true }: { type?: InboxType | null; media?: boolean } = {}) {
    const bells = await bellsFor(me);
    const shelf = filter === 'archived' ? { archivedAt: { not: null } } : { archivedAt: null };
    const notALead = media ? { mediaLeadId: null } : {};
    const [chats, apps, leads, archivedChats, archivedApps, archivedLeads] = await Promise.all([
        prisma.buildyChat.findMany({ where: { ...shelf, ...notALead }, orderBy: { lastMessageAt: 'desc' }, take: 300, include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } } }),
        filter === 'enquiries' ? [] : prisma.explorerApplication.findMany({ where: { ...shelf, status: { not: 'awaiting' } }, orderBy: { updatedAt: 'desc' }, take: 300, include: { messages: { where: NOT_AUTO, orderBy: { createdAt: 'desc' }, take: 1 } } }),
        filter === 'enquiries' || !media ? [] : prisma.mediaLead.findMany({ where: { ...shelf, lastMessageAt: { not: null } }, orderBy: { lastMessageAt: 'desc' }, take: 300, include: { messages: { where: NOT_AUTO, orderBy: { createdAt: 'desc' }, take: 1 } } }),
        prisma.buildyChat.count({ where: { archivedAt: { not: null }, ...notALead } }),
        prisma.explorerApplication.count({ where: { archivedAt: { not: null }, status: { not: 'awaiting' }, messages: { some: {} } } }),
        media ? prisma.mediaLead.count({ where: { archivedAt: { not: null }, lastMessageAt: { not: null } } }) : 0,
    ]);
    const [gone, goneApps, goneLeads, talked, leadsTalked, appLinks, leadLinks] = await Promise.all([lostIn('enquiry', chats.map(c => c.id)), lostIn('application', apps.map(a => a.id)), lostIn('lead', leads.map(l => l.id)), callTranscripts(apps.filter(canRemindCall)), leadTranscripts(leads.filter(canRemindCall)), linksPending('application', apps), linksPending('lead', leads)]);
    const rows = [
        ...chats.map(chat => {
            const last = chat.messages[0];
            const lastAt = last?.createdAt ?? chat.lastMessageAt;
            const desk = readDesk(chat.desk);
            const never = gone.get(chat.id), waiting = Boolean(never) || chat.withStaff && enquiryWaits(chat, desk, last);
            const application = desk?.applicationId || '';
            return { kind: 'enquiry' as const, type: enquiryType(chat.topic, desk), business: desk?.company || '', id: chat.id, name: chat.name || (chat.waId ? '+' + chat.waId : ''), status: '', withStaff: chat.withStaff, topic: chat.topic,
                teamTopic: desk?.teamTopic || '', lastAt, lastId: last?.id ?? '', preview: (never ?? last)?.body ?? '', waiting, live: isLive(chat.withStaff, lastAt),
                unread: chat.withStaff && Boolean(chat.lastInboundAt && (!chat.seenAt || chat.lastInboundAt > chat.seenAt)), windowOpen: windowOpen(chat.lastInboundAt),
                // For the row's menu.
                application, canHandBack: chat.withStaff && handBack && !application, owesReply: false, canRemindCall: false, groupInvited: false, archived: Boolean(chat.archivedAt),
                marked: settled(chat.repliedAt, never), undelivered: Boolean(never), bell: bells.chats.get(chat.id) ?? null };
        }),
        ...apps.filter(app => app.messages.length).map(app => {
            const last = app.messages[0]!, never = goneApps.get(app.id);
            const buildyTalking = app.status === 'interview' && !app.withStaff;
            const phase = (() => { try { return (JSON.parse(app.interview || '{}') as { phase?: string }).phase; } catch { return ''; } })();
            return { kind: 'application' as const, type: 'membership' as InboxType, business: '', id: app.id, name: app.name, status: app.status, withStaff: !buildyTalking, topic: '', teamTopic: '',
                lastAt: last.createdAt, lastId: last.id, preview: (never ?? last).body, waiting: applicationWaits(app, last, never), live: isLive(!buildyTalking, last.createdAt),
                unread: !buildyTalking && Boolean(app.lastInboundAt && (!app.seenAt || app.lastInboundAt > app.seenAt)), windowOpen: windowOpen(app.lastInboundAt),
                application: '', owesReply: buildyTalking && last.direction === 'out', canRemindCall: canRemindCall(app) && !talked.has(app.id), linkPending: appLinks.get(app.id) ?? '', groupInvited: Boolean(app.groupInvitedAt), archived: Boolean(app.archivedAt),
                marked: settled(app.repliedAt, never), undelivered: Boolean(never), bell: bells.applications.get(app.id) ?? null,
                canHandBack: phase === 'interview' && (app.status === 'interview' && app.withStaff || app.status === 'review' && !app.decidedBy && /team member replied/.test(app.reviewReason)) };
        }),
        // Media Engine applicants (mediaLeads.service.ts): their chat opens on the lead's page.
        ...leads.filter(lead => lead.messages.length).map(lead => {
            const last = lead.messages[0]!, never = goneLeads.get(lead.id), buildyTalking = lead.status === 'screening' && !lead.withStaff;
            return { kind: 'lead' as const, type: 'media' as InboxType, business: lead.business, callStartAt: lead.callStartAt, callEndAt: lead.callEndAt, callCanceledAt: lead.callCanceledAt, closedAt: lead.closedAt, id: lead.id, name: lead.name, status: lead.status, withStaff: !buildyTalking, topic: '', teamTopic: '',
                lastAt: last.createdAt, lastId: last.id, preview: (never ?? last).body, waiting: leadWaits(lead, last, never), live: isLive(!buildyTalking, last.createdAt),
                unread: !buildyTalking && Boolean(lead.lastInboundAt && (!lead.seenAt || lead.lastInboundAt > lead.seenAt)), windowOpen: windowOpen(lead.lastInboundAt),
                application: '', canHandBack: canHandBackLead(lead), owesReply: false, canRemindCall: canRemindCall(lead) && !leadsTalked.has(lead.id), linkPending: leadLinks.get(lead.id) ?? '', groupInvited: false, archived: Boolean(lead.archivedAt),
                marked: settled(lead.repliedAt, never), undelivered: Boolean(never), bell: bells.leads.get(lead.id) ?? null };
        }),
    ].map(row => ({ ...row, needsReply: row.waiting && !row.marked, replied: row.waiting && row.marked, preview: row.preview.slice(0, 140) }))
        .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
    const q = normal(query || '');
    const listed = rows.filter(row => (filter !== 'reply' || row.needsReply) && (filter !== 'buildy' || !row.withStaff) && (!q || normal(row.name + ' ' + row.business).includes(q)));
    const shown = type ? listed.filter(row => row.type === type) : listed;
    const live = filter === 'archived' ? null : rows;
    return {
        counts: {
            reply: live?.filter(r => r.needsReply).length ?? null, buildy: live?.filter(r => !r.withStaff).length ?? null,
            enquiries: live ? chats.length : null, all: live?.length ?? null, archived: archivedChats + archivedApps + archivedLeads,
        },
        // How many of the chats in this list are about each thing.
        types: Object.fromEntries(INBOX_TYPES.map(key => [key, listed.filter(r => r.type === key).length])) as Record<InboxType, number>,
        // Which filters hold something waiting for me: a dot beside their count.
        bells: {
            reply: rows.some(r => r.bell !== null && r.needsReply), buildy: rows.some(r => r.bell !== null && !r.withStaff),
            enquiries: rows.some(r => r.bell !== null && r.kind === 'enquiry'), all: rows.some(r => r.bell !== null),
        },
        chats: shown.slice(0, 200).map(({ waiting: _waiting, marked: _marked, ...row }) => row),
    };
}

// ─── The row menu: archive and delete ────────────────────────────────────────

/** Out of the inbox (Archived) until they write again, or back in it. */
export async function archiveChat(id: string, adminId: string, archived: boolean) {
    const { count } = await prisma.buildyChat.updateMany({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
    if (!count) return 404 as const;
    await prisma.auditLog.create({ data: { userId: adminId, action: archived ? 'BUILDY_CHAT_ARCHIVE' : 'BUILDY_CHAT_UNARCHIVE', resource: 'buildy-chat:' + id } });
    void pingStaff('enquiry', id);
    return 200 as const;
}

/** Deleted for good (tests and spam): the chat, its messages and the notifications about it. An application they signed up with stays. */
export async function deleteChat(id: string, adminId: string) {
    if (!await prisma.buildyChat.findUnique({ where: { id }, select: { id: true } })) return 404 as const;
    // It became a media lead, which has the messages now: that's what's deleted, with this.
    const deleted = await prisma.$transaction(async tx => {
        const { count } = await tx.buildyChat.deleteMany({ where: { id, mediaLeadId: null } });
        if (count) await tx.notification.deleteMany({ where: { data: { contains: '"/admin/buildy/inbox/' + id + '"' } } });
        return count;
    });
    if (!deleted) return 409 as const;
    await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_CHAT_DELETE', resource: 'buildy-chat:' + id } });
    void pingStaff('enquiry', id);
    return 200 as const;
}

/** Privacy notice: enquiry chats are kept 12 months after the last message. */
export async function deleteOldBuildyChats(): Promise<number> {
    const { count } = await prisma.buildyChat.deleteMany({ where: { lastMessageAt: { lt: new Date(Date.now() - 365 * 864e5) } } });
    return count;
}
