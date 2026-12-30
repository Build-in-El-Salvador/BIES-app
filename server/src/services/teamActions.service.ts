// Team actions: an admin alerts others about an applicant, a WhatsApp chat, a
// media lead or someone in the CRM, and they answer each other there. Each message is a
// notification (pushed to their phone), a bell on the row in the lists and a
// box at the top of the page, for the people it's for, until they mark it as
// done or answer. Everything stays in the page's Team actions. Nothing here
// goes to the person it's about.
//
// An Explorer application and its CRM record are the same person, so both
// pages show the same threads. The CRM record shows its media leads' threads too.

import type { Prisma, StaffAlert, StaffAlertTo } from '@prisma/client';
import prisma from '../lib/prisma';
import { createNotification } from './notification.service';
import { adminsAmong, pingStaff, senderNames } from './staffTeam.service';

export type AlertKind = 'application' | 'enquiry' | 'person' | 'lead';
type Alert = StaffAlert & { to: StaffAlertTo[] };
type Target = Pick<StaffAlert, 'applicationId' | 'chatId' | 'personId' | 'leadId'>;

const inOrder = { orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }], include: { to: true } };

/** Where a page's alerts are: an application's include its CRM record's, and the other way round. */
async function about(kind: AlertKind, id: string): Promise<Prisma.StaffAlertWhereInput> {
    if (kind === 'enquiry') return { chatId: id };
    if (kind === 'lead') return { leadId: id };
    if (kind === 'application') return { OR: [{ applicationId: id }, { person: { explorerApplicationId: id } }] };
    const person = await prisma.crmPerson.findUnique({ where: { id }, select: { explorerApplicationId: true } });
    return { OR: [{ personId: id }, { lead: { crmPersonId: id } }, ...(person?.explorerApplicationId ? [{ applicationId: person.explorerApplicationId }] : [])] };
}

/** The page's threads, the newest message first, as `me` sees them. */
export async function teamActions(kind: AlertKind, id: string, me: string) {
    const alerts = await prisma.staffAlert.findMany({ where: await about(kind, id), ...inOrder });
    if (!alerts.length) return [];
    const names = await senderNames(alerts.flatMap(a => [a.byId, ...a.to.map(t => t.userId)]));
    const who = (userId: string) => ({ name: names.get(userId) || '', me: userId === me });
    const threads = new Map<string, Alert[]>();
    for (const a of alerts) threads.set(a.threadId, [...(threads.get(a.threadId) ?? []), a]);
    return [...threads.values()].map(items => {
        const to = items.flatMap(a => a.to);
        const done = to.filter(t => t.state === 'done' && t.doneAt).sort((a, b) => b.doneAt!.getTime() - a.doneAt!.getTime())[0];
        const mine = items.filter(a => a.to.some(t => t.userId === me && t.state === 'open')).at(-1);
        return {
            id: items[0]!.threadId,
            items: items.map(a => ({ id: a.id, by: who(a.byId), to: a.to.map(t => who(t.userId)), note: a.note, at: a.createdAt })),
            waiting: [...new Set(to.filter(t => t.state === 'open').map(t => t.userId))].map(who),
            done: done ? { by: who(done.userId), at: done.doneAt } : null,
            // The message waiting for me, if there is one: the box at the top of the page.
            mine: mine?.id ?? null,
            // Who a reply from me goes to.
            replyTo: recipients(mine ? items.slice(0, items.indexOf(mine) + 1) : items, me).map(who),
        };
    }).sort((a, b) => b.items.at(-1)!.at.getTime() - a.items.at(-1)!.at.getTime());
}

/** The threads as one flat list, for older apps (they show who was asked, by name). */
export const flatAlerts = (threads: Awaited<ReturnType<typeof teamActions>>) => threads.flatMap(t => t.items)
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map(i => ({ by: i.by.name, to: i.to.map(t => t.name), note: i.note, at: i.at.toISOString() }));

/** A reply goes to whoever wrote last, other than me; to the people I asked, when only I have written. */
function recipients(items: Alert[], me: string): string[] {
    const other = [...items].reverse().find(a => a.byId !== me);
    return other ? [other.byId] : items.at(-1)!.to.map(t => t.userId);
}

export interface Bells { applications: Map<string, string>; chats: Map<string, string>; people: Map<string, string>; leads: Map<string, string> }
/** What's waiting for this admin, by id, with the name of whoever asked: the bells in the lists. */
export async function bellsFor(userId: string): Promise<Bells> {
    const open = await prisma.staffAlertTo.findMany({
        where: { userId, state: 'open' }, orderBy: { alert: { createdAt: 'asc' } },
        select: { alert: { select: { applicationId: true, chatId: true, personId: true, leadId: true, byId: true, lead: { select: { crmPersonId: true } } } } },
    });
    const bells: Bells = { applications: new Map(), chats: new Map(), people: new Map(), leads: new Map() };
    if (!open.length) return bells;
    const names = await senderNames(open.map(o => o.alert.byId));
    // An application's bell is on their CRM row too, and the other way round.
    const linked = await prisma.crmPerson.findMany({
        where: { OR: [{ id: { in: open.flatMap(o => o.alert.personId ?? []) } }, { explorerApplicationId: { in: open.flatMap(o => o.alert.applicationId ?? []) } }] },
        select: { id: true, explorerApplicationId: true },
    });
    for (const { alert } of open) {
        const name = names.get(alert.byId) || '';
        if (alert.chatId) bells.chats.set(alert.chatId, name);
        if (alert.leadId) bells.leads.set(alert.leadId, name);
        if (alert.lead?.crmPersonId) bells.people.set(alert.lead.crmPersonId, name);
        const person = linked.find(p => p.id === alert.personId || (alert.applicationId && p.explorerApplicationId === alert.applicationId));
        const applicationId = alert.applicationId ?? person?.explorerApplicationId;
        if (applicationId) bells.applications.set(applicationId, name);
        if (person) bells.people.set(person.id, name);
    }
    return bells;
}

async function subject(target: Target) {
    if (target.applicationId) {
        const app = await prisma.explorerApplication.findUnique({ where: { id: target.applicationId }, select: { name: true, code: true } });
        return app && { kind: 'application' as const, id: target.applicationId, name: app.name, link: '/admin/buildy/explorer/' + target.applicationId, resource: 'explorer:' + app.code };
    }
    if (target.chatId) {
        const chat = await prisma.buildyChat.findUnique({ where: { id: target.chatId }, select: { name: true, waId: true } });
        return chat && { kind: 'enquiry' as const, id: target.chatId, name: chat.name || (chat.waId ? '+' + chat.waId : 'someone'), link: '/admin/buildy/inbox/' + target.chatId, resource: 'buildy-chat:' + target.chatId };
    }
    if (target.leadId) {
        const lead = await prisma.mediaLead.findUnique({ where: { id: target.leadId }, select: { name: true, business: true, code: true } });
        return lead && { kind: 'lead' as const, id: target.leadId, name: lead.name + ' (' + lead.business + ')', link: '/admin/buildy/media-leads/' + target.leadId, resource: 'media-lead:' + lead.code };
    }
    const person = target.personId ? await prisma.crmPerson.findUnique({ where: { id: target.personId }, select: { name: true } }) : null;
    return person && { kind: 'person' as const, id: target.personId!, name: person.name, link: '/admin/crm/' + target.personId, resource: 'crm:' + target.personId };
}

/** The screens that show this person: the application's page and the CRM's. */
async function ping(target: Target) {
    if (target.chatId) { void pingStaff('enquiry', target.chatId); return; }
    if (target.leadId) { void pingStaff('lead', target.leadId); return; }
    const person = await prisma.crmPerson.findFirst({ where: target.applicationId ? { explorerApplicationId: target.applicationId } : { id: target.personId! }, select: { id: true, explorerApplicationId: true } });
    const applicationId = target.applicationId ?? person?.explorerApplicationId;
    if (applicationId) void pingStaff('application', applicationId);
    if (person) void pingStaff('person', person.id);
}

async function notify(to: string[], title: string, body: string, link: string) {
    for (const userId of to) await createNotification({ userId, type: 'SYSTEM', title, body, data: { link } }).catch(() => {});
}

/** Ask other admins to look at a chat, an application or someone in the CRM now. */
export async function alertTeam(kind: AlertKind, id: string, adminId: string, to: string[], note: string) {
    const person = kind === 'person' ? await prisma.crmPerson.findUnique({ where: { id }, select: { explorerApplicationId: true } }) : null;
    // Someone in the CRM who applied for Explorer: it's about their application.
    const target: Target = {
        applicationId: kind === 'application' ? id : person?.explorerApplicationId ?? null, chatId: kind === 'enquiry' ? id : null,
        personId: kind === 'person' && !person?.explorerApplicationId ? id : null, leadId: kind === 'lead' ? id : null,
    };
    const it = await subject(target);
    if (!it) return { status: 404 as const };
    const admins = await adminsAmong(to);
    if (!admins.length) return { status: 400 as const, error: 'Choose who to alert.' };
    const alert = await prisma.staffAlert.create({ data: { ...target, threadId: '', byId: adminId, note, to: { create: admins.map(userId => ({ userId })) } } });
    await prisma.staffAlert.update({ where: { id: alert.id }, data: { threadId: alert.id } });
    const sender = (await senderNames([adminId])).get(adminId) || 'An admin';
    const what = it.kind === 'application' ? 'review ' + it.name + '’s Explorer application' : it.kind === 'enquiry' ? 'look at ' + it.name + '’s WhatsApp chat' : it.kind === 'lead' ? 'look at the media lead ' + it.name : 'look at ' + it.name + ' in the CRM';
    await notify(admins, it.kind === 'application' ? 'Explorer application: ASAP' : it.kind === 'enquiry' ? 'WhatsApp chat: ASAP' : it.kind === 'lead' ? 'Media lead: ASAP' : 'CRM: ASAP',
        sender + ' wants you to ' + what + ' ASAP.' + (note ? '\n“' + note + '”' : ''), it.link);
    await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_ALERT', resource: it.resource, metadata: JSON.stringify({ to: admins.length }) } });
    await ping(target);
    const actions = await teamActions(kind, id, adminId);
    return { status: 200 as const, actions, alerts: flatAlerts(actions) };
}

const thread = async (alertId: string) => {
    const alert = await prisma.staffAlert.findUnique({ where: { id: alertId } });
    return alert ? prisma.staffAlert.findMany({ where: { threadId: alert.threadId }, ...inOrder }) : [];
};

/** The thread as far as the message they were looking at: one that came in since is still to be read. */
const upTo = (items: Alert[], alertId: string) => items.slice(0, items.findIndex(a => a.id === alertId) + 1);
/** What this admin still had to do in these, done. */
const settle = (items: Alert[], userId: string) =>
    prisma.staffAlertTo.updateMany({ where: { userId, state: 'open', alertId: { in: items.map(a => a.id) } }, data: { state: 'done', doneAt: new Date() } });

/** Answer a message in a thread: it goes back to whoever asked, though someone else has written since, and what I was asked is done. */
export async function replyToAlert(alertId: string, adminId: string, note: string) {
    const items = upTo(await thread(alertId), alertId);
    const it = items.length ? await subject(items[0]!) : null;
    if (!it) return { status: 404 as const };
    const to = await adminsAmong(recipients(items, adminId).filter(id => id !== adminId));
    if (!to.length) return { status: 400 as const, error: 'no_admin' };
    const { threadId, applicationId, chatId, personId, leadId } = items[0]!;
    await settle(items, adminId);
    await prisma.staffAlert.create({ data: { threadId, applicationId, chatId, personId, leadId, byId: adminId, note, to: { create: to.map(userId => ({ userId })) } } });
    const sender = (await senderNames([adminId])).get(adminId) || 'An admin';
    await notify(to, sender + ' replied about ' + it.name, '“' + note + '”', it.link);
    await prisma.auditLog.create({ data: { userId: adminId, action: 'BUILDY_ALERT_REPLY', resource: it.resource } });
    await ping(items[0]!);
    return { status: 200 as const };
}

/** I've dealt with it (my bell and the box go; the thread stays), or Undo. */
export async function markAlertDone(alertId: string, adminId: string, done: boolean) {
    const items = await thread(alertId);
    if (!items.some(a => a.to.some(t => t.userId === adminId))) return 404 as const;
    if (done) await settle(upTo(items, alertId), adminId);
    else await prisma.staffAlertTo.updateMany({ where: { alertId, userId: adminId, state: 'done' }, data: { state: 'open', doneAt: null } });
    await ping(items[0]!);
    return 200 as const;
}
