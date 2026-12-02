import prisma from '../lib/prisma';
import { Prisma } from '@prisma/client';
import { Router, type Request, type Response, type NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { verifyEvent, type Event } from 'nostr-tools/pure';
import { z } from 'zod';
import { authenticate } from '../middleware/auth';
import { requireTerms } from '../middleware/contentRules';
import { featureGate } from '../middleware/featureGate';
import { signAsHostedUser } from '../services/hostedSigner.service';
import { decodeBolt11 } from '../services/lnurl.service';
import { hasMembership, mutualFriend } from '../services/memberAccess';
import { memberContactProfile } from '../services/memberPreviewProfile';
import { profileForViewer } from '../services/profilePrivacy';

const router = Router();
// The private build uses the same development origin as Satlantis's published SDK tests.
const origin = 'https://api-dev.satlantis.io';
type Session = { token: string; accountId: number; owner: string; until: number };
const sessions = new Map<string, Session>();
const interval = setInterval(() => {
    for (const [key, value] of sessions) if (value.until <= Date.now()) sessions.delete(key);
}, 60_000);
interval.unref();

class WalletError extends Error {
    constructor(readonly status: number, message: string) { super(message); }
}
function route(action: (req: Request, res: Response) => Promise<void>) {
    return (req: Request, res: Response, next: NextFunction) => {
        action(req, res).catch(err => {
            if (err instanceof WalletError) res.status(err.status).json({ error: err.message });
            else if (err instanceof z.ZodError) res.status(400).json({ error: 'Invalid wallet request' });
            else next(err);
        });
    };
}
router.use(authenticate, requireTerms, featureGate('wallet'), rateLimit({ windowMs: 60_000, max: 90, keyGenerator: req => req.user!.id }));
router.use('/:owner', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (req.params.owner !== req.user!.nostrPubkey) { res.sendStatus(403); return; }
    next();
});

async function provider(path: string, session?: Session, body?: unknown) {
    let response: globalThis.Response;
    try {
        response = await fetch(origin + path, {
            method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(14_000),
            headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: 'Bearer ' + session.token } : {}) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    } catch { throw new WalletError(503, 'Could not reach the Satlantis development wallet.'); }
    if (response.status === 401 && session) {
        session.until = 0;
        throw new WalletError(428, 'Reopen your Satlantis wallet to renew the connection.');
    }
    if (!response.ok) throw new WalletError(response.status >= 500 ? 502 : 422, 'Satlantis could not complete the wallet request.');
    try { return await response.json(); } catch { throw new WalletError(502, 'Unexpected Satlantis response.'); }
}

function current(req: Request) {
    const session = sessions.get(req.sessionId!);
    return session && session.owner === req.user!.nostrPubkey && session.until > Date.now() ? session : null;
}
function required(req: Request) {
    const session = current(req);
    if (!session) throw new WalletError(428, 'Wallet sign-in required.');
    return session;
}
async function readWallet(session: Session) {
    const w = await provider('/secure/wallet', session);
    if (w.accountId !== session.accountId || !Number.isSafeInteger(w.balance) || w.balance < 0)
        throw new WalletError(502, 'Could not verify the Satlantis wallet.');
    return {
        balance: w.balance,
        balanceUsd: Number.isFinite(w.balanceUsd) && w.balanceUsd >= 0 ? w.balanceUsd : null,
        lightningAddress: typeof w.lightningAddress === 'string' ? w.lightningAddress : null,
    };
}
router.post('/:owner/session', route(async (req, res) => {
    let session = current(req);
    if (!session) {
        const now = Math.floor(Date.now() / 1000);
        const template = { kind: 27236, tags: [['auth', 'satlantis']], content: '{}', created_at: now };
        const proof: Event | null = req.body?.proof ?? await signAsHostedUser(req.user!.id, template, 'server');
        if (!proof) throw new WalletError(428, 'Wallet sign-in required.');
        if (proof.pubkey !== req.user!.nostrPubkey || proof.kind !== template.kind || proof.content !== template.content ||
            !Number.isInteger(proof.created_at) || Math.abs(now - proof.created_at) > 90 ||
            JSON.stringify(proof.tags) !== JSON.stringify(template.tags) || !verifyEvent(proof)) {
            throw new WalletError(403, 'Wallet sign-in did not match this account.');
        }
        const auth = await provider('/login/nostr', undefined, proof);
        if (auth.account?.pubKey !== proof.pubkey || !Number.isSafeInteger(auth.account?.id) || typeof auth.token !== 'string' || !auth.token)
            throw new WalletError(502, 'Could not verify the Satlantis account.');
        session = { token: auth.token, owner: proof.pubkey, accountId: auth.account.id, until: Date.now() + 60 * 60_000 };
        const wallet = await readWallet(session);
        sessions.set(req.sessionId!, session);
        res.json(wallet);
        return;
    }
    res.json(await readWallet(session));
}));
function paymentAddress(value?: string | null) {
    const address = value?.trim();
    if (!address || address.length > 320) return null;
    return /^[a-z0-9._+-]+@(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(address) ? address : null;
}

router.use('/:owner/contacts', (req, res, next) => {
    if (!hasMembership(req.user!)) { res.sendStatus(403); return; }
    next();
});

router.get('/:owner/contacts', route(async (req, res) => {
    const id = z.string().min(1).max(80).optional().parse(req.query.id);
    const friends = await prisma.user.findMany({
        where: { isBanned: false, deletedAt: null, id, ...mutualFriend(req.user!.id) },
        select: { id: true, nostrPubkey: true, email: true, walletContact: { select: { address: true } },
            profile: { select: { name: true, avatar: true, lightningAddress: true, hiddenSections: true, privacy: true } },
        },
    });
    const payable = friends.flatMap(friend => {
        if (!hasMembership(friend)) return [];
        const shown = friend.profile ? profileForViewer(friend.profile, 'member') : null;
        const address = paymentAddress(friend.walletContact?.address) || paymentAddress(shown?.lightningAddress);
        return address ? [{ friend, address }] : [];
    });
    const contacts = await Promise.all(payable.map(async ({ friend, address }) => ({
        id: friend.id, address, ...await memberContactProfile(friend, !id),
    })));
    res.json({ contacts });
}));

router.get('/:owner/contacts/sharing', route(async (req, res) => {
    const sharing = await prisma.walletContact.findUnique({ where: { userId: req.user!.id } });
    res.json({ enabled: Boolean(sharing) });
}));

router.post('/:owner/contacts/sharing', route(async (req, res) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const userId = req.user!.id;
    if (enabled) {
        const address = paymentAddress((await readWallet(required(req))).lightningAddress);
        if (!address) throw new WalletError(422, 'This wallet does not have a receiving address.');
        await prisma.walletContact.upsert({ where: { userId }, create: { userId, address }, update: { address } });
    } else {
        await prisma.walletContact.deleteMany({ where: { userId } });
    }
    res.json({ enabled });
}));

router.get('/:owner/history', route(async (req, res) => {
    const data = await provider('/secure/wallet/transactions?page=1&limit=20&filter=all', required(req));
    if (!Array.isArray(data.transactions)) throw new WalletError(502, 'Could not load wallet history.');
    res.json({ transactions: data.transactions.map((tx: { id:number;type:string;status:string;fromAmount:number;toAmount:number;memo:string;timestamp:string }) => ({
            hash: String(tx.id), type: tx.type === 'receive' ? 'incoming' : 'outgoing',
            amountSats: tx.type === 'receive' ? tx.toAmount : tx.fromAmount, memo: tx.memo, createdAt: tx.timestamp, status: tx.status,
        })), supported: true });
}));
router.post('/:owner/receive', route(async (req, res) => {
    const args = z.object({ amount: z.number().int().positive().safe(), memo: z.string().max(512).optional() }).parse(req.body);
    const data = await provider('/secure/wallet/receive', required(req), args);
    if (typeof data.invoice !== 'string' || !Number.isSafeInteger(data.transactionId) ||
        decodeBolt11(data.invoice).amountMsats !== BigInt(args.amount) * 1000n) throw new WalletError(502, 'Could not verify this invoice.');
    res.json({ invoice: data.invoice, hash: String(data.transactionId) });
}));

router.post('/:owner/pay', route(async (req, res) => {
    const session = required(req);
    const { invoice } = z.object({ invoice: z.string().max(8000) }).parse(req.body);
    let decoded;
    try { decoded = decodeBolt11(invoice); } catch { throw new WalletError(400, 'Invalid Lightning invoice.'); }
    const msats = decoded.amountMsats;
    if (!msats || msats % 1000n || !Number.isSafeInteger(Number(msats / 1000n))) throw new WalletError(400, 'A whole-sat invoice is required.');
    // A send is never replayed. A pending or uncertain outcome stays unknown to the client.
    const attempt = { userId: req.user!.id, paymentHash: decoded.paymentHash };
    const where = { userId_paymentHash: attempt };
    try { await prisma.satlantisPaymentAttempt.create({ data: attempt }); }
    catch (err) {
        if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') throw err;
        const existing = await prisma.satlantisPaymentAttempt.findUnique({ where });
        if (existing?.completed) { res.json({ paid: true }); return; }
        throw new WalletError(503, 'This invoice was already submitted. Check wallet activity.');
    }
    let data;
    try {
        data = await provider('/secure/wallet/send', session, { destination: invoice, amount: Number(msats / 1000n) });
    } catch (err) {
        if (err instanceof WalletError && err.status === 428) {
            await prisma.satlantisPaymentAttempt.delete({ where });
            throw err;
        }
        throw new WalletError(503, 'Check wallet activity for the payment result.');
    }
    const sameInvoice = typeof data?.paymentHash === 'string' && data.paymentHash.toLowerCase() === decoded.paymentHash.toLowerCase();
    if (sameInvoice && (data.status === 'failed' || data.status === 'cancelled')) {
        await prisma.satlantisPaymentAttempt.delete({ where });
        throw new WalletError(422, 'Payment was declined.');
    }
    if (!sameInvoice || data.status !== 'completed')
        throw new WalletError(503, 'Check wallet activity for the payment result.');
    await prisma.satlantisPaymentAttempt.update({ where, data: { completed: true } });
    res.json({ paid: true });
}));
export default router;
