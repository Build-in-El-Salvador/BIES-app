// The admins behind Staff → Buildy and the CRM: who they are, by name, and
// telling the screens they have open that something changed.

import prisma from '../lib/prisma';
import { getOnlineUserIds, sendToUser } from './websocket.service';

/** Tell admins' open inbox and chat screens that a chat changed, so they show it as it happens. */
export async function pingStaff(kind: 'enquiry' | 'application' | 'person' | 'lead', id: string) {
    try {
        const online = getOnlineUserIds();
        if (!online.length) return;
        const admins = await prisma.user.findMany({ where: { id: { in: online }, isAdmin: true }, select: { id: true } });
        for (const admin of admins) sendToUser(admin.id, { type: 'buildy_chat', kind, id });
    } catch { /* screens catch up on their next load */ }
}

/** Names of the admins who wrote messages, for the thread. */
export async function senderNames(ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (!wanted.length) return new Map<string, string>();
    const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, profile: { select: { name: true } } } });
    return new Map(users.map(u => [u.id, u.profile?.name || '']));
}

const active = { isAdmin: true, isBanned: false, deletedAt: null };

/** The ones among `ids` who are admins now. */
export async function adminsAmong(ids: string[]) {
    if (!ids.length) return [];
    return (await prisma.user.findMany({ where: { id: { in: [...new Set(ids)] }, ...active }, select: { id: true } })).map(u => u.id);
}

export const everyAdmin = async () => (await prisma.user.findMany({ where: active, select: { id: true } })).map(u => u.id);

/** The admins who can see Staff → Buildy, for "Alert a team member". */
export async function staffTeam(selfId: string) {
    const users = await prisma.user.findMany({ where: active, select: { id: true, profile: { select: { name: true } } } });
    return users.map(u => ({ id: u.id, name: u.profile?.name || '', me: u.id === selfId }))
        .sort((a, b) => Number(a.me) - Number(b.me) || a.name.localeCompare(b.name));
}
