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
import { getOnlineUserIds, sendToUser } from './websocket.service';
import { normal } from './explorerInterview';
import { deskTurn, readDesk, newDesk, storedBody, backReply, listParts, isRoutine, isTap, wantsDesk, hiLine, choiceId, type DeskOptions, type DeskResult, type DeskState, type Lang, type Reply, type SignUpDetails, type TeamTopic } from './buildyDesk';
import { claudeReady, claudeDeskAnswer, deskReplyText, type DeskAnswer, type Turn } from './buildyClaude';
import { sendText, sendMenu, sendButtons, startTyping, voiceTranscript, type Echo, type Inbound, type SendResult } from './whatsappCloud';

export const WINDOW_MS = 23.5 * 60 * 60 * 1000; // a margin inside WhatsApp's 24 hours
/** At most one "new message" notification per chat in this time. */
const NOTIFY_EVERY_MS = 60 * 60 * 1000;
/** A conversation is new after this long with no messages either way (WhatsApp's own rule for greeting messages). */
const NEW_CONVERSATION_MS = 14 * 864e5;
/** Buildy's chat counts as live while its last message is this recent. */
const LIVE_MS = 10 * 60 * 1000;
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
export const contactKey = (c: { waId?: string | null; waUserId?: string | null; id: string }) => c.waId || c.waUserId || c.id;

/** Tell admins' open inbox and chat screens that a chat changed, so they show it as it happens. */
export async function pingStaff(kind: 'enquiry' | 'application' | 'person', id: string) {
    try {
        const online = getOnlineUserIds();
        if (!online.length) return;
        const admins = await prisma.user.findMany({ where: { id: { in: online }, isAdmin: true }, select: { id: true } });
        for (const admin of admins) sendToUser(admin.id, { type: 'buildy_chat', kind, id });
    } catch { /* screens catch up on their next load */ }
}

/** Admins who switched on live alerts: someone just started talking to Buildy. */
export async function alertWatchers(name: string, kind: 'enquiry' | 'interview', link: string) {
    const watchers = await prisma.userSettings.findMany({ where: { notifyBuildyLive: true, user: { isAdmin: true } }, select: { userId: true } });
    const who = name || 'Someone';
    const body = kind === 'interview' ? who + ' started the Explorer interview with Buildy. Tap to watch.' : who + ' started chatting with Buildy. Tap to watch.';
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
    const found = await findChat(inbound);
    const fresh = !found || Date.now() - found.lastMessageAt.getTime() > NEW_CONVERSATION_MS;
    const chat = found
        ? await prisma.buildyChat.update({ where: { id: found.id }, data: {
            lastInboundAt: inbound.at, lastMessageAt: new Date(), name: inbound.name || found.name,
            waUserId: found.waUserId ?? inbound.waUserId, waId: found.waId ?? inbound.waId, archivedAt: null,
        } })
        : await prisma.buildyChat.create({ data: { waUserId: inbound.waUserId, waId: inbound.waId, name: inbound.name, lastInboundAt: inbound.at, lastMessageAt: new Date() } });
    if (buildyAnswers?.(chat, fresh)) startTyping({ waId: chat.waId, waUserId: chat.waUserId }, inbound.id);
    let text = inbound.text, body = inbound.text || '[' + (inbound.type || 'message') + ']';
    if (inbound.type === 'audio') {
        text = await voiceTranscript(inbound.id);
        body = text ? '🎤 ' + text : '🎤 [voice note, no transcript]';
    }
    await prisma.buildyChatMessage.create({ data: { chatId: chat.id, direction: 'in', author: 'contact', body, waMessageId: inbound.id } });
    void pingStaff('enquiry', chat.id);
    return { chat, text, fresh };
}

/** What Buildy sent someone who isn't an applicant: kept in their chat. */
export async function recordBuildyNote(chatId: string, body: string, result: SendResult) {
    const data = { chatId, direction: 'out', author: 'buildy', body, waMessageId: result.id ?? null, delivery: result.delivery, error: result.error || '' };
    // Its echo may have been recorded first; this record wins.
    if (result.id) await prisma.buildyChatMessage.upsert({ where: { waMessageId: result.id }, create: data, update: { author: 'buildy', body } });
    else await prisma.buildyChatMessage.create({ data });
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

const deskOptions = (settings: DeskSettings): DeskOptions => ({
    partnerLink: settings.partnerCallLink, partnerWith: settings.partnerCallWith, callWith: settings.callWith,
    spanishInterview: Boolean(settings.interviewAI && claudeReady()),
});

/** Buildy answers an enquiry with the menu on, in a new conversation or one that's still Buildy's. */
export const buildyAnswers = (chat: BuildyChat, fresh: boolean, settings: Pick<DeskSettings, 'enquiryMenu'>) =>
    settings.enquiryMenu && (fresh || !chat.withStaff);

/** Buildy's turn in an enquiry. False when the team has the chat. */
export async function answerEnquiry(chat: BuildyChat, inbound: Inbound, text: string, fresh: boolean, settings: DeskSettings, signUp?: SignUp): Promise<boolean> {
    if (!buildyAnswers(chat, fresh, settings)) return false;
    const prev = fresh ? null : readDesk(chat.desk);
    const number = chat.waId || inbound.waId || '';
    // Typed questions go to Claude when it's on; taps, greetings, thanks and
    // the answers to Buildy's set questions (signing up, talking to the team)
    // keep the set answers.
    const result = (settings.deskAI && claudeReady() && text.trim() && !isTap(inbound.choice) && !isRoutine(text, !prev) && !wantsDesk(prev, text)
        ? await claudeDesk(chat, prev, settings, number) : null)
        ?? deskTurn(prev, { text, choice: inbound.choice, name: chat.name, number, voice: inbound.type === 'audio' }, deskOptions(settings));
    const lead = result.state.topic && (result.handOff === 'partner' || result.state.step === 'company' || result.state.step === 'idea');
    const updated = await prisma.buildyChat.update({ where: { id: chat.id }, data: {
        desk: JSON.stringify(result.state), withStaff: Boolean(result.handOff), withStaffById: null,
        ...(lead ? { topic: result.state.topic } : {}),
        // The team's notification below stands for this message too.
        ...(result.handOff && settings.notifyAdmins ? { notifiedAt: new Date() } : {}),
    } });
    for (const reply of result.replies) await deskSay(updated, reply);
    if (fresh) await alertWatchers(updated.name, 'enquiry', '/admin/buildy/inbox/' + updated.id);
    if (result.handOff && settings.notifyAdmins) await notifyHandOff(updated, result);
    if (result.signUp && signUp) await finishSignUp(updated, result, settings, signUp);
    return true;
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
    return rows.reverse().filter(m => m.author !== 'auto')
        .map(m => ({ from: m.direction === 'in' ? 'them' as const : m.author === 'team' ? 'team' as const : 'buildy' as const, text: m.body }));
}

/** Claude's answer to a typed message, as a turn of the menu: null when Claude didn't answer. */
async function claudeDesk(chat: BuildyChat, prev: DeskState | null, settings: DeskSettings, number: string): Promise<DeskResult | null> {
    const first = !prev;
    const answer = await claudeDeskAnswer(contactKey(chat), await conversation(chat.id), {
        first, name: chat.name, topic: prev?.topic || '', company: prev?.company || '', idea: prev?.idea || '',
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
    const chat = await findChat(echo) ?? await prisma.buildyChat.create({ data: { waUserId: echo.waUserId, waId: echo.waId, lastMessageAt: new Date() } });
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
    if (!windowOpen(chat.lastInboundAt)) return { status: 409 as const };
    const result = await inTurn(contactKey(chat), async () => {
        await prisma.buildyChat.updateMany({ where: { id, withStaff: false }, data: { withStaff: true, withStaffById: adminId } });
        const sent = await sendText({ waId: chat.waId, waUserId: chat.waUserId }, text);
        const data = { chatId: chat.id, direction: 'out', author: 'team', sentById: adminId, body: text, waMessageId: sent.id ?? null, delivery: sent.delivery, error: sent.error || '' };
        // Its echo may have been recorded first; this record wins.
        if (sent.id) await prisma.buildyChatMessage.upsert({ where: { waMessageId: sent.id }, create: data, update: { author: 'team', sentById: adminId, body: text } });
        else await prisma.buildyChatMessage.create({ data });
        await prisma.buildyChat.update({ where: { id }, data: { lastMessageAt: new Date(), seenAt: new Date() } });
        return sent;
    });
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
 * Hand the chat back: Buildy offers its menu again (at once inside the
 * 24-hour window, otherwise when they next write). Only with the menu on.
 */
export async function handBackChat(id: string, adminId: string, enquiryMenu: boolean) {
    const chat = await prisma.buildyChat.findUnique({ where: { id } });
    if (!chat) return { status: 404 as const };
    if (!enquiryMenu) return { status: 409 as const, error: 'menu_off' };
    // What they asked the team for was dealt with: the next request starts fresh.
    const desk = { ...(readDesk(chat.desk) ?? newDesk()), step: 'menu' as const, misses: 0, teamReason: '', teamTopic: '' as const, teamDetails: '' };
    const { count } = await prisma.buildyChat.updateMany({ where: { id, withStaff: true }, data: { withStaff: false, withStaffById: null, desk: JSON.stringify(desk) } });
    if (!count) return { status: 409 as const };
    let delivery = '';
    if (windowOpen(chat.lastInboundAt)) {
        const current = await prisma.buildyChat.findUniqueOrThrow({ where: { id } });
        delivery = (await inTurn(contactKey(current), () => deskSay(current, backReply(desk.lang)))).delivery;
    }
    void pingStaff('enquiry', id);
    await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_CHAT_HAND_BACK', resource: 'buildy-chat:' + id } });
    return { status: 200 as const, delivery };
}

/** Names of the admins who wrote messages, for the thread. */
export async function senderNames(ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (!wanted.length) return new Map<string, string>();
    const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, profile: { select: { name: true } } } });
    return new Map(users.map(u => [u.id, u.profile?.name || '']));
}

const isLive = (withStaff: boolean, lastAt: Date) => !withStaff && Date.now() - lastAt.getTime() < LIVE_MS;

export async function getChat(id: string, enquiryMenu = false) {
    const chat = await prisma.buildyChat.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!chat) return null;
    const names = await senderNames([...chat.messages.map(m => m.sentById), chat.withStaffById]);
    const { waUserId: _user, notifiedAt: _notified, desk: _desk, withStaffById, alerts, messages, ...rest } = chat;
    const desk = readDesk(chat.desk);
    await prisma.buildyChat.update({ where: { id }, data: { seenAt: new Date() } });
    return {
        ...rest,
        number: chat.waId ? '+' + chat.waId : '',
        windowOpen: windowOpen(chat.lastInboundAt),
        withStaffBy: withStaffById ? names.get(withStaffById) || '' : '',
        canHandBack: chat.withStaff && enquiryMenu,
        // Why Claude passed the chat to the team, while the team has it.
        teamReason: chat.withStaff ? desk?.teamReason || '' : '',
        live: isLive(chat.withStaff, chat.lastMessageAt),
        // A sponsorship or media lead: what Buildy found out for the team.
        lead: chat.topic ? { topic: chat.topic, company: desk?.company || '', idea: desk?.idea || '', linkSent: Boolean(desk?.linkSent) } : null,
        // They picked a topic to talk to the team about, and wrote what they need.
        request: desk?.teamTopic ? { topic: desk.teamTopic, details: desk.teamDetails || '' } : null,
        // They signed up for Explorer here; the interview carries on with the application.
        application: desk?.applicationId ? { id: desk.applicationId } : null,
        alerts: await namedAlerts(alerts),
        messages: messages.map(({ sentById, ...m }) => ({ ...m, sentBy: sentById ? names.get(sentById) || '' : '' })),
    };
}

export type InboxFilter = 'reply' | 'buildy' | 'enquiries' | 'all' | 'archived';

/**
 * The inbox: enquiries and Explorer applicants' chats, newest first. A chat
 * needs a reply when the last message is theirs and Buildy isn't the one
 * talking to them; "With Buildy" lists the chats Buildy has, live ones first
 * in time like everything else. Archived chats are only under Archived, until
 * they write again. `handBack` says whether Buildy can take an enquiry back
 * (its menu is on), for the row's menu.
 */
export async function listInbox(filter: InboxFilter, query: string, handBack = false) {
    const shelf = filter === 'archived' ? { archivedAt: { not: null } } : { archivedAt: null };
    const [chats, apps, archivedChats, archivedApps] = await Promise.all([
        prisma.buildyChat.findMany({ where: shelf, orderBy: { lastMessageAt: 'desc' }, take: 300, include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } } }),
        filter === 'enquiries' ? [] : prisma.explorerApplication.findMany({ where: { ...shelf, status: { not: 'awaiting' } }, orderBy: { updatedAt: 'desc' }, take: 300, include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } } }),
        prisma.buildyChat.count({ where: { archivedAt: { not: null } } }),
        prisma.explorerApplication.count({ where: { archivedAt: { not: null }, status: { not: 'awaiting' }, messages: { some: {} } } }),
    ]);
    const rows = [
        ...chats.map(chat => {
            const last = chat.messages[0];
            const lastAt = last?.createdAt ?? chat.lastMessageAt;
            const desk = readDesk(chat.desk);
            // Buildy's "I've passed this to the team", or the phone's own
            // automatic reply, isn't an answer: the chat still needs the
            // team, unless a lead got the booking link.
            const waiting = last?.direction === 'in' || ((last?.author === 'buildy' || last?.author === 'auto') && !(chat.topic && desk?.linkSent));
            const application = desk?.applicationId || '';
            return { kind: 'enquiry' as const, id: chat.id, name: chat.name || (chat.waId ? '+' + chat.waId : ''), status: '', withStaff: chat.withStaff, topic: chat.topic,
                teamTopic: desk?.teamTopic || '', lastAt, preview: last?.body ?? '', lastFrom: waiting ? 'in' : 'out', live: isLive(chat.withStaff, lastAt),
                unread: chat.withStaff && Boolean(chat.lastInboundAt && (!chat.seenAt || chat.lastInboundAt > chat.seenAt)), windowOpen: windowOpen(chat.lastInboundAt),
                // For the row's menu.
                application, canHandBack: chat.withStaff && handBack && !application, owesReply: false, groupInvited: false, archived: Boolean(chat.archivedAt) };
        }),
        ...apps.filter(app => app.messages.length).map(app => {
            const last = app.messages[0]!;
            const buildyTalking = app.status === 'interview' && !app.withStaff;
            const phase = (() => { try { return (JSON.parse(app.interview || '{}') as { phase?: string }).phase; } catch { return ''; } })();
            return { kind: 'application' as const, id: app.id, name: app.name, status: app.status, withStaff: !buildyTalking, topic: '', teamTopic: '',
                lastAt: last.createdAt, preview: last.body, lastFrom: last.direction, live: isLive(!buildyTalking, last.createdAt),
                unread: !buildyTalking && Boolean(app.lastInboundAt && (!app.seenAt || app.lastInboundAt > app.seenAt)), windowOpen: windowOpen(app.lastInboundAt),
                application: '', owesReply: buildyTalking && last.direction === 'out', groupInvited: Boolean(app.groupInvitedAt), archived: Boolean(app.archivedAt),
                canHandBack: phase === 'interview' && (app.status === 'interview' && app.withStaff || app.status === 'review' && !app.decidedBy && /team member replied/.test(app.reviewReason)) };
        }),
    ].map(row => ({ ...row, needsReply: row.withStaff && row.lastFrom === 'in', preview: row.preview.slice(0, 140) }))
        .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
    const q = normal(query || '');
    const shown = rows.filter(row => (filter !== 'reply' || row.needsReply) && (filter !== 'buildy' || !row.withStaff) && (!q || normal(row.name).includes(q)));
    const live = filter === 'archived' ? null : rows;
    return {
        counts: {
            reply: live?.filter(r => r.needsReply).length ?? null, buildy: live?.filter(r => !r.withStaff).length ?? null,
            enquiries: live ? chats.length : null, all: live?.length ?? null, archived: archivedChats + archivedApps,
        },
        chats: shown.slice(0, 200).map(({ lastFrom: _from, ...row }) => row),
    };
}

// ─── The row menu: alerts, archive and delete ────────────────────────────────

interface StoredAlert { by: string; to: string[]; note: string; at: string }
function readAlerts(json: string): StoredAlert[] {
    try {
        const list = JSON.parse(json || '[]');
        return Array.isArray(list) ? list.filter((a): a is StoredAlert => Boolean(a && typeof a.by === 'string' && Array.isArray(a.to))) : [];
    } catch { return []; }
}

/** Who asked whom to look at a chat or an application, by name, oldest first. */
export async function namedAlerts(json: string) {
    const list = readAlerts(json);
    if (!list.length) return [];
    const names = await senderNames(list.flatMap(a => [a.by, ...a.to]));
    return list.map(a => ({ by: names.get(a.by) || '', to: a.to.map(id => names.get(id) || ''), note: a.note || '', at: a.at }));
}

/** The admins who can see Staff → Buildy, for "Alert a team member". */
export async function staffTeam(selfId: string) {
    const users = await prisma.user.findMany({ where: { isAdmin: true, isBanned: false, deletedAt: null }, select: { id: true, profile: { select: { name: true } } } });
    return users.map(u => ({ id: u.id, name: u.profile?.name || '', me: u.id === selfId }))
        .sort((a, b) => Number(a.me) - Number(b.me) || a.name.localeCompare(b.name));
}

/**
 * Ask other admins to look at a chat or an application now: each gets a
 * notification (pushed to their phone) that opens it, and the page shows who
 * was asked.
 */
export async function alertTeam(kind: 'application' | 'enquiry', id: string, adminId: string, to: string[], note: string) {
    const record = kind === 'application'
        ? await prisma.explorerApplication.findUnique({ where: { id }, select: { name: true, alerts: true, code: true } })
        : await prisma.buildyChat.findUnique({ where: { id }, select: { name: true, alerts: true, waId: true } });
    if (!record) return { status: 404 as const };
    const admins = await prisma.user.findMany({ where: { id: { in: [...new Set(to)] }, isAdmin: true, isBanned: false, deletedAt: null }, select: { id: true } });
    if (!admins.length) return { status: 400 as const, error: 'Choose who to alert.' };
    const sender = (await senderNames([adminId])).get(adminId) || 'An admin';
    const name = record.name || ('waId' in record && record.waId ? '+' + record.waId : 'someone');
    const what = kind === 'application' ? 'review ' + name + '’s Explorer application' : 'look at ' + name + '’s WhatsApp chat';
    const body = sender + ' wants you to ' + what + ' ASAP.' + (note ? '\n“' + note + '”' : '');
    const link = kind === 'application' ? '/admin/buildy/explorer/' + id : '/admin/buildy/inbox/' + id;
    const title = kind === 'application' ? 'Explorer application: ASAP' : 'WhatsApp chat: ASAP';
    for (const admin of admins) await createNotification({ userId: admin.id, type: 'SYSTEM', title, body, data: { link } }).catch(() => {});
    const alerts = JSON.stringify([...readAlerts(record.alerts), { by: adminId, to: admins.map(a => a.id), note, at: new Date().toISOString() }].slice(-20));
    if (kind === 'application') await prisma.explorerApplication.update({ where: { id }, data: { alerts } });
    else await prisma.buildyChat.update({ where: { id }, data: { alerts } });
    await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_ALERT', resource: kind === 'application' ? 'explorer:' + (record as { code: string }).code : 'buildy-chat:' + id,
        metadata: JSON.stringify({ to: admins.length }) } });
    void pingStaff(kind, id);
    return { status: 200 as const, alerts: await namedAlerts(alerts) };
}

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
    const chat = await prisma.buildyChat.findUnique({ where: { id }, select: { id: true } });
    if (!chat) return 404 as const;
    await prisma.$transaction([
        prisma.notification.deleteMany({ where: { data: { contains: '"/admin/buildy/inbox/' + id + '"' } } }),
        prisma.buildyChat.delete({ where: { id } }),
    ]);
    await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_CHAT_DELETE', resource: 'buildy-chat:' + id } });
    void pingStaff('enquiry', id);
    return 200 as const;
}

/** Privacy notice: enquiry chats are kept 12 months after the last message. */
export async function deleteOldBuildyChats(): Promise<number> {
    const { count } = await prisma.buildyChat.deleteMany({ where: { lastMessageAt: { lt: new Date(Date.now() - 365 * 864e5) } } });
    return count;
}
