/**
 * Sign-up after invite-only was retired (services/invite.service.ts), and the
 * membership website's account provisioning, against a real database.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-invites-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.RELAY_WHITELIST_PATH = `${dir}/relay/whitelist.txt`;
    process.env.CORS_ORIGIN = 'https://app.example.test';
    process.env.APP_PUBLIC_URL = 'https://app.example.test';
    process.env.TERMS_VERSION = '2026-10';
    process.env.EMAIL_CODES_MAX_PER_DAY = '100000';
    process.env.NEW_ACCOUNTS_PER_IP_PER_DAY = '100000';
    // App Review's address signs in with a fixed code, and never needs an invite.
    process.env.REVIEW_LOGIN_EMAIL = 'review@example.test';
    process.env.REVIEW_LOGIN_CODE = '424242';
    // An admin listed in ADMIN_PUBKEYS, who never needs a code: the key is
    // 32 bytes of 7, and this its public key.
    process.env.ADMIN_PUBKEYS = '989c0b76cb563971fdc9bef31ec06c3560f3249d6ee9e5d83c57625596e05f6f';
    const adminSecret = new Uint8Array(32).fill(7);
    return { dir, adminSecret };
});

const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; text: string }[] }));
vi.mock('../services/email.service', () => ({
    sendEmail: vi.fn(async (message: (typeof mail.sent)[number]) => { mail.sent.push(message); }),
}));
vi.mock('../services/nostr.service', () => ({ publishRelayList: vi.fn().mockResolvedValue(null) }));

import { execSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import crypto from 'crypto';
import express from 'express';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';

import prisma from '../lib/prisma';
import authRoutes from '../routes/auth.routes';
import inviteRoutes from '../routes/invite.routes';
import adminRoutes from '../routes/admin.routes';
import voucherRoutes from '../routes/voucher.routes';
import { auditLog } from '../middleware/audit';
import { createSession, signAccessToken } from '../services/session.service';
import { encryptPrivateKey } from '../services/crypto.service';
import {
    CODE_ALPHABET,
    hashInviteCode,
    issueSignupTicket,
    limitKey,
    normalizeInviteCode,
    recordInviteFailure,
    resetInviteLimits,
    signupTicketValid,
} from '../services/invite.service';
import { resetSignupLimits } from '../services/signupLimit.service';

import { createHmac, randomUUID } from 'node:crypto';
import eventsRoutes from '../routes/events.routes';
import walletRoutes from '../routes/wallet.routes';

const ORIGIN = 'https://app.example.test';
let server: http.Server;
let base: string;

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    fs.closeSync(fs.openSync(path.join(env.dir, 'test.db'), 'a'));
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
    const app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use(auditLog);
    app.use('/api/auth', authRoutes);
    app.use('/api/invites', inviteRoutes);
    app.use('/api/events', eventsRoutes);
    app.use('/api/wallet', walletRoutes);
    app.use('/api/admin', adminRoutes);
    app.use('/api/vouchers', voucherRoutes);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 120_000);

afterAll(async () => {
    server?.close();
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

let ipCounter = 0;
/** A fresh address per test, so the guessing limit of one doesn't reach another. */
const freshIp = () => `10.1.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;
let ip = freshIp();

beforeEach(() => {
    resetInviteLimits();
    resetSignupLimits();
    ip = freshIp();
});

async function call(method: string, url: string, { token, body, from = ip }: { token?: string; body?: unknown; from?: string } = {}) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            Origin: ORIGIN,
            'X-Forwarded-For': from,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch { json = {}; }
    return { status: res.status, body: json, text, headers: res.headers };
}

let counter = 0;
async function account({ admin = false, role = 'MEMBER', email }: { admin?: boolean; role?: string; email?: string } = {}) {
    const name = `Person ${++counter}`;
    const user = await prisma.user.create({
        data: {
            nostrPubkey: getPublicKey(generateSecretKey()),
            email: email ?? null,
            encryptedPrivkey: email ? encryptPrivateKey('11'.repeat(32)) : null,
            isAdmin: admin, role: admin ? 'ADMIN' : role,
            termsVersion: '2026-10', termsAcceptedAt: new Date(),
            profile: { create: { name } },
        },
    });
    const session = await createSession(user.id, 'native');
    return { id: user.id, name, token: signAccessToken({ id: user.id, role: user.role, isAdmin: admin }, session.sessionId) };
}

let mike: Awaited<ReturnType<typeof account>>;
beforeAll(async () => { mike = await account({ admin: true }); });

let emailCounter = 0;
const newEmail = () => `newcomer${++emailCounter}@example.test`;

async function emailCode(email: string): Promise<string> {
    const start = await call('POST', '/api/auth/email/start', { body: { email } });
    expect(start.status).toBe(200);
    const message = mail.sent.filter((m) => m.to === email).at(-1)!;
    return /(\d{6})$/.exec(message.subject)![1];
}

async function emailSignUp(email: string, inviteCode?: string) {
    const code = await emailCode(email);
    return call('POST', '/api/auth/email/verify', { body: { email, code, ...(inviteCode !== undefined ? { inviteCode } : {}) } });
}

async function nostrSignIn(secret: Uint8Array, inviteCode?: string, more: Record<string, unknown> = {}) {
    const pubkey = getPublicKey(secret);
    const { body: { challenge } } = await call('GET', `/api/auth/nostr-challenge?pubkey=${pubkey}`);
    const signedEvent = finalizeEvent({
        kind: 27235,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['u', `${ORIGIN}/api/auth/nostr-login`], ['method', 'POST']],
        content: challenge,
    }, secret);
    return call('POST', '/api/auth/nostr-login', { body: { pubkey, signedEvent, ...(inviteCode !== undefined ? { inviteCode } : {}), ...more } });
}

const userByEmail = (email: string) => prisma.user.findUnique({ where: { email } });
const inviteRow = (id: string) => prisma.inviteCode.findUnique({ where: { id } });
const relayAllows = (pubkey: string) => {
    try { return fs.readFileSync(process.env.RELAY_WHITELIST_PATH!, 'utf8').includes(pubkey); } catch { return false; }
};

describe('invite-only sign-up, retired on 1 Dec 2026', () => {
    it('older apps are told sign-up is open, and the admin invite endpoints are gone', async () => {
        expect((await call('GET', '/api/invites/status')).body).toEqual({ inviteOnly: false });
        expect((await call('GET', '/api/admin/invites', { token: mike.token })).status).toBe(404);
        expect((await call('POST', '/api/admin/invites', { token: mike.token, body: {} })).status).toBe(404);
        expect((await call('PUT', '/api/admin/invites/settings', { token: mike.token, body: { inviteOnly: true } })).status).toBe(404);
    });

    it('new accounts need no code, by email or Nostr, and a stray code from an old link changes nothing', async () => {
        expect((await emailSignUp(newEmail())).status).toBe(201);
        expect((await emailSignUp(newEmail(), 'BIES-2222-2222')).status).toBe(201);
        const secret = generateSecretKey();
        expect((await nostrSignIn(secret)).status).toBe(200);
        expect(await prisma.user.findUnique({ where: { nostrPubkey: getPublicKey(secret) } })).not.toBeNull();
        expect((await nostrSignIn(generateSecretKey(), 'BIES-2222-2222')).status).toBe(200);
    });

    it('codes from old links are still read the way people type them', () => {
        expect(CODE_ALPHABET).toHaveLength(31);
        expect(normalizeInviteCode('bies-k7m4-q9tx')).toBe('K7M4Q9TX');
        expect(normalizeInviteCode(' K7M4 Q9TX ')).toBe('K7M4Q9TX');
        expect(normalizeInviteCode('BIES-K7M4-Q9T0')).toBeNull();
        expect(normalizeInviteCode('x'.repeat(65))).toBeNull();
        expect(normalizeInviteCode(12345678)).toBeNull();
    });
});

describe('signing in with a Nostr key', () => {
    it('someone applying for membership gets an applicant’s account, not a member’s', async () => {
        const applicant = generateSecretKey(), member = generateSecretKey();
        expect((await nostrSignIn(applicant, undefined, { membershipApplicant: true })).status).toBe(200);
        expect((await nostrSignIn(member)).status).toBe(200);
        const made = (key: Uint8Array) => prisma.user.findUnique({ where: { nostrPubkey: getPublicKey(key) } });
        expect(await made(applicant)).toMatchObject({ websiteApplicant: true, role: 'ATTENDEE' });
        expect(await made(member)).toMatchObject({ websiteApplicant: false, role: 'MEMBER' });
    });

    it('turns away a request that isn’t a sign-in, whatever its shape', async () => {
        const pubkey = getPublicKey(generateSecretKey());
        const event = { id: 'a'.repeat(64), pubkey, sig: 'b'.repeat(128), kind: 27235, created_at: 1, content: '', tags: [] };
        for (const signedEvent of [undefined, null, 'x', {}, { ...event, kind: 1 }, { ...event, created_at: 'now' }, { ...event, tags: [1] }]) {
            expect((await call('POST', '/api/auth/nostr-login', { body: { pubkey, signedEvent } })).status).toBe(400);
        }
    });
});

describe('Membership website provisioning', () => {
    it('reserves one private key, then claims it with a verified mailbox and basic access', async () => {
        process.env.BIES_MEMBERSHIP_BRIDGE_KEY = 'local-membership-contract-test-key-value';
        const email = newEmail();
        const data = { purpose: 'bies-prospect-v1', id: randomUUID(), email, issued: Math.floor(Date.now()/1000) };
        const payload = JSON.stringify(data);
        const signature = createHmac('sha256', process.env.BIES_MEMBERSHIP_BRIDGE_KEY).update(payload).digest('hex');
        const submit = (sig: string) => fetch(base + '/api/auth/membership-prospect', {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BIES-Provision-Signature': sig }, body: payload,
        });
        expect((await submit('')).status).toBe(401);
        const sent = mail.sent.length;
        expect((await submit(signature)).status).toBe(204);
        const reserved = await prisma.membershipReservation.findUniqueOrThrow({ where: { email } });
        expect((await submit(signature)).status).toBe(204);
        expect(await userByEmail(email)).toBeNull();
        expect(mail.sent.length).toBe(sent);
        expect(relayAllows(reserved.nostrPubkey)).toBe(false);
        const login = await emailSignUp(email);
        expect(login.status).toBe(201);
        expect(login.body.user.nostrPubkey).toBe(reserved.nostrPubkey);
        expect(login.body.user.role).toBe('ATTENDEE');
        expect(login.text).not.toContain(reserved.encryptedPrivkey);
        expect(await prisma.membershipReservation.findUnique({ where: { email } })).toBeNull();
        expect((await submit(signature)).status).toBe(204);
        expect(await prisma.membershipReservation.count({ where: { email } })).toBe(0);
        const token = login.body.token;
        expect((await call('GET','/api/events',{token})).status).toBe(200);
        expect((await call('GET','/api/admin/users',{token})).body.reason).toBe('membership_required');
        expect((await call('POST','/api/events',{token,body:{}})).body.reason).toBe('membership_required');
        // This read checks the account's network-free local wallet status.
        const wallet = await call('GET','/api/wallet/coinos/balance',{token});
        expect(wallet.body.reason).not.toBe('membership_required');
        expect((await call('PUT', '/api/admin/users/'+login.body.user.id+'/role', { token:mike.token,body:{role:'MEMBER'} })).status).toBe(200);
        expect((await call('GET','/api/auth/me',{token})).body.role).toBe('MEMBER');
    });
});
