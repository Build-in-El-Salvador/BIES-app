/**
 * Paying for a voucher: a payment that lands late still counts, an invoice
 * that can still be paid is shown again, nothing is given up on while Coinos
 * can't be asked, and polls at the same moment complete it once. Real service
 * against a real SQLite database; Coinos is a stand-in.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-voucher-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.RELAY_WHITELIST_PATH = `${dir}/relay/whitelist.txt`;
    return { dir };
});
const coinos = vi.hoisted(() => ({ getInvoice: vi.fn(), createInvoice: vi.fn() }));
vi.mock('../services/coinos.service', () => coinos);

import { execSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { bech32 } from '@scure/base';
import prisma from '../lib/prisma';
import { cache } from '../services/redis.service';
import { checkPaidRedemption, startPaidRedemption } from '../services/voucher.service';

const HOUR = 60 * 60 * 1000;
const hex = () => crypto.randomBytes(32).toString('hex');

/** A BOLT 11 invoice issued then, payable for so many seconds. Only its dates are real. */
function invoice(issuedAt: number, seconds?: number): string {
    const words = (value: number, length: number) => Array.from({ length }, (_, i) => Math.floor(value / 32 ** (length - 1 - i)) % 32);
    const expiry = seconds === undefined ? [] : [6, ...words(4, 2), ...words(seconds, 4)];
    return bech32.encode('lnbc20u', [...words(Math.floor(issuedAt / 1000), 7), ...expiry, ...Array(104).fill(0)], false);
}

beforeAll(() => {
    fs.mkdirSync(path.join(env.dir, 'relay'), { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
}, 120_000);
afterAll(async () => {
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
beforeEach(() => { vi.clearAllMocks(); });

async function voucher(data: Record<string, unknown> = {}) {
    const creator = await prisma.user.create({ data: { nostrPubkey: hex(), profile: { create: { name: 'Creator' } } } });
    return prisma.voucher.create({ data: { code: hex().slice(0, 12), priceSats: 2000, maxUses: 5, createdById: creator.id, ...data } });
}
async function redemption(voucherId: string, data: Record<string, unknown>) {
    return prisma.voucherRedemption.create({
        data: { voucherId, pubkey: hex(), amountSats: 2000, invoiceHash: hex(), bolt11: invoice(Date.now(), 24 * 3600), status: 'PENDING_PAYMENT', ...data },
    });
}
const coinosSays = (paid: boolean) => coinos.getInvoice.mockResolvedValue({ amount: 2000, received: paid ? 2000 : 0, paid });
const askAgain = (hash: string | null) => cache.del(`voucher:inv:${hash}`); // past the few seconds an answer is kept
const relayAllows = (pubkey: string) => fs.existsSync(process.env.RELAY_WHITELIST_PATH!)
    && fs.readFileSync(process.env.RELAY_WHITELIST_PATH!, 'utf8').includes(pubkey);
const uses = async (id: string) => (await prisma.voucher.findUniqueOrThrow({ where: { id } })).useCount;

describe('a payment that lands late', () => {
    it('still completes the redemption after it expired', async () => {
        const v = await voucher();
        const r = await redemption(v.id, { createdAt: new Date(Date.now() - 2 * HOUR) });
        coinosSays(false);
        expect((await checkPaidRedemption(r.id))!.status).toBe('EXPIRED');

        coinosSays(true);
        await askAgain(r.invoiceHash);
        expect((await checkPaidRedemption(r.id))!.status).toBe('COMPLETED');
        expect(await uses(v.id)).toBe(1);
        expect(relayAllows(r.pubkey!)).toBe(true);
    });

    it('is found when they start again, without another invoice', async () => {
        const v = await voucher();
        const r = await redemption(v.id, { status: 'EXPIRED' });
        coinosSays(true);
        expect((await startPaidRedemption(v, r.pubkey!)).status).toBe('COMPLETED');
        expect(coinos.createInvoice).not.toHaveBeenCalled();
    });

    it('counts once when many polls see it at the same moment', async () => {
        const v = await voucher();
        const r = await redemption(v.id, {});
        coinosSays(true);
        const seen = await Promise.all(Array.from({ length: 5 }, () => checkPaidRedemption(r.id)));
        expect(seen.map((row) => row!.status)).toEqual(Array(5).fill('COMPLETED'));
        expect(await uses(v.id)).toBe(1);
    });
});

describe('starting again after the redemption expired', () => {
    it('shows the same invoice while it can still be paid', async () => {
        const v = await voucher();
        const r = await redemption(v.id, { status: 'EXPIRED' });
        coinosSays(false);
        const again = await startPaidRedemption(v, r.pubkey!);
        expect(again).toMatchObject({ id: r.id, status: 'PENDING_PAYMENT', bolt11: r.bolt11, invoiceHash: r.invoiceHash });
        expect(coinos.createInvoice).not.toHaveBeenCalled();
    });

    it.each([['its time is up', 600], ['an hour has passed and it names no time', undefined]])('makes a new one once %s', async (_, seconds) => {
        const v = await voucher();
        const r = await redemption(v.id, { status: 'EXPIRED', bolt11: invoice(Date.now() - 2 * HOUR, seconds) });
        coinosSays(false);
        const fresh = { hash: hex(), pr: invoice(Date.now(), 3600) };
        coinos.createInvoice.mockResolvedValue(fresh);
        expect(await startPaidRedemption(v, r.pubkey!)).toMatchObject({ id: r.id, status: 'PENDING_PAYMENT', invoiceHash: fresh.hash });
    });

    it('offers nothing to pay on a voucher that was taken back', async () => {
        const v = await voucher({ status: 'REVOKED' });
        const r = await redemption(v.id, { status: 'EXPIRED' });
        coinosSays(false);
        await expect(startPaidRedemption(v, r.pubkey!)).rejects.toMatchObject({ reason: 'revoked' });
        expect((await prisma.voucherRedemption.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('EXPIRED');
    });
});

describe('while Coinos can’t be asked', () => {
    it('nothing expires and no invoice is replaced', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        coinos.getInvoice.mockRejectedValue(new Error('unreachable'));
        const v = await voucher();
        const old = { createdAt: new Date(Date.now() - 2 * HOUR), bolt11: invoice(Date.now() - 2 * HOUR, 600) };

        const pending = await redemption(v.id, old);
        expect((await checkPaidRedemption(pending.id))!.status).toBe('PENDING_PAYMENT');

        const expired = await redemption(v.id, { ...old, status: 'EXPIRED' });
        await expect(startPaidRedemption(v, expired.pubkey!)).rejects.toThrow();
        expect(await prisma.voucherRedemption.findUniqueOrThrow({ where: { id: expired.id } })).toMatchObject({ status: 'EXPIRED', invoiceHash: expired.invoiceHash });
        expect(coinos.createInvoice).not.toHaveBeenCalled();
    });
});
