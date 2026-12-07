/**
 * The 1 Dec final review's server fixes, through the whole app in
 * production's mode (BIES_MEMBER_LIVE=1): switched-off features close their
 * endpoints, unknown membership is never read as "no", and the rest. The
 * Satlantis roster can't be read here, so membership is unknown for anyone
 * who isn't an admin, a moderator or granted access.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-final-review-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.BIES_MEMBER_LIVE = '1';
    delete process.env.BIES_MEMBER_TEST;
    // A roster source is configured but can't be read: membership is unknown.
    process.env.SATLANTIS_ROSTER_KEY_FILE = `${dir}/missing-roster-key`;
    delete process.env.SATLANTIS_MEMBERS_TOKEN;
    process.env.PORT = '0';
    process.env.RELAY_WHITELIST_PATH = `${dir}/relay/whitelist.txt`;
    process.env.BIES_CHAT_DELIVERY_DIR = `${dir}/spool`;
    process.env.CORS_ORIGIN = 'https://app.example.test';
    process.env.APP_PUBLIC_URL = 'https://app.example.test';
    process.env.TERMS_VERSION = '2026-10';
    process.env.NOSTR_RELAYS = 'ws://127.0.0.1:9';
    process.env.NOSTR_PUBLIC_RELAY = 'ws://127.0.0.1:9';
    // App Review's demo account: its address signs in with a fixed code.
    process.env.REVIEW_LOGIN_EMAIL = 'appreview@example.test';
    process.env.REVIEW_LOGIN_CODE = '424242';
    return { dir };
});

vi.mock('nostr-tools/pool', () => ({
    SimplePool: class {
        publish(urls: string[]) { return urls.map(() => Promise.resolve('')); }
        async querySync() { return []; }
        async get() { return null; }
        subscribeMany() { return { close() {} }; }
        close() {}
    },
}));
vi.mock('../services/nostr.service', async (original) => ({ ...(await original<object>()), publishRelayList: vi.fn(async () => null) }));
// The pushes that stop a ringing iPhone, recorded instead of sent.
const pushes = vi.hoisted(() => ({ callEnded: vi.fn(async (..._args: unknown[]) => {}) }));
vi.mock('../services/apns.service', async (original) => ({
    ...(await original<object>()), notifyCallEnded: pushes.callEnded, notifyIncomingCall: vi.fn(async () => {}),
}));

import { execSync } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import prisma from '../lib/prisma';
import { createSession, signAccessToken } from '../services/session.service';
import { hasMembershipException, refreshAccessExceptions } from '../services/memberAccess';
import { encryptPrivateKey } from '../services/crypto.service';
import { getFlags, setFlags, type FeatureFlags } from '../services/featureFlags.service';
import { attachWebSocketServer } from '../services/websocket.service';
import { createNotification, unreadNotificationCount } from '../services/notification.service';
import { noticeShown } from '../services/noticeKinds';
import { cache, cacheKey } from '../services/redis.service';
import { channelNotices } from '../services/communityAlerts';
import { voipRegistrations } from '../services/apns.service';
import { endExpiredRings } from '../routes/audioCalls';
import WebSocket from 'ws';

let server: http.Server;
let base: string;

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
    // Imported after the database exists: the app starts its background jobs on load.
    const { default: app } = await import(['..', 'index'].join('/'));
    server = http.createServer(app);
    attachWebSocketServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 120_000);

afterAll(async () => {
    server?.closeAllConnections(); server?.close();
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// The new app's header: answers as they are, without older clients' "food".
const LUMA = { 'X-BIES-Client': 'luma' };

async function call(method: string, url: string, { token, body, headers = LUMA }: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

type Person = { id: string; nostrPubkey: string; token: string; sessionId: string };
let counter = 0;
/** A member: `granted` has app access (an admin's grant); otherwise their membership is unknown. */
async function person({ admin = false, granted = false, isPublic = true, name = '', profile = {} as Record<string, unknown> } = {}): Promise<Person> {
    const secret = generateSecretKey();
    const nostrPubkey = getPublicKey(secret);
    const n = ++counter;
    const user = await prisma.user.create({ data: {
        nostrPubkey, email: `final${n}@example.test`, isAdmin: admin, role: admin ? 'ADMIN' : 'MEMBER',
        encryptedPrivkey: encryptPrivateKey(Buffer.from(secret).toString('hex')),
        termsVersion: '2026-10', termsAcceptedAt: new Date(),
        ...(granted ? { appAccessGrantedAt: new Date() } : {}),
        profile: { create: { name: name || `Final Person ${n}`, isPublic, ...profile } },
    } });
    if (admin || granted) await refreshAccessExceptions();
    const session = await createSession(user.id, 'native');
    return { id: user.id, nostrPubkey, sessionId: session.sessionId,
        token: signAccessToken({ id: user.id, role: user.role, isAdmin: admin }, session.sessionId) };
}

/** Until `done` holds (checked every 10 ms), or fail after `ms`. */
async function waitFor(done: () => boolean, ms = 5000) {
    const until = Date.now() + ms;
    while (!done()) {
        if (Date.now() > until) throw new Error('Timed out');
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

/** The app's live connection, as a member: what it receives, and its close code once closed. */
async function openSocket(token: string) {
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`, ['bies.v1', token]);
    const received: any[] = [];
    let closed: number | null = null;
    ws.on('message', (data) => received.push(JSON.parse(data.toString())));
    ws.on('close', (code) => { closed = code; });
    await waitFor(() => closed !== null || received.some((m) => m.type === 'connected'));
    return { ws, received, closed: () => closed, notices: () => received.filter((m) => m.type === 'notification').map((m) => m.notification) };
}

/** Run `check` with some features switched off, and put them back after. */
async function switchedOff(slugs: (keyof FeatureFlags)[], check: () => Promise<void>) {
    const before = await getFlags();
    await setFlags(Object.fromEntries(slugs.map((s) => [s, false])));
    try { await check(); } finally { await setFlags(Object.fromEntries(slugs.map((s) => [s, before[s]]))); }
}

describe('a switched-off feature closes its endpoints', () => {
    it('Members off: search lists no members', async () => {
        const viewer = await person();
        await person({ name: 'Zebulon Searchable' });
        const search = () => call('GET', '/api/search?q=Zebulon&type=profiles', { token: viewer.token });
        const suggest = () => call('GET', '/api/search/suggestions?q=Zebulon', { token: viewer.token });
        expect((await search()).body.profiles.map((p: any) => p.name)).toEqual(['Zebulon Searchable']);
        expect((await suggest()).body.suggestions.map((s: any) => s.label)).toEqual(['Zebulon Searchable']);
        await switchedOff(['members'], async () => {
            const off = await search();
            expect(off.body.profiles).toEqual([]);
            expect(off.body.profileTotal).toBe(0);
            expect((await suggest()).body.suggestions).toEqual([]);
        });
    });

    it('Farms, Dining or Services off: no listing of that section anywhere, but admins can still open one', async () => {
        const farmer = await person();
        const viewer = await person({ granted: true });
        const admin = await person({ admin: true });
        const farm = await prisma.directoryListing.create({ data: {
            type: 'FARM', name: 'Finca Apagada Sectional', ownerId: farmer.id, isOwnBusiness: true, isPublished: true, status: 'active' } });
        const shop = await prisma.directoryListing.create({ data: {
            type: 'PROVIDER', category: 'tech', name: 'Taller Abierto', ownerId: farmer.id, isOwnBusiness: true, isPublished: true, status: 'active' } });
        await prisma.directoryEndorsement.create({ data: { listingId: farm.id, userId: viewer.id, vote: 1 } });
        const ids = (r: { body: { data: { id: string }[] } }) => r.body.data.map((l) => l.id);
        const recommended = () => call('GET', `/api/directory/recommended-by/${viewer.id}`, { token: viewer.token });
        const similar = () => call('GET', '/api/directory/similar?name=Finca%20Apagada%20Sectional', { token: viewer.token });
        const represented = () => call('GET', '/api/directory/represented', { token: farmer.token });
        const discovery = () => call('POST', '/api/member/community/discovery/state', { token: viewer.token, body: { items: [{ kind: 'listing', id: farm.id }] } });

        // Switched on: there.
        expect(ids(await recommended())).toContain(farm.id);
        expect(ids(await similar())).toContain(farm.id);
        expect(ids(await represented())).toEqual(expect.arrayContaining([farm.id, shop.id]));
        expect(Object.keys((await discovery()).body.items)).toEqual([`listing:${farm.id}`]);
        expect((await call('GET', `/api/preview/farms/${farm.id}`, { headers: {} })).status).toBe(200);

        await switchedOff(['farms'], async () => {
            expect(ids(await recommended())).not.toContain(farm.id);
            expect(ids(await similar())).not.toContain(farm.id);
            expect(ids(await represented())).toEqual([shop.id]);
            expect((await discovery()).body.items).toEqual({});
            expect((await call('GET', `/api/preview/farms/${farm.id}`, { headers: {} })).status).toBe(404);
            for (const [method, url, body] of [
                ['POST', '/api/directory', { type: 'FARM', name: 'Otra Finca Nueva', notADuplicate: true }],
                ['POST', `/api/directory/${farm.id}/endorse`, { vote: 1 }],
                ['POST', `/api/directory/${farm.id}/save`, undefined],
                ['PUT', `/api/directory/${farm.id}`, { name: 'Finca Renombrada' }],
            ] as const) {
                expect((await call(method, url, { token: viewer.token, body })).status, `${method} ${url}`).toBe(404);
            }
            expect(await prisma.savedListing.count({ where: { listingId: farm.id } })).toBe(0);
            // Admins can still open and act on it (as GET /directory/:id).
            expect((await call('GET', `/api/directory/${farm.id}`, { token: admin.token })).status).toBe(200);
            expect((await call('POST', `/api/directory/${farm.id}/save`, { token: admin.token })).status).toBe(200);
        });

        // Nor is a listing moved into a section that's switched off.
        await switchedOff(['dining'], async () => {
            expect((await call('PUT', `/api/directory/${shop.id}`, { token: farmer.token, body: { category: 'cafe' } })).status).toBe(404);
            expect((await prisma.directoryListing.findUnique({ where: { id: shop.id } }))?.category).toBe('tech');
            expect((await call('PUT', `/api/directory/${shop.id}`, { token: farmer.token, body: { category: 'legal' } })).status).toBe(200);
        });
        await switchedOff(['health'], async () => {
            expect((await call('PUT', `/api/directory/${shop.id}`, { token: farmer.token, body: { category: 'dentist' } })).status).toBe(404);
            expect((await prisma.directoryListing.findUnique({ where: { id: shop.id } }))?.category).toBe('legal');
        });
    });

    it("Feed off: the Feed's names and its like and reply notices close", async () => {
        const reader = await person();
        const author = await person();
        const lookup = () => call('POST', '/api/profiles/lookup', { token: reader.token, body: { pubkeys: [author.nostrPubkey] } });
        const liked = () => call('POST', '/api/notifications/feed-interaction', { token: reader.token,
            body: { type: 'POST_LIKE', targetPubkey: author.nostrPubkey, eventId: 'f'.repeat(64) } });
        expect((await lookup()).status).toBe(200);
        expect((await liked()).status).toBe(200);
        await switchedOff(['feed'], async () => {
            expect((await lookup()).status).toBe(404);
            expect((await liked()).status).toBe(404);
        });
    });

    it("Directory off: its follows, friends, reviewers and who's going close; bookmarks stay", async () => {
        const [me, friend, host] = [await person({ granted: true }), await person({ granted: true }), await person()];
        await prisma.follow.createMany({ data: [{ followerId: me.id, followingId: friend.id }, { followerId: friend.id, followingId: me.id }] });
        const event = await prisma.event.create({ data: {
            title: 'Directory Night', description: 'x', hostId: host.id, isPublished: true, visibility: 'PUBLIC',
            startDate: new Date(Date.now() + 86_400_000), location: 'San Salvador' } });
        await prisma.eventAttendee.create({ data: { eventId: event.id, userId: friend.id, status: 'GOING' } });
        await prisma.discoveryMark.create({ data: { userId: me.id, kind: 'event', target: event.id, field: 'followed' } });
        await prisma.discoveryMark.create({ data: { userId: me.id, kind: 'event', target: event.id, field: 'saved' } });
        const item = `event:${event.id}`;
        const state = async () => (await call('POST', '/api/member/community/discovery/state', { token: me.token, body: { items: [{ kind: 'event', id: event.id }] } })).body.items[item];
        const listed = async () => (await call('GET', '/api/events?discovery=true&upcoming=true&limit=50', { token: me.token })).body.data.find((e: any) => e.id === event.id);
        const mark = (field: string) => call('PUT', '/api/member/community/discovery/mark', { token: me.token, body: { kind: 'event', id: event.id, field, on: true } });

        expect(await state()).toMatchObject({ followed: true, saved: true });
        expect((await listed()).going.map((p: any) => p.id)).toEqual([friend.id]);
        expect((await mark('followed')).status).toBe(200);
        await switchedOff(['directory'], async () => {
            expect(await state()).toEqual({ followed: false, saved: true, friends: [], people: [] });
            expect(await listed()).not.toHaveProperty('going');
            expect((await mark('followed')).status).toBe(404);
            expect((await mark('saved')).status).toBe(200);
        });
    });

    it('Notifications off: only chat still alerts', async () => {
        const me = await person({ granted: true });
        const socket = await openSocket(me.token);
        try {
            const notify = (type: 'FOLLOW' | 'NEW_MESSAGE', title: string) => createNotification({ userId: me.id, type, title, body: '' });
            await notify('FOLLOW', 'Followed while on');
            await waitFor(() => socket.notices().length === 1);
            await switchedOff(['notifications'], async () => {
                await notify('FOLLOW', 'Followed while off');
                await notify('NEW_MESSAGE', 'Message while off');
                await waitFor(() => socket.notices().length === 2);
            });
            expect(socket.notices().map((n) => n.title)).toEqual(['Followed while on', 'Message while off']);
            // The notice itself is kept, for when Notifications is back on.
            expect(await prisma.notification.count({ where: { userId: me.id, title: 'Followed while off' } })).toBe(1);
        } finally { socket.ws.close(); }
    });
});

describe("membership the roster can't confirm yet is not a no", () => {
    it('keeps the live connection, and pushes and channel alerts still reach the member', async () => {
        const unknown = await person();
        const socket = await openSocket(unknown.token);
        try {
            expect(socket.closed()).toBeNull();
            expect(socket.received[0]).toMatchObject({ type: 'connected', userId: unknown.id });
            await createNotification({ userId: unknown.id, type: 'FOLLOW', title: 'Told while unknown', body: '' });
            await waitFor(() => socket.notices().length === 1);
            expect(socket.notices()[0].title).toBe('Told while unknown');
        } finally { socket.ws.close(); }

        const poster = await person({ admin: true });
        const channel = (await prisma.communityChannel.findFirst({ where: { staffOnly: false, archived: false } }))!;
        const notices = await channelNotices(prisma, channel, { id: 'd'.repeat(64), author: poster.nostrPubkey, text: 'Hello', senderId: poster.id, mentionedId: unknown.id });
        expect(notices.map((n) => n.userId)).toContain(unknown.id);
    });
});

describe('members hidden from Members', () => {
    it('reach other members with only their name and picture, unless they follow each other in Messages', async () => {
        const viewer = await person({ granted: true });
        const details = { title: 'Secret Title', location: 'Secret Place', privacy: JSON.stringify({ location: 'MEMBERS' }) };
        const hidden = await person({ granted: true, isPublic: false, profile: details });
        const friend = await person({ granted: true, isPublic: false, profile: details });
        const listed = await person({ granted: true, profile: details });
        await prisma.follow.createMany({ data: [{ followerId: viewer.id, followingId: friend.id }, { followerId: friend.id, followingId: viewer.id }] });
        const entry = (people: any[], who: Person) => people.find((p) => p.id === who.nostrPubkey);
        const name = async (who: Person) => (await prisma.profile.findUnique({ where: { userId: who.id } }))!.name;

        for (const url of ['/api/member/community/rooms', '/api/member/community/history?view=channels']) {
            const answer = await call('GET', url, { token: viewer.token });
            const people = answer.body.people ?? answer.body.directory.people;
            expect(entry(people, hidden)).toEqual({ id: hidden.nostrPubkey, name: await name(hidden), avatar: '', staff: false, unlisted: true });
            expect(entry(people, friend)).toEqual({ id: friend.nostrPubkey, name: await name(friend), avatar: '', staff: false, unlisted: true });
            expect(entry(people, listed)).toMatchObject({ userId: listed.id, role: 'Secret Title', place: 'Secret Place' });
        }
        // In Messages, a friend's chat opens by their account; the rest stay a name.
        const direct = (await call('GET', '/api/member/community/rooms?view=direct', { token: viewer.token })).body.people;
        expect(entry(direct, friend)).toEqual({ id: friend.nostrPubkey, name: await name(friend), avatar: '', staff: false, unlisted: true,
            userId: friend.id, following: true, followsYou: true });
        expect(entry(direct, hidden)).toEqual({ id: hidden.nostrPubkey, name: await name(hidden), avatar: '', staff: false, unlisted: true });
    });
});

describe("a call that stops ringing on one of the callee's phones stops on the others", () => {
    it('answered or declined on another phone, or not answered in time', async () => {
        const caller = await person({ granted: true }), callee = await person({ granted: true });
        await prisma.follow.createMany({ data: [{ followerId: caller.id, followingId: callee.id }, { followerId: callee.id, followingId: caller.id }] });
        const otherPhone = await createSession(callee.id, 'native');
        const fromOtherPhone = signAccessToken({ id: callee.id, role: 'MEMBER', isAdmin: false }, otherPhone.sessionId);
        const offer = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 ' + 'AB:'.repeat(31) + 'CD\r\n';
        const calls = '/api/member/community/calls';
        const dial = async () => {
            const id = randomUUID();
            expect((await call('POST', calls, { token: caller.token, body: { id, peer: callee.nostrPubkey, offer } })).status).toBe(200);
            pushes.callEnded.mockClear();
            return id;
        };

        // Answered on one phone: the others stop ringing; not that one, now in the call.
        let id = await dial();
        expect((await call('POST', `${calls}/${id}/answer`, { token: callee.token, body: { answer: offer } })).status).toBe(200);
        expect(pushes.callEnded.mock.calls).toEqual([[callee.id, id, callee.sessionId]]);
        await call('POST', `${calls}/${id}/end`, { token: caller.token, body: {} });

        // Declined on one phone: the others stop.
        id = await dial();
        await call('POST', `${calls}/${id}/end`, { token: fromOtherPhone, body: {} });
        expect(pushes.callEnded.mock.calls).toEqual([[callee.id, id, otherPhone.sessionId]]);

        // The caller hangs up first: every phone stops (as before).
        id = await dial();
        await call('POST', `${calls}/${id}/end`, { token: caller.token, body: {} });
        expect(pushes.callEnded.mock.calls).toEqual([[callee.id, id, undefined]]);

        // Nobody answered in time: every phone stops, once.
        id = await dial();
        await prisma.audioCall.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
        await endExpiredRings();
        await endExpiredRings();
        expect(pushes.callEnded.mock.calls).toEqual([[callee.id, id]]);
        expect(await prisma.audioCall.count({ where: { id } })).toBe(0);

        // "Not that one": the phone that answered or declined isn't sent it.
        await prisma.voipRegistration.createMany({ data: [
            { token: 'a1'.repeat(16), sessionId: callee.sessionId }, { token: 'b2'.repeat(16), sessionId: otherPhone.sessionId }] });
        expect((await voipRegistrations(callee.id, callee.sessionId)).map((r) => r.token)).toEqual(['b2'.repeat(16)]);
        expect((await voipRegistrations(callee.id)).map((r) => r.token).sort()).toEqual(['a1'.repeat(16), 'b2'.repeat(16)]);
    });
});

describe('community administration', () => {
    it('channel and category changes are audit-logged, as pins and removals are', async () => {
        const admin = await person({ admin: true });
        const manage = (path: string, body: unknown) => call('POST', `/api/member/community/manage${path}`, { token: admin.token, body });
        const category = await manage('/categories', { name: 'Audit Category' });
        expect(category.status).toBe(201);
        const room = { name: 'audit-room', topic: '', categoryId: category.body.id, position: 0, staffOnly: false, readOnly: false };
        const channel = await manage('/channels', room);
        expect(channel.status).toBe(201);
        expect((await manage(`/channels/${channel.body.id}`, { ...room, staffOnly: true, archived: false, revision: 0 })).status).toBe(200);
        expect((await manage(`/categories/${category.body.id}`, { name: 'Audit Category 2', revision: 0 })).status).toBe(200);
        const logged = await prisma.auditLog.findMany({ where: { userId: admin.id }, orderBy: { createdAt: 'asc' } });
        expect(logged.map((l) => [l.action, l.resource])).toEqual([
            ['CHANNEL_CATEGORY_CREATE', `category:${category.body.id}`],
            ['CHANNEL_CREATE', `channel:${channel.body.id}`],
            ['CHANNEL_UPDATE', `channel:${channel.body.id}`],
            ['CHANNEL_CATEGORY_UPDATE', `category:${category.body.id}`],
        ]);
        expect(JSON.parse(logged[2].metadata)).toMatchObject({ staffOnly: true, archived: false });
    });

    it('channel alert settings follow the Community switch', async () => {
        const member = await person({ granted: true });
        const alerts = () => call('GET', '/api/member/community/alerts', { token: member.token });
        const change = () => call('POST', '/api/member/community/alerts', { token: member.token, body: { scope: 'default', alerts: 'all' } });
        expect((await alerts()).status).toBe(200);
        await switchedOff(['community'], async () => {
            expect((await alerts()).status).toBe(404);
            expect((await change()).status).toBe(404);
        });
        expect((await change()).status).toBe(200);
    });
});

describe('a report from Messages', () => {
    it("names the message reported and its room, so staff can find it, but never its words", async () => {
        const [sender, reader, other, admin] = [await person({ granted: true }), await person({ granted: true }), await person({ granted: true }), await person({ admin: true })];
        await prisma.follow.createMany({ data: [{ followerId: sender.id, followingId: reader.id }, { followerId: reader.id, followingId: sender.id }] });
        const sent = await call('POST', '/api/member/community/direct', { token: sender.token,
            body: { recipient: reader.nostrPubkey, content: 'Something unkind', nonce: randomUUID(), ms: Date.now() } });
        expect(sent.status).toBe(200);
        const report = (body: Record<string, unknown>) => call('POST', '/api/member/reports', { token: reader.token, body: { reason: 'harassment', ...body } });

        // Not a message they received from that member: nothing to report.
        expect((await report({ targetType: 'user', targetId: other.nostrPubkey, messageId: sent.body.id })).status).toBe(404);
        expect((await report({ targetType: 'user', targetId: sender.nostrPubkey, messageId: 'e'.repeat(64) })).status).toBe(404);
        expect((await report({ targetType: 'user', targetId: sender.nostrPubkey, messageId: sent.body.id })).status).toBe(201);
        const direct = await prisma.report.findFirstOrThrow({ where: { reporterId: reader.id, targetType: 'user' } });
        expect(direct).toMatchObject({ targetId: sender.id, targetUserId: sender.id });
        expect(JSON.parse(direct.snapshot)).toEqual({ messageId: sent.body.id, room: 'direct' });

        // In a private group: the group, the member who sent it, and the message.
        const group = 'g-' + 'c'.repeat(64);
        await prisma.privateChatGroup.create({ data: { id: group, name: 'Report Group', founder: sender.nostrPubkey, members: { create: [
            { userId: sender.id, state: 'joined', role: 'owner' }, { userId: reader.id, state: 'joined' }] } } });
        const copy = await prisma.communityMessage.create({ data: { id: '9'.repeat(64), channel: group, author: sender.nostrPubkey, recipient: reader.nostrPubkey, envelope: '{}' } });
        expect((await report({ targetType: 'group', targetId: group, messageId: sent.body.id })).status).toBe(404); // not in this group
        expect((await report({ targetType: 'group', targetId: group, messageId: copy.id })).status).toBe(201);
        const inGroup = await prisma.report.findFirstOrThrow({ where: { reporterId: reader.id, targetType: 'group' } });
        expect(inGroup).toMatchObject({ targetId: group, targetUserId: sender.id, targetPubkey: sender.nostrPubkey });
        expect(JSON.parse(inGroup.snapshot)).toEqual({ messageId: copy.id, room: group });

        // Staff see where to find each; the message itself stays encrypted.
        const listed = (await call('GET', '/api/member/admin/reports?status=OPEN&limit=50', { token: admin.token })).body.reports;
        const shown = (id: string) => listed.find((r: any) => r.id === id);
        expect(shown(direct.id).message).toEqual({ id: sent.body.id, room: 'direct' });
        expect(shown(direct.id).target).toContain(`message ${sent.body.id} in a direct conversation`);
        expect(shown(inGroup.id).target).toBe(`Private group: Report Group (${group}) · message ${copy.id} in the private group ${group}`);
        expect(JSON.stringify(listed)).not.toContain('Something unkind');
    });
});

describe('a marketplace listing', () => {
    it('passes the same word filter as everything else members publish, after the terms', async () => {
        const seller = await person();
        const listing = { title: 'Bike for sale', summary: 'Barely used', description: 'Red, 21 gears.', price: { amount: 120, currency: 'USD' } };
        const publish = (body: unknown, token = seller.token) => call('POST', '/api/marketplace/publish', { token, body });
        for (const [field, value] of [['title', 'Bike, kill yourself'], ['description', 'Red. Hijo de puta.'], ['categories', ['bikes', 'faggots']]] as const) {
            const refused = await publish({ ...listing, [field]: value });
            expect(refused.status, field).toBe(422);
            expect(refused.body).toMatchObject({ reason: 'objectionable_content', field });
        }
        expect((await publish(listing)).status).toBeLessThan(300);

        const newcomer = await person();
        await prisma.user.update({ where: { id: newcomer.id }, data: { termsVersion: null, termsAcceptedAt: null } });
        expect((await publish(listing, newcomer.token)).body.reason).toBe('terms_required');
    });
});

describe("App Review's demo account", () => {
    it('always has app access, even made again after the reviewer deletes it', async () => {
        const email = 'appreview@example.test';
        const signIn = async () => {
            await prisma.emailCode.updateMany({ data: { createdAt: new Date(Date.now() - 2 * 60 * 1000) } }); // past the wait between codes
            expect((await call('POST', '/api/member/auth/email/start', { body: { email } })).status).toBe(200);
            const verified = await call('POST', '/api/member/auth/email/verify', { body: { email, code: '424242' } });
            expect([200, 201]).toContain(verified.status);
            return verified.body.token as string;
        };
        const first = await signIn();
        const me = await call('GET', '/api/member/auth/me', { token: first });
        expect(me.status).toBe(200);
        expect(me.body.communityAccess).toBe(true);

        // Deleted (as Apple tests account deletion), then signed in again: a new account, still in.
        await prisma.user.delete({ where: { id: me.body.id } });
        const again = await call('GET', '/api/member/auth/me', { token: await signIn() });
        expect(again.status).toBe(200);
        expect(again.body.id).not.toBe(me.body.id);
        expect(again.body.communityAccess).toBe(true);
        // And as an access exception, like an admin's grant (relay access and the rest follow it).
        await refreshAccessExceptions();
        expect(hasMembershipException({ nostrPubkey: again.body.nostrPubkey })).toBe('granted');
    });
});

describe('the unread count, the iPhone badge and pushes', () => {
    it('leave out notices the app hides: switched-off or retired features, and pitch decks in the store app', async () => {
        const me = await person({ granted: true });
        const web = signAccessToken({ id: me.id, role: 'MEMBER', isAdmin: false }, (await createSession(me.id, 'web')).sessionId);
        const notice = (type: string, data: Record<string, unknown> = {}) =>
            prisma.notification.create({ data: { userId: me.id, type, title: type, body: '', data: JSON.stringify(data) } });
        await notice('FOLLOW');                                   // the account's own: always
        await notice('BOUNTY_PAID');                               // retired: never
        await notice('POST_LIKE');                                 // Feed
        await notice('DECK_REQUEST');                              // a pitch deck: not in the store app
        await notice('SYSTEM', { link: '/farms/abc' });            // a farm's page: Farms
        await notice('SYSTEM', { courseId: 'c1', link: '/courses/c1' }); // Courses
        await notice('NEW_MESSAGE', { link: '/messages?contact=x' });    // Messages
        const count = async (token: string) => {
            await cache.del(cacheKey.notificationCount(me.id));
            return (await call('GET', '/api/member/notifications/count', { token })).body.count;
        };
        expect(await count(me.token)).toBe(5);  // the store app (a native session)
        expect(await count(web)).toBe(6);       // the web app shows the pitch deck
        expect(await unreadNotificationCount(me.id)).toBe(5); // the badge
        await switchedOff(['feed', 'farms', 'courses', 'messages'], async () => {
            expect(await count(me.token)).toBe(1);
            expect(await count(web)).toBe(2);
            expect(await unreadNotificationCount(me.id)).toBe(1);
        });
        // While Notifications is off, the badge counts only chat, all that alerts then.
        await switchedOff(['notifications'], async () => { expect(await unreadNotificationCount(me.id)).toBe(1); });

        // No push for them either; chat follows its own switch.
        const socket = await openSocket(me.token);
        try {
            const send = (type: 'FOLLOW' | 'POST_LIKE' | 'BOUNTY_PAID' | 'NEW_MESSAGE', title: string) => createNotification({ userId: me.id, type, title, body: '' });
            await switchedOff(['feed', 'messages'], async () => {
                await send('POST_LIKE', 'Liked while Feed is off');
                await send('BOUNTY_PAID', 'A retired bounty');
                await send('NEW_MESSAGE', 'Message while Messages is off');
                await send('FOLLOW', 'Followed');
                await waitFor(() => socket.notices().length === 1);
            });
            expect(socket.notices().map((n) => n.title)).toEqual(['Followed']);
        } finally { socket.ws.close(); }
        // The phone's push leaves out what the store app does.
        const flags = await getFlags();
        expect(noticeShown({ type: 'DECK_REQUEST', data: '{}' }, flags, true)).toBe(false);
        expect(noticeShown({ type: 'DECK_REQUEST', data: '{}' }, flags, false)).toBe(true);
    });
});
