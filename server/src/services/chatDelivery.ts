import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';

const day = 86_400_000;
export const pickupWindow = 30 * day;
const directory = () => path.resolve(process.env.BIES_CHAT_DELIVERY_DIR || './chat-delivery');
const validKey = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function filename(key: string) {
    if (!validKey.test(key)) throw Error('Invalid delivery file');
    return path.join(directory(), key);
}
export async function stageCiphertext(bytes: Buffer) {
    const key = randomUUID();
    await mkdir(directory(), { recursive: true, mode: 0o700 });
    await writeFile(filename(key), bytes, { flag: 'wx', mode: 0o600, flush: true });
    return key;
}
export function openCiphertext(key: string) { return open(filename(key), 'r'); }
export async function removeCiphertext(key: string) {
    try { await unlink(filename(key)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

// A zero-size row retains the signed message's attachment ID for local playback.
// The path remains until unlink succeeds so a crash between the two can be retried.
const retired = { size: 0, bytes: Buffer.alloc(0) };
export async function retireDelivered(tx: Prisma.TransactionClient, id: string) {
    // Group envelopes include a sender copy. Only recipients need to confirm it.
    const pending = await tx.$queryRaw<Array<{ present: number }>>`
        SELECT 1 AS present FROM community_messages
        WHERE attachmentId = ${id} AND removedAt IS NULL
          AND (recipient IS NULL OR (attachmentSavedAt IS NULL AND (channel = 'direct' OR recipient != author)))
        LIMIT 1`;
    if (!pending.length) await tx.chatAttachment.updateMany({ where: { id, size: { gt: 0 } }, data: retired });
}
export async function releaseRetired(id: string) {
    const file = await prisma.chatAttachment.findFirst({ where: { id, size: 0 }, select: { spoolKey: true } });
    if (!file?.spoolKey) return;
    await removeCiphertext(file.spoolKey);
    await prisma.chatAttachment.updateMany({ where: { id, size: 0, spoolKey: file.spoolKey }, data: { spoolKey: null } });
}

export async function sweepChatDelivery(now = new Date()) {
    await prisma.chatAttachment.updateMany({ where: { size: { gt: 0 }, OR: [
        { expiresAt: { lte: now } }, { messages: { none: {} }, createdAt: { lt: new Date(+now - day) } },
    ] }, data: retired });
    const files = await prisma.chatAttachment.findMany({ where: { size: 0, spoolKey: { not: null } }, select: { id: true } });
    for (const file of files) await releaseRetired(file.id);
    await prisma.chatAttachment.deleteMany({ where: { size: 0, spoolKey: null, messages: { none: {} } } });

    // Move pre-upgrade blobs out of the database without holding all of them in memory.
    for (;;) {
        const old = await prisma.chatAttachment.findFirst({ where: { size: { gt: 0 }, spoolKey: null }, select: { id: true, bytes: true } });
        if (!old) break;
        const key = await stageCiphertext(Buffer.from(old.bytes));
        const moved = await prisma.chatAttachment.updateMany({ where: { id: old.id, size: { gt: 0 }, spoolKey: null },
            data: { spoolKey: key, bytes: Buffer.alloc(0) } });
        if (!moved.count) await removeCiphertext(key);
    }

    // Account deletion, or a crash before a DB commit, can orphan a spool file.
    let names: string[];
    try { names = await readdir(directory()); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const tracked = await prisma.chatAttachment.findMany({where:{spoolKey:{not:null}},select:{spoolKey:true}});
    const referenced = new Set(tracked.map(row=>row.spoolKey));
    for (const key of names.filter(name => validKey.test(name) && !referenced.has(name))) {
        const info = await stat(filename(key)).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
        });
        if (info && info.mtimeMs < +now - day) await removeCiphertext(key);
    }
}

export function startChatDeliverySweep() {
    let running = false;
    const run = async () => {
        if (running) return;
        running = true;
        try { await sweepChatDelivery(); }
        catch { console.error('[Chat] Could not finish temporary file cleanup'); }
        finally { running = false; }
    };
    void run();
    setInterval(run, 15 * 60_000).unref();
}
