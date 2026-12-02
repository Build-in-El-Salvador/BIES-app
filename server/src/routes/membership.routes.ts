import { Router, type Request, type Response, type NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { verifyEvent } from 'nostr-tools/pure';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { requireKnownOrigin } from '../services/session.service';
import { hasMembershipException, startAccessExceptionRefresh } from '../services/memberAccess';
import { grantMemberPrivileges, startMemberPrivilegeSync } from '../services/memberPrivileges';
import { checkRenewals, loadRenewalTerms } from '../services/satlantisRenewals';
import { adminMembership, communityId, connectOrganizer, disconnectOrganizer, rosterStatus, membershipRequest, ProviderError, rememberMembershipLink, setMembershipLinks, startMembershipChecks, verifyPersonalMembership } from '../services/satlantisMemberships';

export const membershipRoutes = Router();
const authResult = z.object({
    account: z.object({ id: z.number().int().positive(), pubKey: z.string().regex(/^[a-f0-9]{64}$/i), email: z.string().optional() }),
    token: z.string().min(1), success: z.boolean().optional(),
});
const challenges = new Map<string, { id: string; token: string; email: string; organizer: boolean; expires: number; tries: number }>();
setInterval(() => {
    for (const [key, challenge] of challenges) if (challenge.expires <= Date.now()) challenges.delete(key);
}, 60_000).unref();

export function startMembershipVerification() {
    // Only verified links are persisted. Short-lived personal API sessions remain in memory.
    const load = async () => {
        const rows = await prisma.$queryRaw<{pubkey: string; accountId: number}[]>
            `SELECT u.nostr_pubkey as pubkey, l.account_id as accountId FROM satlantis_membership_links l JOIN users u ON u.id = l.user_id WHERE u.deleted_at IS NULL`;
        setMembershipLinks(rows.map(row => ({pubkey: row.pubkey, accountId: Number(row.accountId)})));
    };
    // A failed read is retried every minute: until the links load, linked
    // members aren't recognised (and relay access is never revoked meanwhile).
    const loadLinks = (): Promise<void> => load().catch(() => {
        console.error('[Membership] Could not load membership links; retrying in a minute');
        setTimeout(() => { void loadLinks(); }, 60_000).unref();
    });
    startAccessExceptionRefresh();
    void Promise.all([loadLinks(), loadRenewalTerms()]).catch(() => console.error('[Membership] Could not load prior terms'))
        .finally(() => { startMembershipChecks(checkRenewals); startMemberPrivilegeSync(); });
}

membershipRoutes.use(requireKnownOrigin, authenticate, rateLimit({windowMs: 600_000, max: 25, keyGenerator: req => req.user!.id}));
membershipRoutes.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
membershipRoutes.get('/me', (req,res) => {
    res.json({...adminMembership(req.user!.nostrPubkey), exception:hasMembershipException(req.user!)});
});
// Satlantis's published creator for the Build In El Salvador community.
const ownerId = 3439822;
const ownerKey = '17fb34867c73b6319d9eb4e2bc9492d42754a7373fe110e23b7478fc4d3f91ec';
membershipRoutes.use('/organizer', (req, res, next) => {
    if (req.user?.nostrPubkey !== ownerKey && req.user?.email?.toLowerCase() !== 'admin@buildinelsalvador.com') {
        res.sendStatus(403); return;
    }
    next();
});
membershipRoutes.get('/organizer/status', (_req, res) => { res.json(rosterStatus()); });
membershipRoutes.post('/organizer/disconnect', (_req, res) => { disconnectOrganizer(); res.json(rosterStatus()); });
function route(fn: (req: Request, res: Response) => Promise<void>) {
    return (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(error => {
        if (error instanceof ProviderError || error instanceof z.ZodError || error instanceof TypeError || error?.name === 'TimeoutError') {
            res.status(503).json({reason:'provider_unavailable'}); return;
        }
        next(error);
    });
}
async function link(req: Request, res: Response, auth: z.infer<typeof authResult>) {
    const user = req.user!;
    const id = auth.account.id;
    if (req.path.startsWith('/organizer/')) {
        if (id !== ownerId || auth.account.pubKey.toLowerCase() !== ownerKey) {
            res.status(403).json({reason:'wrong_organizer'}); return;
        }
        const community = z.object({id:z.literal(communityId), accountId:z.number()}).parse(await membershipRequest('/communities/' + communityId));
        if (community.accountId !== id) { res.status(403).json({reason:'wrong_organizer'}); return; }
        res.json(await connectOrganizer(auth.token));
        return;
    }
    // A second BIES identity cannot claim an account already linked elsewhere.
    await prisma.$executeRaw`INSERT INTO satlantis_membership_links (user_id, account_id) VALUES (${user.id}, ${id}) ON CONFLICT DO NOTHING`;
    const [row] = await prisma.$queryRaw<{account_id: number}[]>`SELECT account_id FROM satlantis_membership_links WHERE user_id = ${user.id}`;
    if (!row || Number(row.account_id) !== id) { res.status(409).json({reason:'already_linked'}); return; }
    rememberMembershipLink(user.nostrPubkey, id);
    const paid = await verifyPersonalMembership(user.nostrPubkey, id, auth.token);
    // Relay access and a visible profile now, not at the next sign-in.
    if (paid) await grantMemberPrivileges(user.id).catch(() => console.warn('[Membership] Member privileges will follow on the next sync'));
    res.json({paid});
}
membershipRoutes.post(['/email', '/organizer/email'], rateLimit({windowMs: 3600_000, max: 4, keyGenerator: req => req.user!.id}), route(async (req, res) => {
    // Only the address already verified by BIES can receive a provider challenge.
    const email = req.user!.email?.trim().toLowerCase();
    if (!email) { res.sendStatus(400); return; }
    const result = z.object({success: z.literal(true), token: z.string().min(1)}).parse(await membershipRequest('/auth/otp', undefined, {email}));
    const id = randomUUID();
    challenges.set(req.sessionId!, {id, token:result.token, email, organizer:req.path.startsWith('/organizer/'), expires:Date.now() + 600_000, tries:0});
    res.json({challenge:id});
}));
membershipRoutes.post(['/email/verify', '/organizer/email/verify'], route(async (req, res) => {
    const key = req.sessionId!;
    const c = challenges.get(key);
    const code = req.body?.code;
    if (!c || c.organizer !== req.path.startsWith('/organizer/') || c.id !== req.body?.challenge || c.expires <= Date.now() || c.tries >= 5 || typeof code !== 'string' || !/^\d{4,8}$/.test(code)) {
        res.status(422).json({reason:'invalid_code'}); return;
    }
    c.tries++;
    let raw: unknown;
    try { raw = await membershipRequest('/auth/otp/verify', undefined, {token:c.token, otp:code}); }
    catch (e) {
        if (e instanceof ProviderError && [400, 401, 403, 422].includes(e.status)) { res.status(422).json({reason:'invalid_code'}); return; }
        throw e;
    }
    const parsed = authResult.safeParse(raw);
    if (!parsed.success || parsed.data.success !== true || parsed.data.account.email?.trim().toLowerCase() !== c.email ||
        challenges.get(key) !== c || c.expires <= Date.now()) { res.status(422).json({reason:'invalid_code'}); return; }
    challenges.delete(key);
    await link(req, res, parsed.data);
}));
membershipRoutes.post(['/nostr', '/organizer/nostr'], route(async (req, res) => {
    const proof = req.body?.proof;
    if (!proof || proof.pubkey !== req.user!.nostrPubkey || proof.kind !== 27236 || proof.content !== '{}' ||
        JSON.stringify(proof.tags) !== '[["auth","satlantis"]]' || !Number.isSafeInteger(proof.created_at) ||
        Math.abs(Date.now() / 1000 - proof.created_at) > 90 || !verifyEvent(proof)) { res.sendStatus(400); return; }
    const result = authResult.parse(await membershipRequest('/login/nostr', undefined, proof));
    if (result.success === false || result.account.pubKey.toLowerCase() !== proof.pubkey) { res.sendStatus(403); return; }
    await link(req, res, result);
}));
