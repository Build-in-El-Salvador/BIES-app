/**
 * The calls Explorer applicants book on Calendly, read with the BIES Calendly
 * token and shown under "Call link sent": against a real SQLite database built
 * from the repo's migrations, with Calendly's API as a stand-in.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-calendly-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.CALENDLY_TOKEN = 'calendly-test-token';
    return { dir };
});

import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import http from 'http';
import express from 'express';
import prisma from '../lib/prisma';
import explorerAdmin from '../routes/explorerAdmin';
import { DEFAULT_CALL_LINK } from '../services/explorer.service';
import { bookingLink, bookingUpdate, readBooking, resetCalendlyCache, schedulingPage, syncCalendlyBookings, type CallFields } from '../services/calendly';

const API = 'https://api.calendly.com';
const USER = API + '/users/U1';
const ORG = API + '/organizations/O1';
const CALL_TYPE = API + '/event_types/MEMBERSHIP';
const SPONSOR_TYPE = API + '/event_types/SPONSOR';

interface FakeEvent { uri: string; status: string; start_time: string; end_time: string; event_type: string; updated_at: string; event_memberships: { user_name: string }[]; cancellation?: { created_at: string } }
interface FakeInvitee { uri: string; email: string; status: string; created_at: string; updated_at: string; rescheduled?: boolean; tracking: { utm_content: string | null }; cancellation?: { created_at: string } }
const events: FakeEvent[] = [];
const invitees = new Map<string, FakeInvitee[]>();
const asked: string[] = [];
const realFetch = globalThis.fetch;
let base = '';
let server: http.Server;
let adminId = '';

function event(id: string, type: string, start: string, invitee: Omit<FakeInvitee, 'uri' | 'status' | 'updated_at'>) {
    const uri = API + '/scheduled_events/' + id;
    const end = new Date(new Date(start).getTime() + 30 * 60_000).toISOString();
    events.push({ uri, status: 'active', start_time: start, end_time: end, event_type: type, updated_at: invitee.created_at, event_memberships: [{ user_name: 'Test Host' }] });
    invitees.set(id, [{ ...invitee, uri: uri + '/invitees/' + id + '-1', status: 'active', updated_at: invitee.created_at }]);
}

/** As Calendly does when someone cancels: the event and its invitee are canceled, and the event's updated_at moves. */
function cancel(id: string, at: string, rescheduled = false) {
    const e = events.find(x => x.uri.endsWith('/' + id))!;
    Object.assign(e, { status: 'canceled', updated_at: at, cancellation: { created_at: at } });
    for (const i of invitees.get(id)!) Object.assign(i, { status: 'canceled', updated_at: at, rescheduled, cancellation: { created_at: at } });
}

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
    adminId = (await prisma.user.create({ data: { nostrPubkey: 'e'.repeat(64), isAdmin: true } })).id;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
        const u = new URL(String(url));
        if (u.origin !== API) return realFetch(url, init);
        asked.push(u.pathname + u.search);
        if (new Headers(init?.headers).get('Authorization') !== 'Bearer calendly-test-token') return new Response('{}', { status: 401 });
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
        if (u.pathname === '/users/me') return json({ resource: { uri: USER, current_organization: ORG } });
        // A member's token, not an admin's: only its own events.
        if (u.pathname === '/scheduled_events' && u.searchParams.get('organization')) return json({ title: 'Permission Denied' }, 403);
        if (u.pathname === '/event_types') return json({ collection: [
            { uri: CALL_TYPE, scheduling_url: 'https://calendly.com/buildinelsalvador/bies-membership-interview' },
            { uri: SPONSOR_TYPE, scheduling_url: 'https://calendly.com/buildinelsalvador/sponsor-call' },
        ], pagination: { next_page: null } });
        if (u.pathname === '/scheduled_events') {
            expect(u.searchParams.get('user')).toBe(USER);
            const since = new Date(u.searchParams.get('min_start_time')!).getTime();
            return json({ collection: events.filter(e => new Date(e.start_time).getTime() >= since), pagination: { next_page: null } });
        }
        const m = /^\/scheduled_events\/([^/]+)\/invitees$/.exec(u.pathname);
        if (m) return json({ collection: invitees.get(m[1]!) ?? [], pagination: { next_page: null } });
        return json({}, 404);
    }) as typeof fetch;

    const app = express();
    app.use(express.json());
    app.use('/api/admin/explorer', (req, _res, next) => { req.user = { id: adminId } as typeof req.user; next(); }, explorerAdmin);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
    globalThis.fetch = realFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true });
});

beforeEach(async () => {
    events.length = 0; invitees.clear(); asked.length = 0;
    resetCalendlyCache();
    await prisma.auditLog.deleteMany({});
    await prisma.explorerMessage.deleteMany({});
    await prisma.explorerApplication.deleteMany({});
});

const admin = (route: string, init?: RequestInit) => realFetch(base + '/api/admin/explorer' + route, { ...init, headers: { 'Content-Type': 'application/json' } });
const apply = (code: string, name: string, email: string, status: string) =>
    prisma.explorerApplication.create({ data: { code, name, email, phone: '+50370000000', status, consentAt: new Date('2026-12-01T12:00:00Z'), createdAt: new Date('2026-12-01T12:00:00Z') } });
const SINCE = new Date('2026-12-01T00:00:00Z');

describe('the call link', () => {
    it('fills in their name and email on Calendly, and carries the application code', () => {
        const link = bookingLink(DEFAULT_CALL_LINK, { code: 'EXP-ABC123', name: 'Ana Rivera', email: 'ana@example.org' });
        const url = new URL(link);
        expect(url.origin + url.pathname).toBe(DEFAULT_CALL_LINK);
        expect(Object.fromEntries(url.searchParams)).toEqual({ name: 'Ana Rivera', email: 'ana@example.org', utm_source: 'buildy', utm_content: 'EXP-ABC123' });
        // Kept in a message that must keep the call link.
        expect(link.includes(DEFAULT_CALL_LINK)).toBe(true);
    });

    it('leaves another scheduler’s link as it is', () => {
        expect(bookingLink('https://cal.com/bies/call', { code: 'EXP-ABC123', name: 'Ana', email: 'a@example.org' })).toBe('https://cal.com/bies/call');
        expect(bookingLink('not a link', { code: 'EXP-ABC123', name: 'Ana', email: 'a@example.org' })).toBe('not a link');
    });

    it('compares scheduling pages without the query or a trailing slash', () => {
        expect(schedulingPage('https://www.calendly.com/BuildInElSalvador/bies-membership-interview/?x=1')).toBe('calendly.com/buildinelsalvador/bies-membership-interview');
    });
});

describe('a booking on an application', () => {
    const none: CallFields = { callInvitee: '', callStartAt: null, callEndAt: null, callBookedAt: null, callHost: '', callCanceledAt: null };
    const at = (iso: string) => new Date(iso);
    const booking = (invitee: string, start: string, booked: string, canceled: string | null = null) => ({
        invitee, code: '', email: '', eventType: '', start: at(start), end: at(start), bookedAt: at(booked), canceledAt: canceled ? at(canceled) : null, host: 'Host',
    });

    it('records a new booking, then nothing until it changes', () => {
        const first = bookingUpdate(none, booking('i1', '2026-12-20T15:00:00Z', '2026-12-10T10:00:00Z'))!;
        expect(first).toMatchObject({ callInvitee: 'i1', callStartAt: at('2026-12-20T15:00:00Z'), callHost: 'Host', callCanceledAt: null });
        expect(bookingUpdate(first, booking('i1', '2026-12-20T15:00:00Z', '2026-12-10T10:00:00Z'))).toBeNull();
    });

    it('moves to a newer booking, keeps a cancellation only for the booking shown, and prefers one still on', () => {
        const first = bookingUpdate(none, booking('i1', '2026-12-20T15:00:00Z', '2026-12-10T10:00:00Z'))!;
        const newer = bookingUpdate(first, booking('i2', '2026-12-22T15:00:00Z', '2026-12-11T10:00:00Z'))!;
        expect(newer.callInvitee).toBe('i2');
        // The old one's cancellation (a reschedule) doesn't touch the new one, nor does an older booking.
        expect(bookingUpdate(newer, booking('i1', '2026-12-20T15:00:00Z', '2026-12-10T10:00:00Z', '2026-12-11T10:00:00Z'))).toBeNull();
        expect(bookingUpdate(newer, booking('i1', '2026-12-20T15:00:00Z', '2026-12-10T10:00:00Z'))).toBeNull();
        const canceled = bookingUpdate(newer, booking('i2', '2026-12-22T15:00:00Z', '2026-12-11T10:00:00Z', '2026-12-12T09:00:00Z'))!;
        expect(canceled).toMatchObject({ callInvitee: 'i2', callCanceledAt: at('2026-12-12T09:00:00Z'), callStartAt: at('2026-12-22T15:00:00Z') });
        // Booked again after canceling.
        expect(bookingUpdate(canceled, booking('i3', '2026-12-23T15:00:00Z', '2026-12-12T10:00:00Z'))).toMatchObject({ callInvitee: 'i3', callCanceledAt: null });
    });

    it('reads the code only from Buildy’s link', () => {
        const e = { uri: 'e', status: 'active', start_time: '2026-12-20T15:00:00Z', end_time: '2026-12-20T15:30:00Z', event_type: 't', updated_at: 'x' };
        const i = { uri: 'i', email: 'Ana@Example.org', status: 'active', created_at: '2026-12-10T10:00:00Z', updated_at: 'x' };
        expect(readBooking(e, { ...i, tracking: { utm_content: 'exp-abc123' } })).toMatchObject({ code: 'EXP-ABC123', email: 'ana@example.org', canceledAt: null });
        expect(readBooking(e, { ...i, tracking: { utm_content: 'newsletter' } })?.code).toBe('');
        expect(readBooking({ ...e, start_time: 'soon' }, i)).toBeNull();
    });
});

describe('reading Calendly', () => {
    it('matches bookings by code, else by email for the membership call, and follows reschedules and cancellations', async () => {
        const ana = await apply('EXP-AAAAAA', 'Ana Rivera', 'ana@example.org', 'scheduled');
        const ben = await apply('EXP-BBBBBB', 'Ben Cruz', 'ben@example.org', 'scheduled');
        const carla = await apply('EXP-CCCCCC', 'Carla Diaz', 'carla@example.org', 'review');
        // Ana booked with another email, from Buildy's link; Ben with the same email, from a link without the code.
        event('E1', CALL_TYPE, '2026-12-20T15:00:00Z', { email: 'ana.work@example.org', created_at: '2026-12-10T10:00:00Z', tracking: { utm_content: 'EXP-AAAAAA' } });
        event('E2', CALL_TYPE, '2026-12-21T16:00:00Z', { email: 'Ben@Example.org', created_at: '2026-12-10T11:00:00Z', tracking: { utm_content: null } });
        // Carla booked a sponsor call, not the membership call; a stranger booked the membership call.
        event('E3', SPONSOR_TYPE, '2026-12-21T17:00:00Z', { email: 'carla@example.org', created_at: '2026-12-10T12:00:00Z', tracking: { utm_content: null } });
        event('E4', CALL_TYPE, '2026-12-21T18:00:00Z', { email: 'nobody@example.org', created_at: '2026-12-10T13:00:00Z', tracking: { utm_content: null } });

        expect(await syncCalendlyBookings(SINCE, DEFAULT_CALL_LINK)).toBe(2);
        const read = (id: string) => prisma.explorerApplication.findUniqueOrThrow({ where: { id } });
        expect(await read(ana.id)).toMatchObject({ callStartAt: new Date('2026-12-20T15:00:00Z'), callEndAt: new Date('2026-12-20T15:30:00Z'),
            callBookedAt: new Date('2026-12-10T10:00:00Z'), callHost: 'Test Host', callCanceledAt: null });
        expect((await read(ben.id)).callStartAt).toEqual(new Date('2026-12-21T16:00:00Z'));
        expect((await read(carla.id)).callStartAt).toBeNull();
        expect((await prisma.auditLog.findMany({ orderBy: { resource: 'asc' } })).map(a => [a.action, a.resource, JSON.parse(a.metadata!).matched]))
            .toEqual([['EXPLORER_CALL_BOOKED', 'explorer:EXP-AAAAAA', 'code'], ['EXPLORER_CALL_BOOKED', 'explorer:EXP-BBBBBB', 'email']]);

        // Nothing changed at Calendly: no invitee is read again.
        asked.length = 0;
        expect(await syncCalendlyBookings(SINCE, DEFAULT_CALL_LINK)).toBe(0);
        expect(asked.filter(a => a.includes('/invitees'))).toEqual([]);

        // Ana moves her call; Ben cancels his.
        cancel('E1', '2026-12-11T09:00:00Z', true);
        event('E5', CALL_TYPE, '2026-12-23T15:00:00Z', { email: 'ana.work@example.org', created_at: '2026-12-11T09:00:00Z', tracking: { utm_content: 'EXP-AAAAAA' } });
        cancel('E2', '2026-12-11T10:00:00Z');
        // Ana's old booking canceled then her new one recorded, and Ben's cancellation.
        expect(await syncCalendlyBookings(SINCE, DEFAULT_CALL_LINK)).toBe(3);
        expect(await read(ana.id)).toMatchObject({ callStartAt: new Date('2026-12-23T15:00:00Z'), callCanceledAt: null });
        expect(await read(ben.id)).toMatchObject({ callStartAt: new Date('2026-12-21T16:00:00Z'), callCanceledAt: new Date('2026-12-11T10:00:00Z') });
    });

    it('matches a booking made with the right email once staff correct a typo in the application’s', async () => {
        // The link was sent without the code (before 16 Dec), and the form had the email wrong.
        const dana = await apply('EXP-DDDDDD', 'Lopez Lopez', 'dana@gmial.com', 'scheduled');
        event('E1', CALL_TYPE, '2026-12-20T15:00:00Z', { email: 'dana@gmail.com', created_at: '2026-12-10T10:00:00Z', tracking: { utm_content: null } });
        expect(await syncCalendlyBookings(SINCE, DEFAULT_CALL_LINK)).toBe(0);
        expect((await admin('/' + dana.id + '/details', { method: 'PUT', body: JSON.stringify({ name: 'Dana Lopez', email: 'dana@gmail.com' }) })).status).toBe(200);
        // The booking was already read, unchanged at Calendly: it's read again after the correction.
        expect(await syncCalendlyBookings(SINCE, DEFAULT_CALL_LINK)).toBe(1);
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: dana.id } })).callStartAt).toEqual(new Date('2026-12-20T15:00:00Z'));
    });

    it('leaves an earlier call’s booking out once the call link went again', async () => {
        const eve = await apply('EXP-EEEEEE', 'Eve Again', 'eve@example.org', 'scheduled');
        await prisma.explorerApplication.update({ where: { id: eve.id }, data: { callSince: new Date('2026-12-15T00:00:00Z') } });
        event('E1', CALL_TYPE, '2026-12-14T15:00:00Z', { email: 'eve@example.org', created_at: '2026-12-10T10:00:00Z', tracking: { utm_content: 'EXP-EEEEEE' } });
        expect(await syncCalendlyBookings(SINCE, DEFAULT_CALL_LINK)).toBe(0);
        event('E2', CALL_TYPE, '2026-12-22T15:00:00Z', { email: 'eve@example.org', created_at: '2026-12-16T10:00:00Z', tracking: { utm_content: null } });
        expect(await syncCalendlyBookings(SINCE, DEFAULT_CALL_LINK)).toBe(1);
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: eve.id } })).callStartAt).toEqual(new Date('2026-12-22T15:00:00Z'));
    });

    it('shows the booking on the application and in the list, with their own call link', async () => {
        const ana = await apply('EXP-AAAAAA', 'Ana Rivera', 'ana@example.org', 'scheduled');
        event('E1', CALL_TYPE, '2026-12-20T15:00:00Z', { email: 'ana@example.org', created_at: '2026-12-10T10:00:00Z', tracking: { utm_content: 'EXP-AAAAAA' } });
        await syncCalendlyBookings(SINCE, DEFAULT_CALL_LINK);

        const page = await (await admin('/' + ana.id)).json();
        expect(page).toMatchObject({ callStartAt: '2026-12-20T15:00:00.000Z', callCanceledAt: null, callHost: 'Test Host', calendly: true });
        expect(page.callLink).toBe(DEFAULT_CALL_LINK + '?name=Ana+Rivera&email=ana%40example.org&utm_source=buildy&utm_content=EXP-AAAAAA');
        expect(page).not.toHaveProperty('callInvitee');
        const list = await (await admin('/?filter=scheduled')).json();
        expect(list.applications[0]).toMatchObject({ id: ana.id, callStartAt: '2026-12-20T15:00:00.000Z', callCanceledAt: null });
        const settings = await (await admin('/settings')).json();
        expect(settings.calendly).toMatchObject({ configured: true });
    });

    it('sends the call link with their details when the team sends it, and still lets them take the details out', async () => {
        const carla = await apply('EXP-CCCCCC', 'Carla Diaz', 'carla@example.org', 'review');
        const res = await admin('/' + carla.id + '/approve', { method: 'POST', body: JSON.stringify({}) });
        expect(res.status).toBe(200);
        const held = await prisma.explorerMessage.findFirstOrThrow({ where: { applicationId: carla.id } });
        expect(held.body).toContain(DEFAULT_CALL_LINK + '?name=Carla+Diaz&email=carla%40example.org&utm_source=buildy&utm_content=EXP-CCCCCC');

        const dana = await apply('EXP-DDDDDD', 'Dana Ruiz', 'dana@example.org', 'review');
        const plain = await admin('/' + dana.id + '/approve', { method: 'POST', body: JSON.stringify({ text: 'Hi Dana, book here: ' + DEFAULT_CALL_LINK }) });
        expect(plain.status).toBe(200);
        const gone = await admin('/' + carla.id + '/approve', { method: 'POST', body: JSON.stringify({ text: 'No link' }) });
        expect(gone.status).not.toBe(200);
    });

    it('records nothing, and says why, when Calendly refuses the token', async () => {
        await apply('EXP-AAAAAA', 'Ana Rivera', 'ana@example.org', 'scheduled');
        process.env.CALENDLY_TOKEN = 'revoked';
        try {
            await expect(syncCalendlyBookings(SINCE, DEFAULT_CALL_LINK)).rejects.toThrow('Calendly answered 401');
        } finally {
            process.env.CALENDLY_TOKEN = 'calendly-test-token';
        }
    });
});
