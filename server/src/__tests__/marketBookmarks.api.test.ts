/**
 * The marketplace's saved listings (marketplace.routes.ts): a member saves
 * and unsaves a listing's address, and the Saved tab reads back only their
 * own. Real routes against a real SQLite database built from the repo's
 * migrations.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-market-bookmarks-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.RELAY_WHITELIST_PATH = `${dir}/relay/whitelist.txt`;
    return { dir };
});

vi.mock('nostr-tools/pool', () => ({
    SimplePool: class {
        publish(urls: string[]) { return urls.map(() => Promise.resolve('')); }
        async querySync() { return []; }
        async get() { return null; }
    },
}));

import { execSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import prisma from '../lib/prisma';
import marketplaceRoutes from '../routes/marketplace.routes';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { createSession, signAccessToken } from '../services/session.service';

let server: http.Server;
let base: string;

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
    const app = express();
    app.use(express.json());
    app.use('/api/marketplace', marketplaceRoutes);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 120_000);

afterAll(async () => {
    server?.close();
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function call(method: string, url: string, token?: string, body?: unknown) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}

async function member(): Promise<string> {
    const user = await prisma.user.create({ data: { nostrPubkey: getPublicKey(generateSecretKey()), role: 'MEMBER', profile: { create: { name: 'Member' } } } });
    const session = await createSession(user.id, 'native');
    return signAccessToken({ id: user.id, role: 'MEMBER', isAdmin: false }, session.sessionId);
}

const naddr = (n: number) => 'naddr1' + 'qqq'.repeat(n + 4);

describe('saved marketplace listings', () => {
    it('lists only the member\'s own saved listings, without the ones they unsaved', async () => {
        const ana = await member();
        const carlos = await member();
        await call('PUT', '/api/marketplace/bookmark', ana, { naddr: naddr(1), saved: true });
        await call('PUT', '/api/marketplace/bookmark', ana, { naddr: naddr(2), saved: true });
        await call('PUT', '/api/marketplace/bookmark', ana, { naddr: naddr(2), saved: false });
        await call('PUT', '/api/marketplace/bookmark', carlos, { naddr: naddr(3), saved: true });

        const mine = await call('GET', '/api/marketplace/bookmarks', ana);
        expect(mine.status).toBe(200);
        expect(mine.body).toEqual({ saved: [naddr(1)] });
        expect((await call('GET', '/api/marketplace/bookmarks', carlos)).body).toEqual({ saved: [naddr(3)] });
        expect((await call('GET', '/api/marketplace/bookmarks')).status).toBe(401);
    });
});
