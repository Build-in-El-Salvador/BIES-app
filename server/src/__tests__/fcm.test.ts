/**
 * Android push (fcm.service.ts): the service account key, Google's access
 * token, the message each Android phone gets, which phones are dropped, and
 * that a notification reaches Android as it reaches iPhones. A real SQLite
 * database from the repo's migrations; Google is a stand-in fetch.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-fcm-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.RELAY_WHITELIST_PATH = `${dir}/relay/whitelist.txt`;
    return { dir };
});

import { execSync } from 'child_process';
import { generateKeyPairSync } from 'crypto';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import prisma from '../lib/prisma';
import { config } from '../config';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { initFcm, isFcmEnabled, parseServiceAccount, sendFcmToUser, resetFcmForTests, ANDROID_CHANNEL } from '../services/fcm.service';
import { createNotification } from '../services/notification.service';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY = {
    type: 'service_account',
    project_id: 'bies-test',
    client_email: 'push@bies-test.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
/** What Google answers a send, by phone token. */
let answers: Record<string, { status: number; body?: unknown }> = {};

function stubGoogle() {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), init });
        if (String(url) === 'https://oauth2.googleapis.com/token') {
            return new Response(JSON.stringify({ access_token: 'google-token', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        const token = JSON.parse(String(init.body)).message.token as string;
        const answer = answers[token] ?? { status: 200, body: { name: 'projects/bies-test/messages/1' } };
        return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status, headers: { 'content-type': 'application/json' } });
    }));
}
const sends = () => calls.filter((c) => c.url.includes('/messages:send')).map((c) => ({ ...c, message: JSON.parse(String(c.init.body)).message }));

async function member(isAdmin = false) {
    return prisma.user.create({ data: { nostrPubkey: getPublicKey(generateSecretKey()), isAdmin, profile: { create: { name: 'Test' } } } });
}

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    fs.closeSync(fs.openSync(path.join(env.dir, 'test.db'), 'wx'));
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
}, 120_000);

afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true });
});

beforeEach(() => {
    answers = {};
    resetFcmForTests();
    config.fcm.serviceAccount = JSON.stringify(KEY);
    initFcm();
    stubGoogle();
});

describe('the service account key', () => {
    it('is read from its JSON or from that JSON in base64', () => {
        expect(parseServiceAccount(JSON.stringify(KEY))?.projectId).toBe('bies-test');
        expect(parseServiceAccount(Buffer.from(JSON.stringify(KEY)).toString('base64'))?.clientEmail).toBe(KEY.client_email);
    });

    it("isn't anything else: no push then, and the server still starts", () => {
        expect(parseServiceAccount('')).toBeNull();
        expect(parseServiceAccount('not json')).toBeNull();
        expect(parseServiceAccount(JSON.stringify({ ...KEY, type: 'authorized_user' }))).toBeNull();
        expect(parseServiceAccount(JSON.stringify({ ...KEY, private_key: '' }))).toBeNull();
        config.fcm.serviceAccount = '{"type":"service_account"}';
        initFcm();
        expect(isFcmEnabled()).toBe(false);
        config.fcm.serviceAccount = '';
        initFcm();
        expect(isFcmEnabled()).toBe(false);
    });
});

describe('sending to Android phones', () => {
    it("sends each Android phone the alert on BIES's channel, with the page to open", async () => {
        const user = await member();
        await prisma.deviceToken.createMany({ data: [
            { userId: user.id, token: 'android-1', platform: 'android' },
            { userId: user.id, token: 'iphone-1', platform: 'ios' },
        ] });
        const sent = await sendFcmToUser(user.id, { title: 'New report', body: 'A post was reported.', url: '/admin/reports', data: { notificationId: 'n1', type: 'SYSTEM', count: 2 } });
        expect(sent).toBe(1);
        const [send] = sends();
        expect(send.url).toBe('https://fcm.googleapis.com/v1/projects/bies-test/messages:send');
        expect((send.init.headers as Record<string, string>).authorization).toBe('Bearer google-token');
        expect(send.message).toEqual({
            token: 'android-1',
            notification: { title: 'New report', body: 'A post was reported.' },
            data: { notificationId: 'n1', type: 'SYSTEM', count: '2', url: '/admin/reports' },
            android: { priority: 'high', notification: { channel_id: ANDROID_CHANNEL, sound: 'default' } },
        });
    });

    it("asks Google for an access token once, signed with the project's key, and reuses it", async () => {
        const user = await member();
        await prisma.deviceToken.create({ data: { userId: user.id, token: 'android-2', platform: 'android' } });
        await sendFcmToUser(user.id, { title: 'One', body: '1' });
        await sendFcmToUser(user.id, { title: 'Two', body: '2' });
        const tokenCalls = calls.filter((c) => c.url === 'https://oauth2.googleapis.com/token');
        expect(tokenCalls).toHaveLength(1);
        const assertion = new URLSearchParams(String(tokenCalls[0].init.body)).get('assertion')!;
        const claims = jwt.verify(assertion, publicKey.export({ type: 'spki', format: 'pem' }).toString(), { algorithms: ['RS256'] }) as Record<string, unknown>;
        expect(claims).toMatchObject({ iss: KEY.client_email, aud: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/firebase.messaging' });
        expect(sends()).toHaveLength(2);
    });

    it('drops a phone whose app is gone, and keeps one on any other failure', async () => {
        const user = await member();
        await prisma.deviceToken.createMany({ data: [
            { userId: user.id, token: 'gone', platform: 'android' },
            { userId: user.id, token: 'not-a-token', platform: 'android' },
            { userId: user.id, token: 'google-down', platform: 'android' },
            { userId: user.id, token: 'bad-message', platform: 'android' },
        ] });
        answers = {
            gone: { status: 404, body: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } },
            'not-a-token': { status: 400, body: { error: { status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token' } } },
            'google-down': { status: 503, body: { error: { status: 'UNAVAILABLE' } } },
            'bad-message': { status: 400, body: { error: { status: 'INVALID_ARGUMENT', message: 'Invalid value at message.data' } } },
        };
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(await sendFcmToUser(user.id, { title: 'Hi', body: 'there' })).toBe(0);
        errors.mockRestore();
        const left = await prisma.deviceToken.findMany({ where: { userId: user.id }, select: { token: true } });
        expect(left.map((t) => t.token).sort()).toEqual(['bad-message', 'google-down']);
    });

    it("sends nothing when the member turned push off, or there's no key", async () => {
        const user = await member();
        await prisma.deviceToken.create({ data: { userId: user.id, token: 'android-off', platform: 'android' } });
        await prisma.userSettings.create({ data: { userId: user.id, pushNotifications: false } });
        expect(await sendFcmToUser(user.id, { title: 'Hi', body: 'there' })).toBe(0);
        await prisma.userSettings.update({ where: { userId: user.id }, data: { pushNotifications: true } });
        config.fcm.serviceAccount = '';
        initFcm();
        expect(await sendFcmToUser(user.id, { title: 'Hi', body: 'there' })).toBe(0);
        expect(calls).toHaveLength(0);
    });

    it('a notification reaches Android phones as it reaches iPhones', async () => {
        const admin = await member(true);
        await prisma.deviceToken.create({ data: { userId: admin.id, token: 'android-admin', platform: 'android' } });
        await createNotification({ userId: admin.id, type: 'SYSTEM', title: 'Live on WhatsApp', body: 'Ana started chatting with Buildy. Tap to watch.', data: { link: '/admin/buildy/inbox/c1' } });
        await vi.waitFor(() => expect(sends()).toHaveLength(1));
        const [send] = sends();
        expect(send.message.token).toBe('android-admin');
        expect(send.message.notification).toEqual({ title: 'Live on WhatsApp', body: 'Ana started chatting with Buildy. Tap to watch.' });
        expect(send.message.data.url).toBe('/admin/buildy/inbox/c1');
        expect(send.message.data.type).toBe('SYSTEM');
    });
});
