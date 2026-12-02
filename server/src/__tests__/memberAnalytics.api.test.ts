/**
 * A member's own Analytics (GET /api/analytics/me): the views of their
 * published pages, how many other members saved them, their followers and
 * their most viewed pages. Any member may ask, for their own pages only.
 * Real routes against a real SQLite database built from the repo's
 * migrations.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-member-analytics-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.RELAY_WHITELIST_PATH = `${dir}/relay/whitelist.txt`;
    return { dir };
});

import { execSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import prisma from '../lib/prisma';
import analyticsRoutes from '../routes/analytics.routes';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { createSession, signAccessToken } from '../services/session.service';

let server: http.Server;
let base: string;

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
    const app = express();
    app.use(express.json());
    app.use('/api/analytics', analyticsRoutes);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 120_000);

afterAll(async () => {
    server?.close();
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function get(url: string, token?: string) {
    const res = await fetch(`${base}${url}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: res.status, body: await res.json().catch(() => null) };
}

async function member(name: string) {
    const user = await prisma.user.create({ data: { nostrPubkey: getPublicKey(generateSecretKey()), role: 'MEMBER', profile: { create: { name } } } });
    const session = await createSession(user.id, 'native');
    return { id: user.id, token: signAccessToken({ id: user.id, role: 'MEMBER', isAdmin: false }, session.sessionId) };
}

describe("a member's own analytics", () => {
    it('counts views, saves by others and followers of their own published pages only', async () => {
        const ana = await member('Ana');
        const carlos = await member('Carlos');
        await prisma.profile.update({ where: { userId: ana.id }, data: { viewCount: 4 } });
        const published = await prisma.course.create({ data: { authorId: ana.id, title: 'Coffee from seed to cup', status: 'active', viewCount: 9 } });
        await prisma.course.create({ data: { authorId: ana.id, title: 'A draft', status: 'draft', viewCount: 50 } });
        await prisma.course.create({ data: { authorId: carlos.id, title: "Carlos's course", status: 'active', viewCount: 70 } });
        await prisma.discoveryMark.createMany({ data: [
            { userId: carlos.id, kind: 'course', target: published.id, field: 'saved' },
            // Her own save doesn't count.
            { userId: ana.id, kind: 'course', target: published.id, field: 'saved' },
        ] });
        await prisma.follow.create({ data: { followerId: carlos.id, followingId: ana.id } });

        const mine = await get('/api/analytics/me', ana.token);
        expect(mine.status).toBe(200);
        expect(mine.body.views).toBe(13);
        expect(mine.body.saves).toBe(1);
        expect(mine.body.followers).toBe(1);
        expect(mine.body.pages.map((p: { kind: string; views: number }) => [p.kind, p.views])).toEqual([['course', 9], ['profile', 4]]);

        expect((await get('/api/analytics/me')).status).toBe(401);
    });
});
