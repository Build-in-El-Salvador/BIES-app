/**
 * Points and the dates events carry: one scored live counts only when it's
 * recent, and what's logged is never dated later than now, as the scorer
 * resumes from the newest row. Real service against a real SQLite database.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-points-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    return { dir };
});

import { execSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { processEvent } from '../services/points.service';

beforeAll(() => {
    fs.mkdirSync(env.dir, { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
}, 120_000);
afterAll(async () => {
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const hex = () => crypto.randomBytes(32).toString('hex');
const MINUTE = 60, DAY = 24 * 60 * MINUTE;

/** A new member's note, dated so many seconds from now; what was logged for it. */
async function note(offset: number, opts: { silent?: boolean } = {}) {
    const user = await prisma.user.create({ data: { nostrPubkey: hex(), profile: { create: { name: 'Ana' } } } });
    const event = { id: hex(), pubkey: user.nostrPubkey, kind: 1, tags: [], content: 'See you all at the meetup on Thursday!', created_at: Math.floor(Date.now() / 1000) + offset };
    await processEvent(event as Parameters<typeof processEvent>[0], opts);
    return prisma.pointEvent.findFirstOrThrow({ where: { userId: user.id, nostrEventId: event.id } });
}

describe('a note scored live', () => {
    it.each([['just now', 0], ['from a few days the scorer was down', -3 * DAY]])('counts: %s', async (_, offset) => {
        expect((await note(offset)).points).toBeGreaterThan(0);
    });

    it.each([['over a week old', -8 * DAY], ['from the future', 10 * MINUTE], ['from years ahead', 5000 * DAY]])('scores nothing: %s', async (_, offset) => {
        const logged = await note(offset);
        expect(logged.points).toBe(0);
        expect(JSON.parse(logged.meta!)).toMatchObject({ staleEvent: true });
        expect(logged.createdAt.getTime()).toBeLessThanOrEqual(Date.now());
    });
});

it('the first count of the relay’s whole history takes old notes', async () => {
    expect((await note(-90 * DAY, { silent: true })).points).toBeGreaterThan(0);
});
