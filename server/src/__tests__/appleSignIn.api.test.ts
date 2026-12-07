/**
 * Sign in with Apple, end to end: the real auth and account routes against a
 * real SQLite database built from the repo's migrations. Apple is a stand-in
 * (its keys, token and revoke endpoints, answered in place of fetch), with
 * an RSA key made here signing the identity tokens.
 *
 * Covers: a first sign-in making an account with a key BIES holds, the next
 * one finding it, every kind of bad token refused (audience, issuer, nonce,
 * age, signature, algorithm, replay), Apple's key rotation, linking to an
 * email account by a verified real address but never by a relay address,
 * keeping the refresh token encrypted, and confirming deletion, key export
 * and a remote sign-in with Apple instead of an emailed code, with deletion
 * revoking the token with Apple when configured.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, onTestFinished } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-apple-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.RELAY_WHITELIST_PATH = `${dir}/relay/whitelist.txt`;
    process.env.CORS_ORIGIN = 'https://app.example.test';
    process.env.CORS_NATIVE_ORIGIN = 'capacitor://localhost,https://localhost';
    process.env.NOSTR_PRIVATE_RELAY = 'ws://bies-relay.test:7777';
    process.env.NOSTR_RELAYS = 'wss://public-one.test';
    process.env.APPLE_SIGNIN_CLIENT_IDS = 'org.example.bies, org.example.bies.next';
    // The team key is set per test (configureRevocation).
    process.env.APPLE_TEAM_ID = '';
    process.env.APPLE_SIGNIN_KEY_ID = '';
    process.env.APPLE_SIGNIN_KEY = '';
    return { dir };
});

vi.mock('nostr-tools/pool', () => ({
    SimplePool: class {
        async querySync() { return []; }
        publish(urls: string[]) { return urls.map(() => Promise.resolve('')); }
        async get() { return null; }
    },
}));

const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string }[] }));
vi.mock('../services/email.service', () => ({
    sendEmail: vi.fn(async (message: (typeof mail.sent)[number]) => { mail.sent.push(message); }),
}));

import { execSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import jwt from 'jsonwebtoken';
import { getEventHash, verifyEvent } from 'nostr-tools/pure';
import prisma from '../lib/prisma';
import { config } from '../config';
import authRoutes from '../routes/auth.routes';
import accountRoutes from '../routes/account.routes';
import { auditLog } from '../middleware/audit';
import { sanitize } from '../middleware/sanitize';
import { createSession, signAccessToken } from '../services/session.service';
import { deleteAccount } from '../services/account.service';

const NATIVE = 'capacitor://localhost';
const CLIENT_ID = 'org.example.bies';
const ISSUER = 'https://appleid.apple.com';
const RELAY_DOMAIN = 'privaterelay.appleid.com';

// ─── Apple, as a stand-in ─────────────────────────────────────────────────────

function rsaKey(kid: string) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' } };
}

const teamKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });

const apple = {
    keys: [rsaKey('key-one')],
    keyFetches: 0,
    // What reached the token and revoke endpoints, decoded.
    exchanges: [] as Record<string, string>[],
    revocations: [] as Record<string, string>[],
};

const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');

/** The client secret must be an ES256 JWT from the team's key, for this client. */
function checkClientSecret(form: Record<string, string>) {
    const claims = jwt.verify(form.client_secret, teamKey.publicKey, { algorithms: ['ES256'], audience: ISSUER }) as jwt.JwtPayload;
    const header = jwt.decode(form.client_secret, { complete: true })!.header;
    return claims.iss === 'TEAM123456' && claims.sub === form.client_id && header.kid === 'KEY1234567';
}

function answerApple(url: string, init?: RequestInit): Response {
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url === `${ISSUER}/auth/keys`) {
        apple.keyFetches++;
        return json(200, { keys: apple.keys.map((k) => k.jwk) });
    }
    const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')));
    if (!checkClientSecret(form)) return json(400, { error: 'invalid_client' });
    if (url === `${ISSUER}/auth/token`) {
        apple.exchanges.push(form);
        if (form.grant_type !== 'authorization_code' || form.code.startsWith('bad')) return json(400, { error: 'invalid_grant' });
        return json(200, { access_token: `at-${form.code}`, refresh_token: `rt-${form.code}`, token_type: 'Bearer', expires_in: 3600, id_token: 'x' });
    }
    if (url === `${ISSUER}/auth/revoke`) {
        apple.revocations.push(form);
        return new Response('', { status: 200 });
    }
    return json(404, {});
}

const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(`${ISSUER}/`)) return answerApple(url, init);
    return realFetch(input, init);
});

interface TokenOptions {
    sub: string;
    nonce?: string;
    email?: string | null;
    emailVerified?: boolean | 'true' | 'false';
    aud?: string;
    iss?: string;
    iat?: number;
    exp?: number | null;
    nonceClaim?: string;
    key?: ReturnType<typeof rsaKey>;
    algorithm?: jwt.Algorithm;
}

const now = () => Math.floor(Date.now() / 1000);

/** An identity token as Apple makes one, and the raw nonce the app keeps. */
function identityToken(o: TokenOptions): { identityToken: string; nonce: string } {
    const nonce = o.nonce ?? crypto.randomBytes(24).toString('hex');
    const iat = o.iat ?? now();
    const payload: Record<string, unknown> = {
        iss: o.iss ?? ISSUER,
        aud: o.aud ?? CLIENT_ID,
        iat,
        sub: o.sub,
        nonce: o.nonceClaim ?? sha256(nonce),
        nonce_supported: true,
        auth_time: iat,
    };
    if (o.exp !== null) payload.exp = o.exp ?? iat + 600;
    if (o.email !== null && o.email !== undefined) {
        payload.email = o.email;
        payload.email_verified = o.emailVerified ?? 'true';
        if (o.email.endsWith(`@${RELAY_DOMAIN}`)) payload.is_private_email = 'true';
    }
    const key = o.key ?? apple.keys[0];
    const algorithm = o.algorithm ?? 'RS256';
    const token = algorithm === 'HS256'
        ? jwt.sign(payload, 'shared-secret', { algorithm, keyid: key.kid })
        : jwt.sign(payload, key.privateKey, { algorithm, keyid: key.kid });
    return { identityToken: token, nonce };
}

// ─── The server ───────────────────────────────────────────────────────────────

let server: http.Server;
let base: string;

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    fs.closeSync(fs.openSync(path.join(env.dir, 'test.db'), 'a'));
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });

    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.use(sanitize);
    app.use(auditLog);
    app.use('/api/auth', authRoutes);
    app.use('/api/account', accountRoutes);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 120_000);

afterAll(async () => {
    server?.close();
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

let ipCount = 0;
beforeEach(() => {
    apple.exchanges.length = 0;
    apple.revocations.length = 0;
    ipCount++;
});

/** The team's key in place, as APPLE_TEAM_ID, APPLE_SIGNIN_KEY_ID and APPLE_SIGNIN_KEY set it. */
function configureRevocation(on: boolean) {
    config.apple.teamId = on ? 'TEAM123456' : '';
    config.apple.keyId = on ? 'KEY1234567' : '';
    config.apple.key = on ? (teamKey.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string) : '';
}

async function call(method: string, url: string, { token, body }: { token?: string; body?: unknown } = {}) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            Origin: NATIVE,
            'X-Forwarded-For': `198.51.100.${ipCount % 250}`,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

const newSub = () => `001234.${crypto.randomBytes(16).toString('hex')}.0123`;

async function appleSignIn(o: TokenOptions & { code?: string; givenName?: string; familyName?: string }) {
    const { identityToken: token, nonce } = identityToken(o);
    return call('POST', '/api/auth/apple', {
        body: {
            identityToken: token, nonce, authorizationCode: o.code ?? `code-${crypto.randomBytes(6).toString('hex')}`,
            ...(o.givenName ? { givenName: o.givenName } : {}), ...(o.familyName ? { familyName: o.familyName } : {}),
        },
    });
}

async function signInByEmail(email: string) {
    expect((await call('POST', '/api/auth/email/start', { body: { email } })).status).toBe(200);
    const message = [...mail.sent].reverse().find((m) => m.to === email)!;
    const code = /(\d{6})$/.exec(message.subject)![1];
    const r = await call('POST', '/api/auth/email/verify', { body: { email, code } });
    expect([200, 201]).toContain(r.status);
    return r.body as { token: string; user: { id: string } };
}

// ─── Signing in ───────────────────────────────────────────────────────────────

describe('POST /api/auth/apple', () => {
    it('makes an account with a key BIES holds on the first sign-in, and finds it on the next', async () => {
        configureRevocation(true);
        onTestFinished(() => configureRevocation(false));
        const sub = newSub();
        const email = `abc123@${RELAY_DOMAIN}`;

        const first = await appleSignIn({ sub, email, code: 'code-first', givenName: 'Ana', familyName: 'Pérez' });
        expect(first.status).toBe(201);
        expect(first.body.isNewUser).toBe(true);
        expect(first.body.token).toEqual(expect.any(String));
        expect(first.body.refreshToken).toEqual(expect.any(String));
        expect(first.body.user).toMatchObject({ hostedKey: true, appleId: true, email, termsAccepted: false, profile: { name: 'Ana Pérez' } });
        // Apple's user id never leaves the server.
        expect(JSON.stringify(first.body)).not.toContain(sub);

        const row = await prisma.user.findUnique({ where: { id: first.body.user.id } });
        expect(row).toMatchObject({ appleSub: sub, email, role: 'MEMBER' });
        expect(row!.encryptedPrivkey).toBeTruthy();
        // The refresh token is kept, encrypted.
        expect(apple.exchanges).toEqual([expect.objectContaining({ client_id: CLIENT_ID, code: 'code-first', grant_type: 'authorization_code' })]);
        expect(row!.appleRefreshToken).toBeTruthy();
        expect(row!.appleRefreshToken).not.toContain('rt-code-first');

        // Again: Apple gives no email or name after the first time.
        const again = await appleSignIn({ sub, code: 'code-again' });
        expect(again.status).toBe(200);
        expect(again.body.isNewUser).toBe(false);
        expect(again.body.user.id).toBe(first.body.user.id);
        // One token is enough: the second code isn't swapped.
        expect(apple.exchanges).toHaveLength(1);

        expect(await prisma.auditLog.count({ where: { userId: first.body.user.id, action: 'AUTH_APPLE_LOGIN' } })).toBe(2);
    });

    it('signs in without keeping a token when the team key is not configured', async () => {
        const r = await appleSignIn({ sub: newSub(), email: `def456@${RELAY_DOMAIN}` });
        expect(r.status).toBe(201);
        expect(apple.exchanges).toHaveLength(0);
        expect((await prisma.user.findUnique({ where: { id: r.body.user.id } }))!.appleRefreshToken).toBeNull();
    });

    it("still signs in when Apple won't swap the code", async () => {
        configureRevocation(true);
        onTestFinished(() => configureRevocation(false));
        const r = await appleSignIn({ sub: newSub(), code: 'bad-code' });
        expect(r.status).toBe(201);
        expect(apple.exchanges).toHaveLength(1);
        expect((await prisma.user.findUnique({ where: { id: r.body.user.id } }))!.appleRefreshToken).toBeNull();
    });

    it('accepts a token for any of the configured bundle IDs', async () => {
        expect((await appleSignIn({ sub: newSub(), aud: 'org.example.bies.next' })).status).toBe(201);
    });

    it('refuses every token that is not valid, fresh, for this app and this nonce, with a bare 401', async () => {
        const before = await prisma.user.count();
        const stranger = rsaKey('key-one'); // Apple's key id, someone else's key
        const unknown = rsaKey('key-nobody-has');
        const cases: Record<string, () => { identityToken: string; nonce: string }> = {
            'another app': () => identityToken({ sub: newSub(), aud: 'org.example.someone-else' }),
            'another issuer': () => identityToken({ sub: newSub(), iss: 'https://appleid.example.test' }),
            'another nonce': () => ({ ...identityToken({ sub: newSub() }), nonce: 'the-app-never-made-this-one' }),
            'the raw nonce in the token': () => { const n = 'raw-nonce-0123456789'; return identityToken({ sub: newSub(), nonce: n, nonceClaim: n }); },
            'expired': () => identityToken({ sub: newSub(), iat: now() - 3600, exp: now() - 1800 }),
            'no expiry': () => identityToken({ sub: newSub(), exp: null }),
            'issued long ago': () => identityToken({ sub: newSub(), iat: now() - 3600, exp: now() + 3600 }),
            'issued in the future': () => identityToken({ sub: newSub(), iat: now() + 900, exp: now() + 1500 }),
            'signed by another key': () => identityToken({ sub: newSub(), key: stranger }),
            'signed by an unknown key': () => identityToken({ sub: newSub(), key: unknown }),
            'HS256': () => identityToken({ sub: newSub(), algorithm: 'HS256' }),
        };
        for (const [name, make] of Object.entries(cases)) {
            const { identityToken: token, nonce } = make();
            const r = await call('POST', '/api/auth/apple', { body: { identityToken: token, nonce, authorizationCode: 'code-x' } });
            expect(r.status, name).toBe(401);
            expect(r.body, name).toEqual({ error: "Sign in with Apple didn't work. Please try again.", reason: 'apple_failed' });
        }
        // Not a JWT at all.
        expect((await call('POST', '/api/auth/apple', { body: { identityToken: 'a.b.c', nonce: 'n'.repeat(20), authorizationCode: 'c' } })).status).toBe(401);
        // alg "none".
        const unsigned = jwt.sign({ iss: ISSUER, aud: CLIENT_ID, sub: newSub(), nonce: sha256('n'.repeat(20)), exp: now() + 600 }, '', { algorithm: 'none' });
        expect((await call('POST', '/api/auth/apple', { body: { identityToken: unsigned, nonce: 'n'.repeat(20), authorizationCode: 'c' } })).status).toBe(401);
        expect(await prisma.user.count()).toBe(before);
    });

    it('takes each token once', async () => {
        const { identityToken: token, nonce } = identityToken({ sub: newSub() });
        const body = { identityToken: token, nonce, authorizationCode: 'code-once' };
        expect((await call('POST', '/api/auth/apple', { body })).status).toBe(201);
        expect((await call('POST', '/api/auth/apple', { body })).status).toBe(401);
    });

    it("fetches Apple's keys again for a key id it doesn't know (key rotation)", async () => {
        expect((await appleSignIn({ sub: newSub() })).status).toBe(201);
        const fetches = apple.keyFetches;
        const rotated = rsaKey('key-two');
        apple.keys.push(rotated);
        onTestFinished(() => { apple.keys = apple.keys.filter((k) => k !== rotated); });
        expect((await appleSignIn({ sub: newSub(), key: rotated })).status).toBe(201);
        expect(apple.keyFetches).toBe(fetches + 1);
        // Known now: no fetch.
        expect((await appleSignIn({ sub: newSub(), key: rotated })).status).toBe(201);
        expect(apple.keyFetches).toBe(fetches + 1);
    });

    it('is off without APPLE_SIGNIN_CLIENT_IDS', async () => {
        const ids = config.apple.clientIds;
        config.apple.clientIds = [];
        onTestFinished(() => { config.apple.clientIds = ids; });
        const r = await appleSignIn({ sub: newSub() });
        expect(r.status).toBe(503);
        expect(r.body.reason).toBe('apple_unavailable');
    });

    it('needs the nonce and the authorization code', async () => {
        const { identityToken: token, nonce } = identityToken({ sub: newSub() });
        expect((await call('POST', '/api/auth/apple', { body: { identityToken: token, authorizationCode: 'c' } })).status).toBe(400);
        expect((await call('POST', '/api/auth/apple', { body: { identityToken: token, nonce } })).status).toBe(400);
    });

    it('refuses other sites', async () => {
        const { identityToken: token, nonce } = identityToken({ sub: newSub() });
        const res = await fetch(`${base}/api/auth/apple`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
            body: JSON.stringify({ identityToken: token, nonce, authorizationCode: 'c' }),
        });
        expect(res.status).toBe(403);
    });
});

// ─── Linking ──────────────────────────────────────────────────────────────────

describe('the first Sign in with Apple, for an address with an account', () => {
    it("links to the email account when Apple vouches for that real address", async () => {
        const email = 'linked@example.test';
        const account = await signInByEmail(email);
        const sub = newSub();
        const r = await appleSignIn({ sub, email: 'Linked@Example.test', emailVerified: true, givenName: 'Not', familyName: 'Used' });
        expect(r.status).toBe(200);
        expect(r.body.isNewUser).toBe(false);
        expect(r.body.user.id).toBe(account.user.id);
        expect(r.body.user.appleId).toBe(true);
        expect((await prisma.user.findUnique({ where: { id: account.user.id } }))!.appleSub).toBe(sub);
        // The account had no name: Apple's fills it.
        expect(r.body.user.profile.name).toBe('Not Used');
        expect(await prisma.auditLog.count({ where: { userId: account.user.id, action: 'AUTH_APPLE_LINKED' } })).toBe(1);
        // From now on the Apple ID finds it without an email.
        expect((await appleSignIn({ sub })).body.user.id).toBe(account.user.id);
    });

    it("doesn't link when Apple hasn't verified the address", async () => {
        const email = 'unverified@example.test';
        const account = await signInByEmail(email);
        const r = await appleSignIn({ sub: newSub(), email, emailVerified: 'false' });
        expect(r.status).toBe(201);
        expect(r.body.user.id).not.toBe(account.user.id);
        expect(r.body.user.email).toBeNull();
    });

    it('never links by a private relay address', async () => {
        const relay = `xyz789@${RELAY_DOMAIN}`;
        const account = await signInByEmail(relay);
        const r = await appleSignIn({ sub: newSub(), email: relay, emailVerified: true });
        expect(r.status).toBe(201);
        expect(r.body.user.id).not.toBe(account.user.id);
        // The address stays with the account that had it.
        expect(r.body.user.email).toBeNull();
        expect((await prisma.user.findUnique({ where: { id: account.user.id } }))!.appleSub).toBeNull();
    });

    it('refuses an address whose account another Apple ID signs in to', async () => {
        const email = 'taken-by-apple@example.test';
        expect((await appleSignIn({ sub: newSub(), email, emailVerified: true })).status).toBe(201);
        const r = await appleSignIn({ sub: newSub(), email, emailVerified: true });
        expect(r.status).toBe(409);
        expect(r.body.reason).toBe('apple_other_id');
    });

    it('refuses as email sign-in does: a suspended account is not linked or signed in', async () => {
        const email = 'suspended-link@example.test';
        const account = await signInByEmail(email);
        await prisma.user.update({ where: { id: account.user.id }, data: { isBanned: true } });
        const r = await appleSignIn({ sub: newSub(), email, emailVerified: true });
        expect(r.status).toBe(403);
        expect(r.body.reason).toBe('suspended');
        expect((await prisma.user.findUnique({ where: { id: account.user.id } }))!.appleSub).toBeNull();
    });
});

// ─── Confirming with Apple instead of an emailed code ─────────────────────────

/** Another device of the same member: a second session. */
async function secondDevice(userId: string) {
    const session = await createSession(userId, 'native');
    return signAccessToken({ id: userId, role: 'MEMBER', isAdmin: false }, session.sessionId);
}

describe('deleting a Sign in with Apple account', () => {
    it('confirms with a fresh Sign in with Apple for the same Apple ID, and revokes the kept token', async () => {
        configureRevocation(true);
        onTestFinished(() => configureRevocation(false));
        const sub = newSub();
        const signedIn = await appleSignIn({ sub, email: `del1@${RELAY_DOMAIN}`, code: 'code-del1' });
        const { token, user } = signedIn.body;

        const start = await call('POST', '/api/account/delete/start', { token, body: { lang: 'en', apple: true } });
        expect(start.status).toBe(200);
        expect(start.body).toEqual({ method: 'apple', nonce: expect.stringMatching(/^[0-9a-f]{64}$/) });
        // No email: the relay address may never deliver it.
        expect(mail.sent.some((m) => m.to === `del1@${RELAY_DOMAIN}`)).toBe(false);

        const proof = identityToken({ sub, nonce: start.body.nonce });
        const done = await call('POST', '/api/account/delete', { token, body: { lang: 'en', apple: { identityToken: proof.identityToken, authorizationCode: 'code-del1-again' } } });
        expect(done.status).toBe(200);
        expect(done.body.deleted).toBe(true);
        expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
        // The kept refresh token, revoked for the bundle ID it came from.
        expect(apple.revocations).toEqual([expect.objectContaining({ client_id: CLIENT_ID, token: 'rt-code-del1', token_type_hint: 'refresh_token' })]);
        const record = await prisma.auditLog.findFirst({ where: { action: 'ACCOUNT_DELETED', resource: `user:${user.id}` } });
        expect(JSON.parse(record!.metadata)).toMatchObject({ appleRevoked: true });
    });

    it('refuses another Apple ID, an old nonce, and a reused token', async () => {
        const sub = newSub();
        const { token, user } = (await appleSignIn({ sub })).body;
        const start = await call('POST', '/api/account/delete/start', { token, body: { apple: true } });

        const other = identityToken({ sub: newSub(), nonce: start.body.nonce });
        const refused = await call('POST', '/api/account/delete', { token, body: { apple: { identityToken: other.identityToken } } });
        expect(refused.status).toBe(400);
        expect(refused.body.reason).toBe('apple_failed');

        const stale = identityToken({ sub, nonce: 'a'.repeat(64) });
        expect((await call('POST', '/api/account/delete', { token, body: { apple: { identityToken: stale.identityToken } } })).body.reason).toBe('apple_failed');

        // Without starting, or after the challenge is used: start again.
        const right = identityToken({ sub, nonce: start.body.nonce });
        expect((await call('POST', '/api/account/delete', { token, body: { apple: { identityToken: right.identityToken } } })).status).toBe(200);
        const again = await call('POST', '/api/account/delete', { token, body: { apple: { identityToken: right.identityToken } } });
        expect(again.status).not.toBe(200);
        expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
    });

    it("can't be confirmed with Apple by an account that has no Apple ID", async () => {
        const { token, user } = await signInByEmail('no-apple@example.test');
        // apple: true on an email account still emails a code.
        const start = await call('POST', '/api/account/delete/start', { token, body: { apple: true } });
        expect(start.body.method).toBe('email');
        const proof = identityToken({ sub: newSub(), nonce: 'b'.repeat(64) });
        const r = await call('POST', '/api/account/delete', { token, body: { apple: { identityToken: proof.identityToken } } });
        expect(r.status).toBe(400);
        expect(await prisma.user.findUnique({ where: { id: user.id } })).not.toBeNull();
    });

    it('swaps the fresh code for a token to revoke when none was kept', async () => {
        const sub = newSub();
        const { token } = (await appleSignIn({ sub })).body; // not configured: nothing kept
        configureRevocation(true);
        onTestFinished(() => configureRevocation(false));
        const start = await call('POST', '/api/account/delete/start', { token, body: { apple: true } });
        const proof = identityToken({ sub, nonce: start.body.nonce, aud: 'org.example.bies.next' });
        const done = await call('POST', '/api/account/delete', { token, body: { apple: { identityToken: proof.identityToken, authorizationCode: 'code-fresh' } } });
        expect(done.status).toBe(200);
        expect(apple.exchanges).toEqual([expect.objectContaining({ client_id: 'org.example.bies.next', code: 'code-fresh' })]);
        expect(apple.revocations).toEqual([expect.objectContaining({ client_id: 'org.example.bies.next', token: 'rt-code-fresh' })]);
    });

    it('still deletes, with a warning, when revoking is not configured', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        onTestFinished(() => warn.mockRestore());
        const sub = newSub();
        const { token, user } = (await appleSignIn({ sub })).body;
        const start = await call('POST', '/api/account/delete/start', { token, body: { apple: true } });
        const proof = identityToken({ sub, nonce: start.body.nonce });
        expect((await call('POST', '/api/account/delete', { token, body: { apple: { identityToken: proof.identityToken, authorizationCode: 'c' } } })).status).toBe(200);
        expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
        expect(apple.revocations).toHaveLength(0);
        expect(warn.mock.calls.some((args) => String(args[0]).includes('without revoking Sign in with Apple'))).toBe(true);
    });

    it('also revokes when an admin purges the account', async () => {
        configureRevocation(true);
        onTestFinished(() => configureRevocation(false));
        const { user } = (await appleSignIn({ sub: newSub(), code: 'code-purged' })).body;
        await deleteAccount(user.id, { notify: false, retract: false });
        expect(apple.revocations).toEqual([expect.objectContaining({ token: 'rt-code-purged' })]);
    });
});

describe('taking the key of a Sign in with Apple account', () => {
    it('confirms with Apple instead of an emailed code', async () => {
        const sub = newSub();
        const { token, user } = (await appleSignIn({ sub, email: `key1@${RELAY_DOMAIN}` })).body;
        const start = await call('POST', '/api/account/key/start', { token, body: { apple: true } });
        expect(start.body).toEqual({ method: 'apple', nonce: expect.stringMatching(/^[0-9a-f]{64}$/) });

        const wrong = identityToken({ sub: newSub(), nonce: start.body.nonce });
        expect((await call('POST', '/api/account/key/export', { token, body: { apple: { identityToken: wrong.identityToken } } })).status).toBe(400);

        const proof = identityToken({ sub, nonce: start.body.nonce });
        const exported = await call('POST', '/api/account/key/export', { token, body: { apple: { identityToken: proof.identityToken } } });
        expect(exported.status).toBe(200);
        expect(exported.body.secretKey).toMatch(/^[0-9a-f]{64}$/);
        expect(exported.body.challenge).toEqual(expect.any(String));
        expect(user.hostedKey).toBe(true);
    });

    it('needs a code or Apple, not both', async () => {
        const { token } = (await appleSignIn({ sub: newSub() })).body;
        const proof = identityToken({ sub: newSub() });
        expect((await call('POST', '/api/account/key/export', { token, body: {} })).status).toBe(400);
        expect((await call('POST', '/api/account/key/export', { token, body: { code: '123456', apple: { identityToken: proof.identityToken } } })).status).toBe(400);
    });
});

describe('approving a remote sign-in from a Sign in with Apple account', () => {
    it('confirms with Apple, for this request on this device only', async () => {
        const sub = newSub();
        const { token, user } = (await appleSignIn({ sub, email: `remote1@${RELAY_DOMAIN}` })).body;
        const event = { kind: 27236, created_at: now(), content: '{"name":"Alice"}', tags: [['auth', 'satlantis']] };
        const eventId = getEventHash({ ...event, pubkey: user.nostrPubkey });
        const start = await call('POST', '/api/account/remote-login/start', { token, body: { lang: 'en', eventId, apple: true } });
        expect(start.body).toEqual({ method: 'apple', nonce: expect.stringMatching(/^[0-9a-f]{64}$/) });
        const proof = identityToken({ sub, nonce: start.body.nonce });

        // Another of the member's devices, or another request, can't use it.
        const otherDevice = await secondDevice(user.id);
        expect((await call('POST', '/api/account/remote-login/sign', { token: otherDevice, body: { event, apple: { identityToken: proof.identityToken } } })).status).toBe(400);
        const substitute = { ...event, created_at: event.created_at - 1 };
        expect((await call('POST', '/api/account/remote-login/sign', { token, body: { event: substitute, apple: { identityToken: proof.identityToken } } })).status).toBe(400);

        const signed = await call('POST', '/api/account/remote-login/sign', { token, body: { event, apple: { identityToken: proof.identityToken } } });
        expect(signed.status).toBe(200);
        expect(signed.body.event).toMatchObject({ ...event, pubkey: user.nostrPubkey });
        expect(verifyEvent(signed.body.event)).toBe(true);
    });
});
