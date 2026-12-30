/**
 * Direct messages for accounts whose key BIES holds: wrapAsHostedUser and
 * openAsHostedUser with real encryption and signatures against a mocked
 * Prisma client, and the rule that keeps the key inside the signer.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('../lib/prisma', () => ({
    default: { user: { findUnique: vi.fn() }, hostedSignature: { create: vi.fn() } },
}));

import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import prisma from '../lib/prisma';
import { readDM } from '../services/communityChat';
import { encryptPrivateKey } from '../services/crypto.service';
import { openAsHostedUser, signAsHostedUser, wrapAsHostedUser } from '../services/hostedSigner.service';
import type { Rumor } from '../utils/giftWrap';

const findUser = prisma.user.findUnique as ReturnType<typeof vi.fn>;
const logSignature = prisma.hostedSignature.create as ReturnType<typeof vi.fn>;

const aliceKey = generateSecretKey(), alice = getPublicKey(aliceKey);
const bobKey = generateSecretKey(), bob = getPublicKey(bobKey);
const stored = encryptPrivateKey(Buffer.from(aliceKey).toString('hex'));
const USERS: Record<string, unknown> = {
    alice: { nostrPubkey: alice, encryptedPrivkey: stored, isBanned: false, deletedAt: null },
    ownKey: { nostrPubkey: alice, encryptedPrivkey: null, isBanned: false, deletedAt: null },
    banned: { nostrPubkey: alice, encryptedPrivkey: stored, isBanned: true, deletedAt: null },
    deleted: { nostrPubkey: alice, encryptedPrivkey: stored, isBanned: false, deletedAt: new Date() },
    wrongKey: { nostrPubkey: bob, encryptedPrivkey: stored, isBanned: false, deletedAt: null },
};
const CANNOT_MESSAGE = ['ownKey', 'banned', 'deleted', 'nobody'];

beforeEach(() => {
    vi.clearAllMocks();
    findUser.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(USERS[where.id] ?? null));
    logSignature.mockResolvedValue({});
});

function rumorFrom(pubkey: string, to: string, content = 'hola'): Rumor {
    const data = { kind: 14, pubkey, created_at: Math.floor(Date.now() / 1000), tags: [['p', to]], content };
    return { ...data, id: getEventHash(data) };
}
const encrypt = (value: unknown, key: Uint8Array, to: string) =>
    nip44.encrypt(JSON.stringify(value), nip44.utils.getConversationKey(key, to));
const decrypt = (text: string, key: Uint8Array, from: string) =>
    JSON.parse(nip44.decrypt(text, nip44.utils.getConversationKey(key, from)));
const sealBy = (key: Uint8Array, rumor: Rumor, to: string, kind = 13) =>
    finalizeEvent({ kind, tags: [], created_at: rumor.created_at, content: encrypt(rumor, key, to) }, key);
function wrapOf(seal: Event, to: string): Event {
    const once = generateSecretKey();
    return finalizeEvent({ kind: 1059, tags: [['p', to]], created_at: seal.created_at, content: encrypt(seal, once, to) }, once);
}

describe('wrapAsHostedUser', () => {
    it('wraps one message for each recipient, in order, and logs every seal', async () => {
        const rumor = rumorFrom(alice, bob);
        const wraps = await wrapAsHostedUser('alice', rumor, [bob, alice]);

        expect(wraps).toHaveLength(2);
        for (const [i, [key, pubkey]] of ([[bobKey, bob], [aliceKey, alice]] as const).entries()) {
            const wrap = wraps![i];
            expect(verifyEvent(wrap)).toBe(true);
            expect(wrap).toMatchObject({ kind: 1059, tags: [['p', pubkey]] });
            expect(wrap.pubkey).not.toBe(alice); // the envelope doesn't say who sent it
            const seal = decrypt(wrap.content, key, wrap.pubkey);
            expect(seal).toMatchObject({ kind: 13, pubkey: alice, tags: [] });
            expect(verifyEvent(seal)).toBe(true);
            expect(decrypt(seal.content, key, alice)).toEqual(rumor);
        }
        expect(logSignature).toHaveBeenCalledTimes(2);
        expect(logSignature).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'alice', kind: 13, source: 'server' }) });
    });

    it('releases no message whose seal could not be logged', async () => {
        logSignature.mockRejectedValue(new Error('database is locked'));
        await expect(wrapAsHostedUser('alice', rumorFrom(alice, bob), [bob])).rejects.toThrow('database is locked');
    });

    it.each(CANNOT_MESSAGE)('sends nothing for an account BIES cannot message for: %s', async (id) => {
        expect(await wrapAsHostedUser(id, rumorFrom(alice, bob), [bob])).toBeNull();
        expect(logSignature).not.toHaveBeenCalled();
    });
});

describe('openAsHostedUser', () => {
    it('opens what was sent, one result per envelope and in order', async () => {
        const first = rumorFrom(bob, alice, 'one'), second = rumorFrom(bob, alice, 'two');
        const good = wrapOf(sealBy(bobKey, first, alice), alice);
        const forged = { ...sealBy(bobKey, first, alice), pubkey: bob, content: encrypt(second, bobKey, alice) };

        const opened = await openAsHostedUser('alice', [
            good,
            wrapOf(sealBy(aliceKey, first, bob), bob), // someone else's
            { ...good, content: good.content.slice(0, -4) + 'AAAA' }, // damaged
            wrapOf(forged as Event, alice), // the seal's signature is for other content
            wrapOf(sealBy(bobKey, first, alice, 1), alice), // not a seal
            undefined,
            null,
            wrapOf(sealBy(bobKey, second, alice), alice),
        ]);

        expect(opened).toEqual([{ sender: bob, rumor: first }, null, null, null, null, null, null, { sender: bob, rumor: second }]);
    });

    it.each(CANNOT_MESSAGE)('opens nothing for an account BIES cannot read for: %s', async (id) => {
        expect(await openAsHostedUser(id, [wrapOf(sealBy(bobKey, rumorFrom(bob, alice), alice), alice)])).toBeNull();
    });
});

describe('readDM', () => {
    it('shows a message only as the person who sealed it', () => {
        const rumor = rumorFrom(bob, alice);
        expect(readDM({ sender: bob, rumor }, bob, alice)).toEqual({ content: 'hola' });
        expect(() => readDM({ sender: alice, rumor }, bob, alice)).toThrow('Invalid sender');
        expect(() => readDM({ sender: alice, rumor }, alice, alice)).toThrow('Invalid message');
        expect(() => readDM({ sender: bob, rumor: { ...rumor, content: 'changed' } }, bob, alice)).toThrow('Invalid message');
        expect(() => readDM({ sender: bob, rumor }, bob, alice, 'a-group')).toThrow('Invalid message');
        expect(() => readDM(null, bob, alice)).toThrow('Invalid envelope');
    });
});

describe('a stored key that is not the member’s', () => {
    it('is never used', async () => {
        const event = { kind: 1, created_at: 1, tags: [], content: '' };
        await expect(signAsHostedUser('wrongKey', event, 'server')).rejects.toThrow('does not match');
        await expect(wrapAsHostedUser('wrongKey', rumorFrom(bob, alice), [alice])).rejects.toThrow('does not match');
        await expect(openAsHostedUser('wrongKey', [])).rejects.toThrow('does not match');
        expect(logSignature).not.toHaveBeenCalled();
    });
});

describe('where hosted keys are handled', () => {
    const src = path.join(__dirname, '..');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.ts') && !file.includes('__tests__'))
        .map((file) => file.split(path.sep).join('/'));
    const using = (pattern: RegExp) => files.filter((file) => pattern.test(readFileSync(path.join(src, file), 'utf8'))).sort();

    it('only the signer decrypts one', () => {
        expect(using(/\bdecryptPrivateKey(Async)?\b/)).toEqual(['services/crypto.service.ts', 'services/hostedSigner.service.ts']);
    });

    it('nothing else looks at the key column: ask isHosted()', () => {
        expect(using(/\bencryptedPrivkey\b/)).toEqual([
            'middleware/sanitize.ts', // leaves the field alone in request bodies
            'services/hostedSigner.service.ts',
            'services/membershipProspect.service.ts', // makes new keys
            'utils/hostedAccount.ts',
        ]);
    });
});
