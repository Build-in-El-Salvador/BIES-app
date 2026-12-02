/**
 * Courses are free for now: a price is refused when a course is created or
 * edited, a course priced from before isn't listed and can't go to review or
 * be approved, and the whole free flow works — a member writes a course with
 * a reading and a video lesson, staff approve it, and another member enrols,
 * reads both lessons and finishes it. Real routes against a real SQLite
 * database built from the repo's migrations.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-courses-free-test-${process.pid}-${Date.now()}`;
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
import adminRoutes from '../routes/admin.routes';
import { FREE_ONLY } from '../controllers/courses.controller';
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
    app.use('/api/admin', adminRoutes);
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

async function member(name: string, isAdmin = false) {
    const user = await prisma.user.create({
        data: { nostrPubkey: getPublicKey(generateSecretKey()), role: 'MEMBER', isAdmin, profile: { create: { name } } },
    });
    const session = await createSession(user.id, 'native');
    return { id: user.id, token: signAccessToken({ id: user.id, role: 'MEMBER', isAdmin }, session.sessionId) };
}

const listedIds = async (token: string, query = '') =>
    ((await call('GET', `/api/courses?limit=50${query}`, token)).body.data as { id: string }[]).map((c) => c.id);

describe('courses are free for now', () => {
    it('refuses a price when a course is created or edited', async () => {
        const ana = await member('Ana');

        const priced = await call('POST', '/api/courses', ana.token, { title: 'Paid course', priceSats: 2100 });
        expect(priced.status).toBe(400);
        expect(priced.body.details).toEqual([expect.objectContaining({ field: 'priceSats', message: FREE_ONLY })]);

        const free = await call('POST', '/api/courses', ana.token, { title: 'Free course', priceSats: 0 });
        expect(free.status).toBe(201);
        expect(free.body.priceSats).toBe(0);

        const repriced = await call('PUT', `/api/courses/${free.body.id}`, ana.token, { priceSats: 500 });
        expect(repriced.status).toBe(400);
        expect((await prisma.course.findUnique({ where: { id: free.body.id } }))!.priceSats).toBe(0);

        expect((await call('PUT', `/api/courses/${free.body.id}`, ana.token, { priceSats: 0, title: 'Still free' })).status).toBe(200);
    });

    it('keeps a course priced from before out of the list, review and approval until it is saved free', async () => {
        const ana = await member('Ana');
        const carlos = await member('Carlos');
        const staff = await member('Staff', true);

        const old = await prisma.course.create({
            data: { authorId: ana.id, title: 'Priced before', priceSats: 5000, status: 'active', isPublished: true },
        });
        const free = await prisma.course.create({
            data: { authorId: ana.id, title: 'Free and live', status: 'active', isPublished: true },
        });
        const listed = await listedIds(carlos.token);
        expect(listed).toContain(free.id);
        expect(listed).not.toContain(old.id);
        // An older app's "Paid" filter finds nothing.
        expect(await listedIds(carlos.token, '&priced=paid')).toEqual([]);

        // A priced draft can't go to review, and staff can't approve one.
        const draft = await prisma.course.create({ data: { authorId: ana.id, title: 'Priced draft', priceSats: 1000 } });
        await prisma.lesson.create({ data: { courseId: draft.id, title: 'One', type: 'TEXT', position: 0, content: '{"markdown":"Hi"}' } });
        const submitted = await call('POST', `/api/courses/${draft.id}/submit`, ana.token);
        expect(submitted.status).toBe(400);
        expect(submitted.body.error).toBe(FREE_ONLY);

        await prisma.course.update({ where: { id: draft.id }, data: { status: 'pending-review' } });
        expect((await call('PUT', `/api/admin/courses/${draft.id}/review`, staff.token, { action: 'approve' })).status).toBe(400);
        expect((await prisma.course.findUnique({ where: { id: draft.id } }))!.status).toBe('pending-review');

        // Saved free, it goes through.
        await prisma.course.update({ where: { id: draft.id }, data: { status: 'draft' } });
        expect((await call('PUT', `/api/courses/${draft.id}`, ana.token, { priceSats: 0 })).status).toBe(200);
        expect((await call('POST', `/api/courses/${draft.id}/submit`, ana.token)).status).toBe(200);
        expect((await call('PUT', `/api/admin/courses/${draft.id}/review`, staff.token, { action: 'approve' })).status).toBe(200);
        expect(await listedIds(carlos.token)).toContain(draft.id);
    });

    it('works from a new draft to a finished course', async () => {
        const ana = await member('Ana');
        const carlos = await member('Carlos');
        const staff = await member('Staff', true);

        // Ana writes a course: a reading and a video lesson.
        const course = (await call('POST', '/api/courses', ana.token, { title: 'Coffee from seed to cup', summary: 'From the hillside to the cup.' })).body;
        expect(course.status).toBe('draft');
        const reading = await call('POST', `/api/courses/${course.id}/lessons`, ana.token, { type: 'TEXT', title: 'Reading the landscape', markdown: '# The farm\n\nHello.', durationSec: 480 });
        const video = await call('POST', `/api/courses/${course.id}/lessons`, ana.token, { type: 'VIDEO', title: 'Picking cherries', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
        expect([reading.status, video.status]).toEqual([201, 201]);
        expect(video.body.content.videoUrl).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');

        // Edit, reorder and delete work; the course isn't listed while a draft.
        expect((await call('PUT', `/api/courses/${course.id}/lessons/${reading.body.id}`, ana.token, { type: 'TEXT', title: 'Reading the land', markdown: 'Edited.' })).status).toBe(200);
        expect((await call('PUT', `/api/courses/${course.id}/lessons/reorder`, ana.token, { order: [video.body.id, reading.body.id] })).status).toBe(200);
        expect((await call('PUT', `/api/courses/${course.id}/lessons/reorder`, ana.token, { order: [reading.body.id, video.body.id] })).status).toBe(200);
        const extra = await call('POST', `/api/courses/${course.id}/lessons`, ana.token, { type: 'TEXT', title: 'Spare', markdown: 'Gone soon.' });
        expect((await call('DELETE', `/api/courses/${course.id}/lessons/${extra.body.id}`, ana.token)).status).toBe(200);
        expect(await listedIds(carlos.token)).not.toContain(course.id);
        expect((await call('GET', `/api/courses/${course.id}`, carlos.token)).status).toBe(404);

        // Review: submitted, then approved by staff (never by its author).
        expect((await call('POST', `/api/courses/${course.id}/submit`, ana.token)).body.status).toBe('pending-review');
        expect((await call('PUT', `/api/admin/courses/${course.id}/review`, ana.token, { action: 'approve' })).status).toBe(403);
        expect((await call('PUT', `/api/admin/courses/${course.id}/review`, staff.token, { action: 'approve' })).body.status).toBe('active');

        // Carlos finds it, enrols, reads both lessons and finishes it.
        expect(await listedIds(carlos.token)).toContain(course.id);
        const shown = (await call('GET', `/api/courses/${course.id}`, carlos.token)).body;
        expect(shown.lessons.map((l: { title: string }) => l.title)).toEqual(['Reading the land', 'Picking cherries']);
        expect(shown.enrolled).toBe(false);
        expect((await call('GET', `/api/courses/${course.id}/lessons/${reading.body.id}`, carlos.token)).status).toBe(402);

        expect((await call('POST', `/api/courses/${course.id}/enroll`, carlos.token)).status).toBe(201);
        const text = await call('GET', `/api/courses/${course.id}/lessons/${reading.body.id}`, carlos.token);
        expect(text.body.content).toEqual({ markdown: 'Edited.' });
        const first = await call('PUT', `/api/courses/${course.id}/lessons/${reading.body.id}/progress`, carlos.token, { completed: true });
        expect(first.body).toMatchObject({ completed: true, courseCompleted: false });
        expect((await call('GET', `/api/courses/${course.id}`, carlos.token)).body.myEnrollment.completedLessonIds).toEqual([reading.body.id]);

        expect((await call('GET', `/api/courses/${course.id}/lessons/${video.body.id}`, carlos.token)).body.content.videoUrl).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
        const last = await call('PUT', `/api/courses/${course.id}/lessons/${video.body.id}/progress`, carlos.token, { completed: true });
        expect(last.body).toMatchObject({ courseCompleted: true, justCompleted: true });
        const progress = (await call('GET', `/api/courses/${course.id}/progress`, carlos.token)).body;
        expect(progress.lessons).toHaveLength(2);
        expect(progress.completedAt).toBeTruthy();
    });
});
