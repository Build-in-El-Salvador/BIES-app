/**
 * A course's team (its listing details' `team`): the members who work on it
 * beside its author, each with an optional role. Its author sets it; members
 * see it by name, without anyone they blocked; signed out, nobody. Real
 * routes against a real SQLite database built from the repo's migrations.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-course-team-test-${process.pid}-${Date.now()}`;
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
import coursesRoutes from '../routes/courses.routes';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { createSession, signAccessToken } from '../services/session.service';

let server: http.Server;
let base: string;

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
    const app = express();
    app.use(express.json());
    app.use('/api/courses', coursesRoutes);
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

async function member(name: string) {
    const user = await prisma.user.create({ data: { nostrPubkey: getPublicKey(generateSecretKey()), role: 'MEMBER', profile: { create: { name } } } });
    const session = await createSession(user.id, 'native');
    return { id: user.id, token: signAccessToken({ id: user.id, role: 'MEMBER', isAdmin: false }, session.sessionId) };
}

describe("a course's team", () => {
    it('keeps members who exist once, never its author, and shows them by name to members', async () => {
        const ana = await member('Ana');
        const carlos = await member('Carlos');
        const mara = await member('Mara');
        const lucia = await member('Lucia');

        const created = await call('POST', '/api/courses', ana.token, {
            title: 'Coffee from seed to cup',
            listingDetails: { team: [
                { userId: carlos.id, role: 'Course photography' },
                { userId: carlos.id, role: 'Twice' },
                { userId: ana.id, role: 'Author' },
                { userId: 'nobody-here' },
                { userId: mara.id },
            ] },
        });
        expect(created.status).toBe(201);
        expect(created.body.listingDetails.team).toEqual([{ userId: carlos.id, role: 'Course photography' }, { userId: mara.id }]);
        await prisma.course.update({ where: { id: created.body.id }, data: { status: 'active' } });

        // Members see the team by name; the ids are the author's to edit.
        const seen = await call('GET', `/api/courses/${created.body.id}`, lucia.token);
        expect(seen.body.team.map((m: { name: string; role: string }) => [m.name, m.role])).toEqual([['Carlos', 'Course photography'], ['Mara', '']]);
        expect(seen.body.listingDetails.team).toBeUndefined();
        expect((await call('GET', `/api/courses/${created.body.id}`, ana.token)).body.listingDetails.team).toHaveLength(2);

        // Signed out: nobody by name.
        expect((await call('GET', `/api/courses/${created.body.id}`)).body.team).toEqual([]);

        // Someone the viewer blocked isn't on it for them.
        await prisma.block.create({ data: { blockerId: lucia.id, blockedId: carlos.id } });
        const blocked = await call('GET', `/api/courses/${created.body.id}`, lucia.token);
        expect(blocked.body.team.map((m: { name: string }) => m.name)).toEqual(['Mara']);

        // Editing replaces it.
        const edited = await call('PUT', `/api/courses/${created.body.id}`, ana.token, { listingDetails: { team: [{ userId: lucia.id, role: 'Tasting notes' }] } });
        expect(edited.status).toBe(200);
        expect(edited.body.listingDetails.team).toEqual([{ userId: lucia.id, role: 'Tasting notes' }]);
    });

    it("never names someone in a block with its author, whoever blocked whom", async () => {
        const ana = await member('Ana B');
        const blockedByAna = await member('Blocked By Ana');
        const blockedAna = await member('Blocked Ana');
        const friend = await member('Friend');
        await prisma.block.createMany({ data: [{ blockerId: ana.id, blockedId: blockedByAna.id }, { blockerId: blockedAna.id, blockedId: ana.id }] });
        const team = [blockedByAna, blockedAna, friend].map((m) => ({ userId: m.id }));
        const created = await call('POST', '/api/courses', ana.token, { title: 'Roasting at home', listingDetails: { team } });
        expect(created.status).toBe(201);
        expect(created.body.listingDetails.team).toEqual([{ userId: friend.id }]);
        const edited = await call('PUT', `/api/courses/${created.body.id}`, ana.token, { listingDetails: { team } });
        expect(edited.body.listingDetails.team).toEqual([{ userId: friend.id }]);
    });
});
