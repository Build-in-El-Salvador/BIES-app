/**
 * Production's mode (BIES_MEMBER_LIVE=1), through the whole app as it is
 * deployed: the member app comes in on /api/member, older apps and the
 * website on /api. App access is a paid BIES membership, or admin status, or
 * an admin's grant (memberAccess.ts). Here the Satlantis roster can't be read,
 * so for everyone else membership is unknown.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-live-member-test-${process.pid}-${Date.now()}`;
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
    process.env.TERMS_VERSION = '2026-10';
    process.env.NOSTR_RELAYS = 'ws://127.0.0.1:9';
    process.env.NOSTR_PUBLIC_RELAY = 'ws://127.0.0.1:9';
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

import { execSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import prisma from '../lib/prisma';
import { createSession, signAccessToken } from '../services/session.service';
import { refreshAccessExceptions } from '../services/memberAccess';
import { encryptPrivateKey } from '../services/crypto.service';

let server: http.Server;
let base: string;

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
    // Imported after the database exists: the app starts its background jobs on load.
    const { default: app } = await import(['..', 'index'].join('/'));
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 120_000);

afterAll(async () => {
    server?.closeAllConnections(); server?.close();
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function call(method: string, url: string, { token, body, headers = {} }: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

let counter = 0;
async function person({ admin = false, isPublic = true } = {}) {
    const secret = generateSecretKey();
    const nostrPubkey = getPublicKey(secret);
    const user = await prisma.user.create({ data: {
        nostrPubkey, email: `live${++counter}@example.test`, isAdmin: admin, role: admin ? 'ADMIN' : 'MEMBER',
        encryptedPrivkey: encryptPrivateKey(Buffer.from(secret).toString('hex')),
        termsVersion: '2026-10', termsAcceptedAt: new Date(),
        profile: { create: { name: `Live Person ${counter}`, isPublic } },
    } });
    const session = await createSession(user.id, 'native');
    return { id: user.id, nostrPubkey, token: signAccessToken({ id: user.id, role: user.role, isAdmin: admin }, session.sessionId) };
}
const listed = (pubkey: string) => {
    try { return fs.readFileSync(process.env.RELAY_WHITELIST_PATH!, 'utf8').split('\n').includes(pubkey); } catch { return false; }
};

describe('live member mode', () => {
    it('older apps keep getting their account while membership is unknown; the member app is asked to wait', async () => {
        const someone = await person();
        const old = await call('GET', '/api/auth/me', { token: someone.token });
        expect(old.status).toBe(200);
        expect(old.body.id).toBe(someone.id);
        const app = await call('GET', '/api/member/auth/me', { token: someone.token });
        expect(app.status).toBe(503);
        expect(app.body.reason).toBe('membership_unavailable');
    });

    it('BIES admins have app access without a membership', async () => {
        const admin = await person({ admin: true });
        await refreshAccessExceptions();
        const me = await call('GET', '/api/member/auth/me', { token: admin.token });
        expect(me.status).toBe(200);
        expect(me.body.communityAccess).toBe(true);
        expect((await call('GET', '/api/member/admin/users', { token: admin.token })).status).toBe(200);
    });

    it('an admin can give and take back app access; it brings relay access and a visible profile', async () => {
        const admin = await person({ admin: true });
        const newcomer = await person({ isPublic: false });
        await refreshAccessExceptions();
        expect((await call('GET', '/api/member/community/history', { token: newcomer.token })).status).toBe(503);

        const grant = await call('PUT', `/api/member/admin/users/${newcomer.id}/app-access`, { token: admin.token, body: { granted: true } });
        expect(grant.status).toBe(200);
        expect(grant.body.appAccessGranted).toBe(true);
        const me = await call('GET', '/api/member/auth/me', { token: newcomer.token });
        expect(me.body.communityAccess).toBe(true);
        expect(listed(newcomer.nostrPubkey)).toBe(true);
        expect((await prisma.profile.findUnique({ where: { userId: newcomer.id } }))?.isPublic).toBe(true);
        const users = await call('GET', '/api/member/admin/users', { token: admin.token });
        expect(users.body.data.find((u: any) => u.id === newcomer.id).satlantis.exception).toBe('granted');
        expect(await prisma.auditLog.count({ where: { action: 'APP_ACCESS_GRANTED', resource: `user:${newcomer.id}` } })).toBe(1);

        expect((await call('PUT', `/api/member/admin/users/${newcomer.id}/app-access`, { token: admin.token, body: { granted: false } })).status).toBe(200);
        expect((await call('GET', '/api/member/auth/me', { token: newcomer.token })).status).toBe(503);
    });

    it('only admins can give app access', async () => {
        const member = await person();
        const other = await person();
        expect((await call('PUT', `/api/admin/users/${other.id}/app-access`, { token: member.token, body: { granted: true } })).status).toBe(403);
    });

    it('someone who hid themselves stays hidden when they gain access', async () => {
        const admin = await person({ admin: true });
        const shy = await person({ isPublic: false });
        await prisma.profile.update({ where: { userId: shy.id }, data: { visibilityChosen: true } });
        await call('PUT', `/api/member/admin/users/${shy.id}/app-access`, { token: admin.token, body: { granted: true } });
        expect((await prisma.profile.findUnique({ where: { userId: shy.id } }))?.isPublic).toBe(false);
    });

    it('chat text arrives exactly as typed, through the whole middleware chain', async () => {
        const admin = await person({ admin: true });
        await refreshAccessExceptions();
        const rooms = await call('GET', '/api/member/community/rooms', { token: admin.token });
        expect(rooms.status).toBe(200);
        const room = rooms.body.rooms.find((r: any) => !r.readOnly && !r.staffOnly) ?? rooms.body.rooms[0];
        const typed = ['set online = true in config', 'use <title> tags & 5 > 3', "it's on =)"];
        const ids: string[] = [];
        for (const content of typed) {
            const sent = await call('POST', `/api/member/community/rooms/${room.id}/send`, { token: admin.token,
                body: { nonce: crypto.randomUUID(), ms: Date.now(), content } });
            expect(sent.status).toBe(200);
            ids.push(sent.body.id);
        }
        const history = await call('GET', `/api/member/community/history?view=channels&room=${room.id}`, { token: admin.token });
        const byId = new Map(history.body.messages.map((m: any) => [m.id, m.content]));
        expect(ids.map(id => byId.get(id))).toEqual(typed);
        expect(history.body.more).toBe(false);

        // Earlier messages: a page before the newest one shown, for the open channel only.
        const shown = history.body.messages.filter((m: any) => m.room === room.id)
            .sort((a: any, b: any) => b.time - a.time || (a.id < b.id ? 1 : -1));
        const page = await call('GET', `/api/member/community/history?view=channels&room=${room.id}&before=${shown[0].time}:${shown[0].id}`, { token: admin.token });
        expect(page.status).toBe(200);
        expect(page.body.messages.map((m: any) => m.id)).toEqual(shown.slice(1).map((m: any) => m.id));
        expect(page.body.more).toBe(false);
        for (const bad of [`room=${room.id}&before=soon`, `before=${shown[0].time}:${shown[0].id}`]) {
            expect((await call('GET', `/api/member/community/history?view=channels&${bad}`, { token: admin.token })).status).toBe(400);
        }
    });

    it('the older direct-message endpoint never sends, even with Messages switched on', async () => {
        const [sender, recipient] = [await person(), await person()];
        const { setFlags, getFlags } = await import(['..', 'services', 'featureFlags.service'].join('/'));
        await setFlags({ ...(await getFlags()), messages: true });
        for (const path of ['/api/messages', '/api/messages/', '/api/MESSAGES', '/api/member/messages']) {
            const sent = await call('POST', path, { token: sender.token, body: { recipientId: recipient.id, content: 'hello', isEncrypted: false } });
            expect(sent.status).toBe(410);
        }
        expect(await prisma.message.count({ where: { senderId: sender.id } })).toBe(0);
    });

    it('a block hides channel posts both ways, so nobody sees a post they could not report', async () => {
        const admin = await person({ admin: true });
        const [ana, ben] = [await person(), await person()];
        for (const who of [ana, ben]) await call('PUT', `/api/member/admin/users/${who.id}/app-access`, { token: admin.token, body: { granted: true } });
        const rooms = await call('GET', '/api/member/community/rooms', { token: ana.token });
        const room = rooms.body.rooms.find((r: any) => !r.readOnly && !r.staffOnly);
        const sent = await call('POST', `/api/member/community/rooms/${room.id}/send`, { token: ana.token, body: { nonce: crypto.randomUUID(), ms: Date.now(), content: 'about Ben' } });
        expect(sent.status).toBe(200);
        await prisma.block.create({ data: { blockerId: ana.id, blockedId: ben.id } });
        const seen = async (who: { token: string }) => (await call('GET', `/api/member/community/history?view=channels&room=${room.id}`, { token: who.token })).body.messages.some((m: any) => m.id === sent.body.id);
        expect(await seen(ben)).toBe(false);
        expect(await seen(admin)).toBe(true);
    });

    it('the original address needs membership once BIES_GATE_LEGACY_API is set', async () => {
        const someone = await person();
        const member = await person();
        const admin = await person({ admin: true });
        await call('PUT', `/api/member/admin/users/${member.id}/app-access`, { token: admin.token, body: { granted: true } });
        expect((await call('GET', '/api/directory', { token: someone.token })).status).toBe(200);
        process.env.BIES_GATE_LEGACY_API = '1';
        try {
            expect((await call('GET', '/api/directory', { token: someone.token })).status).toBe(503);
            expect((await call('GET', '/api/directory', { token: member.token })).status).toBe(200);
            expect((await call('GET', '/api/auth/me', { token: someone.token })).status).toBe(200);
            expect((await call('GET', '/api/flags')).status).toBe(200);
            // Signed out: public endpoints stay public (link cards, stats); the rest still need sign-in.
            expect((await call('GET', '/api/stats')).status).toBe(200);
            expect((await call('GET', '/api/profiles/me')).status).toBe(401);
        } finally { delete process.env.BIES_GATE_LEGACY_API; }
    });

    it('switching off Dining, Notifications or Members closes their server side too', async () => {
        const owner = await person({ admin: true });
        const viewer = await person();
        const cafe = await prisma.directoryListing.create({ data: {
            type: 'PROVIDER', name: 'Café Cerrado', category: 'cafe', ownerId: owner.id, isPublished: true, status: 'active' } });
        const { setFlags, getFlags } = await import(['..', 'services', 'featureFlags.service'].join('/'));
        const before = await getFlags();
        await setFlags({ dining: false, notifications: false, members: false });
        try {
            const headers = { 'X-BIES-Client': 'luma' };
            const list = await call('GET', '/api/directory?type=PROVIDER&limit=50', { token: viewer.token, headers });
            expect(list.body.data.map((l: any) => l.id)).not.toContain(cafe.id);
            expect((await call('GET', `/api/directory/${cafe.id}`, { token: viewer.token, headers })).status).toBe(404);
            expect((await call('GET', '/api/notifications', { token: viewer.token })).status).toBe(404);
            expect((await call('GET', '/api/profiles', { token: viewer.token })).status).toBe(404);
        } finally { await setFlags({ dining: before.dining, notifications: before.notifications, members: before.members }); }
    });

    it('invite-only is gone: older apps are told sign-up is open', async () => {
        expect((await call('GET', '/api/invites/status')).body).toEqual({ inviteOnly: false });
    });

    it('older apps see restaurants, cafés and bars as "food"; the new app sees them as they are', async () => {
        const owner = await person({ admin: true });
        const listing = await prisma.directoryListing.create({ data: {
            type: 'PROVIDER', name: 'Café Prueba', category: 'cafe', ownerId: owner.id, isPublished: true, status: 'active',
        } });
        const old = await call('GET', `/api/directory/${listing.id}`, { token: owner.token });
        expect(old.body.category).toBe('food');
        // Everything else reaches an old client unchanged: dates stay ISO strings, not {}.
        expect(old.body.createdAt).toBe(listing.createdAt.toISOString());
        const me = await call('GET', '/api/profiles/me', { token: owner.token });
        expect(typeof me.body.createdAt === 'string' || typeof me.body.profile?.createdAt === 'string' || typeof me.body.user?.createdAt === 'string').toBe(true);
        const filtered = await call('GET', '/api/directory?type=PROVIDER&category=food', { token: owner.token });
        expect(filtered.body.data.map((l: any) => l.id)).toContain(listing.id);
        const fresh = await call('GET', `/api/directory/${listing.id}`, { token: owner.token, headers: { 'X-BIES-Client': 'luma' } });
        expect(fresh.body.category).toBe('cafe');
        const app = await call('GET', `/api/member/directory/${listing.id}`, { token: owner.token });
        expect(app.body.category).toBe('cafe');
        // An edit from the old app sends back the "food" it was shown: the café stays a café.
        expect((await call('PUT', `/api/directory/${listing.id}`, { token: owner.token, body: { name: 'Café Prueba 2', category: 'food' } })).status).toBe(200);
        expect(await prisma.directoryListing.findUnique({ where: { id: listing.id }, select: { name: true, category: true } }))
            .toEqual({ name: 'Café Prueba 2', category: 'cafe' });
    });

    it('apps from before Health see its places as "health", in Services; the new app sees their kind, in Health', async () => {
        const owner = await person({ admin: true });
        const listing = await prisma.directoryListing.create({ data: {
            type: 'PROVIDER', name: 'Clínica Dental Prueba', category: 'dentist', ownerId: owner.id, isPublished: true, status: 'active',
        } });
        const ids = (res: any) => res.body.data.map((l: any) => l.id);
        // Build 19 and the old website (no header), and build 50 (knows Dining, not Health).
        expect((await call('GET', `/api/directory/${listing.id}`, { token: owner.token })).body.category).toBe('health');
        expect((await call('GET', `/api/member/directory/${listing.id}`, { token: owner.token })).body.category).toBe('health');
        expect(ids(await call('GET', '/api/member/directory?type=PROVIDER&section=services&limit=50', { token: owner.token }))).toContain(listing.id);
        expect(ids(await call('GET', '/api/directory?type=PROVIDER&category=health&limit=50', { token: owner.token }))).toContain(listing.id);
        // The new app: a dentist, in Health and not in Services.
        const headers = { 'X-BIES-Client': 'luma health' };
        expect((await call('GET', `/api/member/directory/${listing.id}`, { token: owner.token, headers })).body.category).toBe('dentist');
        expect(ids(await call('GET', '/api/member/directory?type=PROVIDER&section=health&limit=50', { token: owner.token, headers }))).toContain(listing.id);
        expect(ids(await call('GET', '/api/member/directory?type=PROVIDER&section=services&limit=50', { token: owner.token, headers }))).not.toContain(listing.id);
        // An edit from an older app sends back the "health" it was shown: the dentist stays a dentist.
        expect((await call('PUT', `/api/member/directory/${listing.id}`, { token: owner.token, body: { name: 'Clínica Dental 2', category: 'health' } })).status).toBe(200);
        expect(await prisma.directoryListing.findUnique({ where: { id: listing.id }, select: { name: true, category: true } }))
            .toEqual({ name: 'Clínica Dental 2', category: 'dentist' });
    });

    it('a Trusted recompute while membership is unknown keeps the stored score', async () => {
        const { recomputeListingScore } = await import(['..', 'services', 'directoryReputation.service'].join('/'));
        const owner = await person({ admin: true });
        const listing = await prisma.directoryListing.create({ data: {
            type: 'PROVIDER', name: 'Trusted Café', category: 'cafe', ownerId: owner.id, isPublished: true, status: 'active',
            isCertified: true, vouchCount: 5, reputationScore: 5,
        } });
        // Five vouchers whose membership the (missing) roster can't confirm.
        for (let i = 0; i < 5; i++) await prisma.directoryEndorsement.create({ data: { listingId: listing.id, userId: (await person()).id, vote: 1 } });
        await recomputeListingScore(listing.id);
        expect(await prisma.directoryListing.findUnique({ where: { id: listing.id }, select: { isCertified: true, vouchCount: true } }))
            .toEqual({ isCertified: true, vouchCount: 5 });
    });

    it('relay access follows app access only once the old paths are gated, and only on a definite no', async () => {
        const { revokeLapsedRelayAccess } = await import(['..', 'services', 'memberPrivileges'].join('/'));
        const [lapsed, admin] = [await person(), await person({ admin: true })];
        const outside = 'e'.repeat(64); // not a BIES account (a bot or the ticket issuer)
        const file = process.env.RELAY_WHITELIST_PATH!;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, [lapsed.nostrPubkey, admin.nostrPubkey, outside].join('\n') + '\n');
        const verdict = (no: boolean | null) => (user: { isAdmin: boolean }) => (user.isAdmin ? true : no);
        const ready = () => true;
        try {
            // Before the member app ships, the old app's Feed still needs relay access.
            expect(await revokeLapsedRelayAccess(ready, verdict(false))).toEqual([]);
            process.env.BIES_GATE_LEGACY_API = '1';
            expect(await revokeLapsedRelayAccess(() => false, verdict(false))).toEqual([]); // roster or exceptions not loaded
            expect(await revokeLapsedRelayAccess(ready, verdict(null))).toEqual([]);         // membership unknown
            expect(listed(lapsed.nostrPubkey)).toBe(true);
            expect(await revokeLapsedRelayAccess(ready, verdict(false))).toEqual([lapsed.nostrPubkey]);
            expect([lapsed, admin].map(p => listed(p.nostrPubkey))).toEqual([false, true]);
            expect(listed(outside)).toBe(true);
        } finally { delete process.env.BIES_GATE_LEGACY_API; }
    });
});
