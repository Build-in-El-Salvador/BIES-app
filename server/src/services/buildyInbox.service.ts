// Staff → Buildy → Inbox: every WhatsApp chat on the BIES number, read and
// answered from the app. Explorer applicants' chats live with their
// applications (explorer.service.ts); everyone else's (general enquiries) is
// a BuildyChat here. Buildy never answers an enquiry itself: staff do, from
// the app or the WhatsApp Business app on the phone (whose messages arrive
// as echoes and join the chat).
//
// WhatsApp only takes free-form replies within 24 hours of the person's last
// message. An enquiry older than that is answered from the phone, where the
// WhatsApp Business app has no such limit.

import prisma from '../lib/prisma';
import { createNotification } from './notification.service';
import { normal } from './explorerInterview';
import { sendText, voiceTranscript, type Echo, type Inbound } from './whatsappCloud';

export const WINDOW_MS = 23.5 * 60 * 60 * 1000; // a margin inside WhatsApp's 24 hours
/** At most one "new message" notification per chat in this time. */
const NOTIFY_EVERY_MS = 60 * 60 * 1000;
export const windowOpen = (lastInboundAt: Date | null | undefined) => Boolean(lastInboundAt && Date.now() - lastInboundAt.getTime() < WINDOW_MS);

type Sender = { waId?: string | null; waUserId?: string | null };
export async function findChat(sender: Sender) {
    const who = [sender.waUserId ? { waUserId: sender.waUserId } : null, sender.waId ? { waId: sender.waId } : null].filter(Boolean) as object[];
    if (!who.length) return null;
    return prisma.buildyChat.findFirst({ where: { OR: who }, orderBy: { lastMessageAt: 'desc' } });
}

/** Tell admins about a new message, at most once an hour per chat, without its text. */
export async function notifyNewMessage(name: string, link: string, notifiedAt: Date | null, mark: (at: Date) => Promise<unknown>) {
    if (notifiedAt && Date.now() - notifiedAt.getTime() < NOTIFY_EVERY_MS) return;
    await mark(new Date());
    const admins = await prisma.user.findMany({ where: { isAdmin: true }, select: { id: true } });
    for (const admin of admins) {
        await createNotification({ userId: admin.id, type: 'SYSTEM', title: 'New WhatsApp message', body: (name || 'Someone') + ' wrote to the BIES WhatsApp number.', data: { link } }).catch(() => {});
    }
}

/** A message from someone who isn't an Explorer applicant: into their chat, for staff. */
export async function recordEnquiry(inbound: Inbound, notify: boolean) {
    let chat = await findChat(inbound);
    chat = chat
        ? await prisma.buildyChat.update({ where: { id: chat.id }, data: {
            lastInboundAt: inbound.at, lastMessageAt: new Date(), name: inbound.name || chat.name,
            waUserId: chat.waUserId ?? inbound.waUserId, waId: chat.waId ?? inbound.waId,
        } })
        : await prisma.buildyChat.create({ data: { waUserId: inbound.waUserId, waId: inbound.waId, name: inbound.name, lastInboundAt: inbound.at, lastMessageAt: new Date() } });
    let body = inbound.text || '[' + (inbound.type || 'message') + ']';
    if (inbound.type === 'audio') {
        const transcript = await voiceTranscript(inbound.id);
        body = transcript ? '🎤 ' + transcript : '🎤 [voice note, no transcript]';
    }
    await prisma.buildyChatMessage.create({ data: { chatId: chat.id, direction: 'in', author: 'contact', body, waMessageId: inbound.id } });
    if (notify) await notifyNewMessage(chat.name, '/admin/buildy/inbox/' + chat.id, chat.notifiedAt,
        (at) => prisma.buildyChat.update({ where: { id: chat!.id }, data: { notifiedAt: at } }));
    return chat;
}

/** What Buildy sent someone who isn't an applicant (an unmatched code): kept in their chat. */
export async function recordBuildyNote(chatId: string, body: string, result: { id?: string; delivery: string; error?: string }) {
    await prisma.buildyChatMessage.create({ data: { chatId, direction: 'out', author: 'buildy', body, waMessageId: result.id ?? null, delivery: result.delivery, error: result.error || '' } });
}

/** A message sent from the WhatsApp Business app to someone who isn't an applicant. */
export async function recordEnquiryEcho(echo: Echo, automatic: boolean) {
    const chat = await findChat(echo) ?? await prisma.buildyChat.create({ data: { waUserId: echo.waUserId, waId: echo.waId, lastMessageAt: new Date() } });
    await prisma.buildyChatMessage.create({ data: { chatId: chat.id, direction: 'out', author: automatic ? 'auto' : 'team', body: echo.text, waMessageId: echo.id, delivery: 'sent' } });
    await prisma.buildyChat.update({ where: { id: chat.id }, data: { lastMessageAt: new Date() } });
}

/** Staff's reply from the app. Outside the 24-hour window it can only go from the phone. */
export async function replyToChat(id: string, adminId: string, text: string) {
    const chat = await prisma.buildyChat.findUnique({ where: { id } });
    if (!chat) return { status: 404 as const };
    if (!windowOpen(chat.lastInboundAt)) return { status: 409 as const };
    const result = await sendText({ waId: chat.waId, waUserId: chat.waUserId }, text);
    const data = { chatId: chat.id, direction: 'out', author: 'team', sentById: adminId, body: text, waMessageId: result.id ?? null, delivery: result.delivery, error: result.error || '' };
    // Its echo may have been recorded first; this record wins.
    if (result.id) await prisma.buildyChatMessage.upsert({ where: { waMessageId: result.id }, create: data, update: { author: 'team', sentById: adminId, body: text } });
    else await prisma.buildyChatMessage.create({ data });
    await prisma.buildyChat.update({ where: { id }, data: { lastMessageAt: new Date(), seenAt: new Date() } });
    await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_CHAT_REPLY', resource: 'buildy-chat:' + id, metadata: JSON.stringify({ delivery: result.delivery }) } });
    return { status: 200 as const, delivery: { delivery: result.delivery, error: result.error || '' } };
}

/** Names of the admins who wrote messages, for the thread. */
export async function senderNames(ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (!wanted.length) return new Map<string, string>();
    const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, profile: { select: { name: true } } } });
    return new Map(users.map(u => [u.id, u.profile?.name || '']));
}

export async function getChat(id: string) {
    const chat = await prisma.buildyChat.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!chat) return null;
    const names = await senderNames(chat.messages.map(m => m.sentById));
    const { waUserId: _user, notifiedAt: _notified, messages, ...rest } = chat;
    await prisma.buildyChat.update({ where: { id }, data: { seenAt: new Date() } });
    return {
        ...rest,
        number: chat.waId ? '+' + chat.waId : '',
        windowOpen: windowOpen(chat.lastInboundAt),
        messages: messages.map(({ sentById, ...m }) => ({ ...m, sentBy: sentById ? names.get(sentById) || '' : '' })),
    };
}

export type InboxFilter = 'reply' | 'enquiries' | 'all';

/**
 * The inbox: enquiries and Explorer applicants' chats, newest first. A chat
 * needs a reply when the last message is theirs and Buildy isn't the one
 * talking to them (an interview in progress that staff haven't taken over).
 */
export async function listInbox(filter: InboxFilter, query: string) {
    const [chats, apps] = await Promise.all([
        prisma.buildyChat.findMany({ orderBy: { lastMessageAt: 'desc' }, take: 300, include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } } }),
        filter === 'enquiries' ? [] : prisma.explorerApplication.findMany({ where: { status: { not: 'awaiting' } }, orderBy: { updatedAt: 'desc' }, take: 300, include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } } }),
    ]);
    const rows = [
        ...chats.map(chat => {
            const last = chat.messages[0];
            return { kind: 'enquiry' as const, id: chat.id, name: chat.name || (chat.waId ? '+' + chat.waId : ''), status: '', withStaff: true,
                lastAt: last?.createdAt ?? chat.lastMessageAt, preview: last?.body ?? '', lastFrom: last?.direction ?? '',
                unread: Boolean(chat.lastInboundAt && (!chat.seenAt || chat.lastInboundAt > chat.seenAt)), windowOpen: windowOpen(chat.lastInboundAt) };
        }),
        ...apps.filter(app => app.messages.length).map(app => {
            const last = app.messages[0]!;
            const buildyTalking = app.status === 'interview' && !app.withStaff;
            return { kind: 'application' as const, id: app.id, name: app.name, status: app.status, withStaff: !buildyTalking,
                lastAt: last.createdAt, preview: last.body, lastFrom: last.direction,
                unread: !buildyTalking && Boolean(app.lastInboundAt && (!app.seenAt || app.lastInboundAt > app.seenAt)), windowOpen: windowOpen(app.lastInboundAt) };
        }),
    ].map(row => ({ ...row, needsReply: row.withStaff && row.lastFrom === 'in', preview: row.preview.slice(0, 140) }))
        .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
    const q = normal(query || '');
    const shown = rows.filter(row => (filter !== 'reply' || row.needsReply) && (!q || normal(row.name).includes(q)));
    return {
        counts: { reply: rows.filter(r => r.needsReply).length, enquiries: chats.length, all: rows.length },
        chats: shown.slice(0, 200).map(({ lastFrom: _from, ...row }) => row),
    };
}

/** Privacy notice: enquiry chats are kept 12 months after the last message. */
export async function deleteOldBuildyChats(): Promise<number> {
    const { count } = await prisma.buildyChat.deleteMany({ where: { lastMessageAt: { lt: new Date(Date.now() - 365 * 864e5) } } });
    return count;
}
