import { Request, Response } from 'express';
// nostr-tools is ESM-only (@noble/curves has no CJS build);
// use dynamic import() so the compiled CJS output doesn't call require().
import prisma from '../lib/prisma';
import { config } from '../config';
import { welcomeMember } from '../services/buildyWelcome';
import { isAdminPubkey } from '../middleware/auth';
import { hasMembership, liveMemberServer, memberTestServer, verifiedCommunityAccess } from '../services/memberAccess';
import { claimReservedIdentity, newHostedIdentity } from '../services/membershipProspect.service';
import { publishRelayList } from '../services/nostr.service';
import { HEX_PUBKEY_RE, addToRelayWhitelist } from '../services/relayWhitelist.service';
import { recordOnboardingRedemption } from '../services/voucher.service';
import {
    SESSION_END_MESSAGES,
    claimedSessionId,
    clearRefreshCookie,
    clientKind,
    readRefreshCookie,
    deliverSession,
    refreshSession,
    refreshTokenFromRequest,
    revokeOtherSessions,
    revokeSession,
    sessionFromRefreshToken,
    startSession,
    verifyAccessToken,
} from '../services/session.service';
import {
    CODE_TTL_SECONDS,
    RESEND_COOLDOWN_SECONDS,
    issueEmailCode,
    verifyEmailCode,
} from '../services/emailCode.service';
import { z } from 'zod';
import crypto from 'crypto';
import { allowNewAccount } from '../services/signupLimit.service';
import {
    InviteRejected,
    checkInvite,
    createAccount,
    giveBackInviteTry,
    isInviteOnly,
    issueSignupTicket,
    recordInviteFailure,
    signupTicketValid,
    takeInviteTry,
} from '../services/invite.service';
import { isReviewAddress, normalizeEmail } from '../services/emailCode.service';
import { isReviewAccount } from '../services/reviewLogin';
import { appleSignInEnabled, keepRefreshToken, sha256Hex, verifyIdentityToken, type AppleIdentity } from '../services/appleSignIn.service';

/**
 * Strip encrypted wallet credentials (the Coinos JWT) from a
 * profile object before sending it to any client. Connection metadata
 * (coinosUsername) stays visible so the client
 * can detect the connection.
 */
function sanitizeProfile(profile: any): any {
    return profile ? { ...profile, coinosToken: undefined } : null;
}

/**
 * The user as sent to the client after sign-in and from /auth/me.
 * `hostedKey` says whether BIES holds this account's Nostr key. The key
 * itself never leaves the server. `termsAccepted` is false until the member
 * accepts the current terms of use, `termsVersion`, which is what
 * POST /api/account/terms takes. `reviewAccount` marks App Review's demo
 * account, which keeps its key: the app doesn't offer Take your key there.
 */
export function publicUser(user: any) {
    return {
        id: user.id,
        ...(memberTestServer() ? { communityAccess: verifiedCommunityAccess(user) } : {}),
        email: user.email,
        nostrPubkey: user.nostrPubkey,
        role: user.role,
        isAdmin: user.isAdmin,
        hostedKey: !!user.encryptedPrivkey,
        ...(isReviewAccount(user.email) ? { reviewAccount: true } : {}),
        // Whether an Apple ID signs in to this account (never which one): it
        // confirms deletion and the like with Apple instead of an email code.
        appleId: !!user.appleSub,
        ...(user.websiteApplicant ? { websiteApplicant: true } : {}),
        termsAccepted: user.termsVersion === config.termsVersion,
        termsVersion: config.termsVersion,
        profile: sanitizeProfile(user.profile),
    };
}

// ─── Validation Schemas ───

const emailField = z.string().trim().toLowerCase().max(254).email();

export const emailStartSchema = z.object({
    email: emailField,
    lang: z.enum(['en', 'es']).optional(),
});

export const emailVerifySchema = z.object({
    email: emailField,
    // The 6-digit email code, or, coming back with an invite code, the
    // signup ticket the first answer gave (inviteRequired below).
    code: z.string().trim().regex(/^\d{6}$/, 'The code is 6 digits').optional(),
    signupTicket: z.string().max(128).optional(),
    inviteCode: z.string().max(64).optional(),
    voucherCode: z.string().max(64).optional(),
}).refine((b) => !!b.code !== !!b.signupTicket, { message: 'The code is 6 digits', path: ['code'] });

export const appleLoginSchema = z.object({
    identityToken: z.string().min(1).max(8192),
    authorizationCode: z.string().min(1).max(2048),
    // The app's random nonce; Apple got its SHA-256.
    nonce: z.string().min(16).max(256),
    // Apple gives the name only on the first sign-in, and only to the app.
    givenName: z.string().max(100).nullish(),
    familyName: z.string().max(100).nullish(),
    inviteCode: z.string().max(64).optional(),
    voucherCode: z.string().max(64).optional(),
});

export const nostrLoginSchema = z.object({
    pubkey: z.string().min(64).max(64),
    sig: z.string(),
    challenge: z.string(),
});

// Outstanding sign-in challenges, by challenge: several per pubkey, so asking
// for one with someone else's pubkey never replaces theirs. Kept in memory:
// the server is a single process, and after a restart the app asks again.
const challenges = new Map<string, { pubkey: string; expiresAt: number }>();
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGES = 10_000;

/**
 * NIP-98: a sign-in names this endpoint (its `u` tag) and POST. A login event
 * signed for another site, or with no tags, isn't a BIES sign-in.
 */
function isBiesLoginRequest(tags: unknown, liveMemberApp: boolean): boolean {
    if (!Array.isArray(tags)) return false;
    const only = (name: string) => {
        const found = tags.filter((t) => Array.isArray(t) && t[0] === name);
        return found.length === 1 && typeof found[0][1] === 'string' ? (found[0][1] as string) : null;
    };
    if (only('method')?.toUpperCase() !== 'POST') return false;
    let url: URL;
    try { url = new URL(only('u') ?? ''); } catch { return false; }
    const basePath = (process.env.BASE_PATH || '').replace(/\/+$/, '');
    const origins = [config.appPublicUrl, process.env.API_PUBLIC_URL || '', ...config.corsOrigin.split(',')]
        .map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
    return origins.includes(url.origin) && url.pathname === `${basePath}/api/${liveMemberApp ? 'member/' : ''}auth/nostr-login` && !url.search;
}

// A BIES address (NIP-05) is not given at sign-up: a member claims one in
// Settings → Nostr, and that is what makes them verified (services/nip05.ts).

// ─── Invite-only sign-up (services/invite.service.ts) ───

const INVITE_MESSAGES = {
    invite_required: 'BIES is invite-only for now. Enter your invite code to create an account.',
    invite_invalid: "That code didn't work. It may have been used or expired. Ask the person who invited you for a new one.",
    invite_rate_limited: 'Too many codes tried. Please wait a while before trying again.',
} as const;

type InviteRefusal = keyof typeof INVITE_MESSAGES;

/**
 * Whether a new account may be made here and now: null if so, or why not.
 * With the switch off, nothing is needed (a code given is still used, to
 * record who invited whom). With it on, a code that works. Every try counts
 * toward the guessing limit before the code is looked at (a right one is
 * given back); past the limit, the code isn't looked at.
 */
async function inviteRefusal(req: Request, inviteCode: unknown): Promise<{ reason: InviteRefusal; retryAfterSeconds?: number } | null> {
    if (!(await isInviteOnly())) return null;
    if (inviteCode === undefined || inviteCode === null || inviteCode === '') return { reason: 'invite_required' };
    const wait = takeInviteTry(req.ip);
    if (wait > 0) return { reason: 'invite_rate_limited', retryAfterSeconds: wait };
    if (!(await checkInvite(inviteCode)).ok) return { reason: 'invite_invalid' };
    giveBackInviteTry(req.ip);
    return null;
}

function refuseNewAccount(res: Response, refusal: { reason: InviteRefusal; retryAfterSeconds?: number }, extra: Record<string, unknown> = {}): void {
    if (refusal.retryAfterSeconds) res.setHeader('Retry-After', String(refusal.retryAfterSeconds));
    res.status(refusal.reason === 'invite_rate_limited' ? 429 : 403).json({
        error: INVITE_MESSAGES[refusal.reason],
        reason: refusal.reason,
        ...(refusal.retryAfterSeconds ? { retryAfterSeconds: refusal.retryAfterSeconds } : {}),
        ...extra,
    });
}

// ─── Controllers ───

/**
 * Create an account with a key BIES holds, for an address that just proved
 * itself with a code. The key is generated and encrypted here and never sent
 * to the client.
 */
async function createHostedUser(email: string, invite: { code?: unknown; required: boolean }) {
    try {
        const user = await createAccount(async tx => {
            const reserved = await claimReservedIdentity(tx, email);
            if (reserved) return reserved;
            const identity = await newHostedIdentity();
            return tx.user.create({
                data: { email, ...identity, role: 'MEMBER', profile: { create: { name: '', isPublic: hasMembership({ email, nostrPubkey: identity.nostrPubkey }) } } },
                include: { profile: true },
            });
        }, invite);
        return { user, created: true };
    } catch (err) {
        // Two codes for a new address verified at the same moment: the other
        // request created the account first (and used the invite, if any).
        if ((err as { code?: string }).code === 'P2002') {
            const existing = await prisma.user.findUnique({ where: { email }, include: { profile: true } });
            if (existing) return { user: existing, created: false };
        }
        throw err;
    }
}

/**
 * POST /auth/email/start
 * Email a 6-digit sign-in code. The answer is the same whether or not an
 * account exists for the address.
 */
export async function startEmailLogin(req: Request, res: Response): Promise<void> {
    try {
        const { email, lang } = req.body as z.infer<typeof emailStartSchema>;
        const result = await issueEmailCode(email, 'login', { ip: req.ip ?? null, lang });

        if (result.ok) {
            res.json({ ok: true, expiresInSeconds: CODE_TTL_SECONDS, resendAfterSeconds: RESEND_COOLDOWN_SECONDS });
            return;
        }
        if (result.reason === 'send_failed') {
            res.status(503).json({ error: "We couldn't send the email. Please try again in a minute.", reason: 'send_failed' });
            return;
        }
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        res.status(429).json({
            error: result.reason === 'busy'
                ? 'Sign-in by email is busy right now. Please try again later.'
                : 'Too many codes requested. Please wait before asking for another.',
            reason: result.reason,
            retryAfterSeconds: result.retryAfterSeconds,
        });
    } catch (error) {
        console.error('Email sign-in start error:', error);
        res.status(500).json({ error: 'Could not send a sign-in code' });
    }
}

/**
 * POST /auth/email/verify
 * Check the code. Signs in the account with this address, or creates one
 * (with a key BIES holds) the first time.
 *
 * While sign-up is invite-only, a new address also needs `inviteCode`.
 * Without one that works, no account is made: the answer is 403
 * invite_required / invite_invalid with a `signupTicket`, and the app comes
 * back with { email, signupTicket, inviteCode } instead of a second email
 * code. A ticket only ever makes a new account; it never signs in one.
 */
export async function verifyEmailLogin(req: Request, res: Response): Promise<void> {
    try {
        const { email, code, voucherCode, inviteCode, signupTicket } = req.body as z.infer<typeof emailVerifySchema>;

        if (signupTicket) {
            const address = normalizeEmail(email);
            const valid = signupTicketValid(address, signupTicket);
            const taken = valid && await prisma.user.findUnique({ where: { email: address }, select: { id: true } });
            if (!valid || taken) {
                res.status(400).json({ error: 'This step timed out. Please ask for a new email code.', reason: 'ticket_expired' });
                return;
            }
            const refusal = await inviteRefusal(req, inviteCode);
            if (refusal) {
                refuseNewAccount(res, refusal, { signupTicket });
                return;
            }
            await finishEmailSignup(req, res, address, inviteCode, voucherCode, signupTicket);
            return;
        }

        const result = await verifyEmailCode(email, 'login', code ?? '');

        if (!result.ok) {
            if (result.reason === 'invalid') {
                res.status(400).json({
                    error: result.attemptsLeft > 0
                        ? 'That code is not right.'
                        : 'That code is not right, and it has now expired. Request a new one.',
                    reason: 'invalid_code',
                    attemptsLeft: result.attemptsLeft,
                });
            } else {
                res.status(400).json({ error: 'This code has expired. Request a new one.', reason: 'code_expired' });
            }
            return;
        }

        const user = await prisma.user.findUnique({
            where: { email: result.email },
            include: { profile: true },
        });

        if (!user) {
            // Only the verified mailbox can activate this previously reserved key.
            const attendee = await prisma.$transaction(tx => claimReservedIdentity(tx, result.email));
            if (attendee) {
                await completeEmailSignIn(req, res, attendee, true, voucherCode);
                return;
            }
            // App Review's address (REVIEW_LOGIN_EMAIL, server config) never needs a code.
            const refusal = isReviewAddress(result.email) ? null : await inviteRefusal(req, inviteCode);
            if (refusal) {
                // The address is proven: no second email code to come back with.
                refuseNewAccount(res, refusal, { signupTicket: issueSignupTicket(result.email) });
                return;
            }
            await finishEmailSignup(req, res, result.email, inviteCode, voucherCode, null);
            return;
        }

        await completeEmailSignIn(req, res, user, false, voucherCode);
    } catch (error) {
        console.error('Email sign-in verify error:', error);
        res.status(500).json({ error: 'Sign-in failed' });
    }
}

/** A new account for a proven address, using the invite code if there is one. */
async function finishEmailSignup(
    req: Request, res: Response, email: string, inviteCode: unknown, voucherCode: string | undefined, signupTicket: string | null,
): Promise<void> {
    let created;
    try {
        created = await createHostedUser(email, { code: inviteCode, required: !isReviewAddress(email) && await isInviteOnly() });
    } catch (err) {
        if (!(err instanceof InviteRejected)) throw err;
        // Used up or revoked between the check and now.
        recordInviteFailure(req.ip);
        refuseNewAccount(res, { reason: 'invite_invalid' }, { signupTicket: signupTicket ?? issueSignupTicket(email) });
        return;
    }
    // Made by another request at the same moment: a ticket never signs in an
    // account that already existed, only the one it makes.
    if (signupTicket && !created.created) {
        res.status(400).json({ error: 'This step timed out. Please ask for a new email code.', reason: 'ticket_expired' });
        return;
    }
    await completeEmailSignIn(req, res, created.user, created.created, voucherCode);
}

/**
 * Why an account BIES holds the key for can't be signed in to by email code
 * or Sign in with Apple, answered; false if it can.
 */
function refusedHostedSignIn(res: Response, user: any): boolean {
    if (user.deletedAt) {
        res.status(403).json({ error: 'This account has been deleted', reason: 'deleted' });
        return true;
    }
    if (user.isBanned) {
        res.status(403).json({ error: 'Your account has been suspended', reason: 'suspended' });
        return true;
    }
    // The member took their key: BIES can't sign for this account any
    // more, so a session from an email code would be one that can't act.
    if (!user.encryptedPrivkey) {
        res.status(403).json({
            error: 'This account signs in with Nostr now. Use "Sign in with Nostr" with your key.',
            reason: 'nostr_account',
        });
        return true;
    }
    return false;
}

/** Sign in an account found or just made for a proven address (or Apple ID). */
async function completeEmailSignIn(req: Request, res: Response, user: any, isNewUser: boolean, voucherCode: string | undefined): Promise<void> {
    if (refusedHostedSignIn(res, user)) return;

    // Relay access, re-granted on every sign-in as Nostr login does, once
    // the member has accepted the terms of use (acceptTerms grants it then).
    if ((user.role !== 'ATTENDEE' || memberTestServer()) && user.termsAcceptedAt && hasMembership(user)) addToRelayWhitelist(user.nostrPubkey, { proven: true });

    if (isNewUser && user.role !== 'ATTENDEE') {
        // Attribute the signup to an onboarding voucher (fire-and-forget — never blocks signup)
        if (hasMembership(user)) recordOnboardingRedemption(voucherCode, user.id, req.ip || null).catch((err) =>
            console.error('[Voucher] Onboarding attribution failed:', err)
        );

        // Publish NIP-65 relay list for the new custodial user
        if (hasMembership(user)) publishRelayList(user.id).catch((err) =>
            console.error('[Nostr] Relay list publish failed:', err)
        );
    }

    res.locals.auditUserId = user.id;
    const session = await startSession(req, res, user);
    res.status(isNewUser ? 201 : 200).json({ user: publicUser(user), ...session, isNewUser });
}

// ─── Sign in with Apple (services/appleSignIn.service.ts) ───

/**
 * A new account for an Apple ID, with a key BIES holds, as email sign-up
 * makes one. `email` is Apple's verified address (a private relay one when
 * the member hid theirs), or null. A website applicant's reserved identity
 * is claimed by its verified, real address, as an email code claims it.
 */
async function createAppleUser(apple: AppleIdentity, email: string | null, name: string, inviteCode: unknown) {
    try {
        const user = await createAccount(async tx => {
            const reserved = email && !apple.privateRelay ? await claimReservedIdentity(tx, email) : null;
            if (reserved) {
                return tx.user.update({ where: { id: reserved.id }, data: { appleSub: apple.sub }, include: { profile: true } });
            }
            const identity = await newHostedIdentity();
            return tx.user.create({
                data: {
                    email, appleSub: apple.sub, ...identity, role: 'MEMBER',
                    profile: { create: { name, isPublic: hasMembership({ email, nostrPubkey: identity.nostrPubkey }) } },
                },
                include: { profile: true },
            });
        }, { code: inviteCode, required: await isInviteOnly() });
        return { user, created: true };
    } catch (err) {
        // The same Apple ID signing in twice at the same moment: the other
        // request made the account.
        if ((err as { code?: string }).code === 'P2002') {
            const existing = await prisma.user.findUnique({ where: { appleSub: apple.sub }, include: { profile: true } });
            if (existing) return { user: existing, created: false };
        }
        throw err;
    }
}

/**
 * POST /auth/apple
 * Sign in with Apple (the iOS app). The identity token must be valid and
 * fresh, for this app and for the SHA-256 of `nonce`; anything else is a 401
 * that says nothing more. Then, as email sign-in does:
 * - the account this Apple ID signed in to before; or
 * - the first time, the account whose email is Apple's verified, real
 *   address (proving the mailbox is what email sign-in asks too): the Apple
 *   ID is linked to it. Apple's private relay addresses never link; or
 * - a new account with a key BIES holds, its email Apple's verified address
 *   (relay or not), and the name Apple gave, if any.
 * The same refusals apply (deleted, suspended, key taken), and the answer is
 * the email sign-in's: the user, the session, isNewUser.
 */
export async function appleLogin(req: Request, res: Response): Promise<void> {
    try {
        if (!appleSignInEnabled()) {
            res.status(503).json({ error: 'Sign in with Apple is not available right now.', reason: 'apple_unavailable' });
            return;
        }
        const body = req.body as z.infer<typeof appleLoginSchema>;
        const apple = await verifyIdentityToken(body.identityToken, sha256Hex(body.nonce));
        if (!apple) {
            res.status(401).json({ error: "Sign in with Apple didn't work. Please try again.", reason: 'apple_failed' });
            return;
        }
        const name = [body.givenName, body.familyName].map((part) => (part ?? '').trim()).filter(Boolean).join(' ').slice(0, 100);
        // Stored, and matched, only as Apple vouches for it.
        const email = apple.email && apple.emailVerified ? normalizeEmail(apple.email) : null;

        let user: any = await prisma.user.findUnique({ where: { appleSub: apple.sub }, include: { profile: true } });
        let isNewUser = false;
        if (!user && email && !apple.privateRelay) {
            const existing = await prisma.user.findUnique({ where: { email }, include: { profile: true } });
            if (existing) {
                if (refusedHostedSignIn(res, existing)) return;
                if (existing.appleSub) {
                    res.status(409).json({
                        error: 'The BIES account with this email is linked to another Apple ID. Sign in with that Apple ID, or with your email.',
                        reason: 'apple_other_id',
                    });
                    return;
                }
                const { count } = await prisma.user.updateMany({ where: { id: existing.id, appleSub: null }, data: { appleSub: apple.sub } });
                user = count === 1
                    ? await prisma.user.findUnique({ where: { id: existing.id }, include: { profile: true } })
                    // Linked to this Apple ID by a request at the same moment.
                    : await prisma.user.findUnique({ where: { appleSub: apple.sub }, include: { profile: true } });
                if (!user) throw new Error('Apple ID link lost');
                if (count === 1) {
                    if (name && !user.profile?.name?.trim()) {
                        await prisma.profile.update({ where: { userId: user.id }, data: { name } });
                        user = await prisma.user.findUnique({ where: { id: user.id }, include: { profile: true } });
                    }
                    await prisma.auditLog.create({
                        data: {
                            userId: user.id, action: 'AUTH_APPLE_LINKED', resource: `user:${user.id}`,
                            ipAddress: req.ip || null, userAgent: req.get('user-agent') || null, metadata: '{}',
                        },
                    }).catch((err) => console.error('[Audit] Failed to write audit log:', err.message));
                }
            }
        }
        if (!user) {
            const refusal = await inviteRefusal(req, body.inviteCode);
            if (refusal) {
                refuseNewAccount(res, refusal);
                return;
            }
            // An address another account already has (a relay address used
            // for email sign-in) stays with that account.
            const taken = email && await prisma.user.findUnique({ where: { email }, select: { id: true } });
            let created;
            try {
                created = await createAppleUser(apple, taken ? null : email, name, body.inviteCode);
            } catch (err) {
                if (!(err instanceof InviteRejected)) throw err;
                recordInviteFailure(req.ip);
                refuseNewAccount(res, { reason: 'invite_invalid' });
                return;
            }
            user = created.user;
            isNewUser = created.created;
        }
        if (refusedHostedSignIn(res, user)) return;

        // A refresh token, so deleting the account can revoke it with Apple.
        // Only when none is kept yet (the code works once); never blocks sign-in.
        if (!user.appleRefreshToken) {
            const sealed = await keepRefreshToken(apple.clientId, body.authorizationCode);
            if (sealed) {
                await prisma.user.update({ where: { id: user.id }, data: { appleRefreshToken: sealed } })
                    .catch((err) => console.error('[Apple] Could not keep the refresh token:', err.message));
            }
        }

        await completeEmailSignIn(req, res, user, isNewUser, body.voucherCode);
    } catch (error) {
        console.error('Sign in with Apple error:', error instanceof Error ? error.message : error);
        res.status(500).json({ error: 'Sign-in failed' });
    }
}

/**
 * GET /auth/nostr-challenge
 * Get a challenge for Nostr login (step 1 of challenge-response).
 */
export async function getNostrChallenge(req: Request, res: Response): Promise<void> {
    const challenge = crypto.randomBytes(32).toString('hex');
    const pubkey = req.query.pubkey as string;

    if (!pubkey || !HEX_PUBKEY_RE.test(pubkey)) {
        res.status(400).json({ error: 'Valid hex pubkey required' });
        return;
    }

    // Every challenge lives as long, so the map's order is expiry order: drop
    // the expired ones from the front, and when it's full, the oldest (a
    // flood then only costs sign-ins that took longer than it to finish).
    const now = Date.now();
    for (const [key, entry] of challenges) {
        if (entry.expiresAt > now) break;
        challenges.delete(key);
    }
    while (challenges.size >= MAX_CHALLENGES) {
        challenges.delete(challenges.keys().next().value as string);
    }
    challenges.set(challenge, { pubkey, expiresAt: now + CHALLENGE_TTL_MS });

    res.json({ challenge });
}

/**
 * POST /auth/nostr-login
 * Verify a signed challenge from a Nostr extension (step 2).
 * Client sends pubkey + signedEvent (kind:27235 with challenge as content).
 */
export async function nostrLogin(req: Request, res: Response): Promise<void> {
    try {
        const { pubkey, signedEvent, voucherCode, inviteCode } = req.body;

        if (!pubkey || !HEX_PUBKEY_RE.test(pubkey)) {
            res.status(400).json({ error: 'Valid hex pubkey required' });
            return;
        }

        if (!signedEvent || !signedEvent.sig || !signedEvent.id) {
            res.status(400).json({ error: 'Signed event required' });
            return;
        }

        // Verify challenge-response: the challenge is the event's content.
        const challenge = typeof signedEvent.content === 'string' ? signedEvent.content : '';
        const stored = challenges.get(challenge);
        if (!stored || stored.pubkey !== pubkey) {
            res.status(400).json({ error: 'No challenge found. Request a new one.' });
            return;
        }

        if (Date.now() > stored.expiresAt) {
            challenges.delete(challenge);
            res.status(400).json({ error: 'Challenge expired. Request a new one.' });
            return;
        }

        if (signedEvent.pubkey !== pubkey) {
            res.status(400).json({ error: 'Pubkey mismatch in signed event' });
            return;
        }

        // Verify event kind (NIP-98 HTTP auth)
        if (signedEvent.kind !== 27235) {
            res.status(400).json({ error: 'Signed event must be kind 27235' });
            return;
        }

        // ...for this endpoint, so a signature another site asked for fails.
        // No tags at all: a BIES app from before this check (a tab left open
        // across an update, or an old build), which only a reload fixes.
        if (!isBiesLoginRequest(signedEvent.tags, res.locals.liveMemberApp === true)) {
            const untagged = Array.isArray(signedEvent.tags)
                && !signedEvent.tags.some((t: unknown) => Array.isArray(t) && (t[0] === 'u' || t[0] === 'method'));
            res.status(400).json(untagged
                ? { error: 'BIES was updated. Reload the page (or update the app), then sign in again.', reason: 'update_required' }
                : { error: "This sign-in wasn't made for BIES. Please try again.", reason: 'wrong_target' });
            return;
        }

        // Verify event timestamp is recent (within 5 minutes)
        const now = Math.floor(Date.now() / 1000);
        if (Math.abs(now - signedEvent.created_at) > 300) {
            res.status(400).json({ error: 'Signed event timestamp is too old or too far in the future' });
            return;
        }

        // Verify signature using nostr-tools (dynamic import — ESM-only package)
        const { verifyEvent } = await import('nostr-tools/pure');
        if (!verifyEvent(signedEvent)) {
            res.status(401).json({ error: 'Invalid signature' });
            return;
        }

        // Challenge verified — clean up
        challenges.delete(challenge);

        // Find or create the user
        let user = await prisma.user.findUnique({
            where: { nostrPubkey: pubkey },
            include: { profile: true },
        });

        const isEnvAdmin = isAdminPubkey(pubkey);
        const applying = req.body.membershipApplicant === true && !isEnvAdmin;

        if (!user) {
            // Invite-only sign-up: a new key needs an invite code that works.
            // Nothing is made without one, and the key isn't let onto the
            // relay. The admins in ADMIN_PUBKEYS never need one.
            const refusal = isEnvAdmin || applying ? null : await inviteRefusal(req, inviteCode);
            if (refusal) {
                refuseNewAccount(res, refusal);
                return;
            }
            // A new account: a few a day from one address (signupLimit.service.ts).
            if (!allowNewAccount(req.ip)) {
                res.status(429).json({ error: 'Too many new accounts from this network today. Try again tomorrow, or sign up with your email.', reason: 'too_many_new_accounts' });
                return;
            }
            // Auto-create user for Nostr login (no custodial key needed — they
            // manage their own), with the invite code in the same transaction.
            try {
                user = await createAccount((tx) => tx.user.create({
                    data: {
                        nostrPubkey: pubkey,
                        websiteApplicant: applying,
                        role: applying ? 'ATTENDEE' : 'MEMBER',
                        isAdmin: isEnvAdmin,
                        profile: {
                            create: {
                                name: `nostr:${pubkey.substring(0, 8)}`,
                                isPublic: !applying && hasMembership({ nostrPubkey: pubkey }),
                            },
                        },
                    },
                    include: { profile: true },
                }), { code: inviteCode, required: !isEnvAdmin && !applying && await isInviteOnly() });
            } catch (err) {
                if (!(err instanceof InviteRejected)) throw err;
                recordInviteFailure(req.ip);
                refuseNewAccount(res, { reason: 'invite_invalid' });
                return;
            }

            // Attribute the signup to an onboarding voucher (fire-and-forget — never blocks login)
            if (!applying && hasMembership(user)) recordOnboardingRedemption(voucherCode, user.id, req.ip || null).catch((err) =>
                console.error('[Voucher] Onboarding attribution failed:', err)
            );

            // Publish NIP-65 relay list for the new user
            if (!applying && hasMembership(user)) publishRelayList(user.id).catch((err) =>
                console.error('[Nostr] Relay list publish failed:', err)
            );

        } else if (isEnvAdmin && !user.isAdmin) {
            // Grant admin flag without changing their existing role
            user = await prisma.user.update({
                where: { id: user.id },
                data: { isAdmin: true },
                include: { profile: true },
            });
        } else if (!isEnvAdmin && user.isAdmin) {
            // Revoke admin flag if pubkey was removed from ADMIN_PUBKEYS
            user = await prisma.user.update({
                where: { id: user.id },
                data: { isAdmin: false },
                include: { profile: true },
            });
        }
        // Block deleted and banned accounts from signing in and re-whitelisting
        if (user.deletedAt) {
            res.status(403).json({ error: 'This account has been deleted', reason: 'deleted' });
            return;
        }
        if (user.isBanned) {
            res.status(403).json({ error: 'Your account has been suspended', reason: 'suspended' });
            return;
        }

        const session = await startSession(req, res, user);

        // Add pubkey to relay whitelist so user can publish to the BIES relay.
        // Signing in proves the key, so a member rejoining after deleting
        // their account gets access back. Not before they've accepted the
        // terms of use: acceptTerms grants it then.
        if ((user.role !== 'ATTENDEE' || memberTestServer()) && user.termsAcceptedAt && hasMembership(user)) addToRelayWhitelist(pubkey, { proven: true });

        res.locals.auditUserId = user.id;
        res.json({ user: publicUser(user), ...session });
    } catch (error) {
        console.error('Nostr login error:', error);
        res.status(500).json({ error: 'Nostr login failed' });
    }
}

/**
 * GET /auth/me
 * Get current user from JWT.
 */
export async function getMe(req: Request, res: Response): Promise<void> {
    try {
        const user = await prisma.user.findUnique({
            where: { id: req.user!.id },
            include: { profile: true },
        });

        if (!user) {
            res.status(404).json({ error: 'User not found' });
            return;
        }

        // Never includes the private key, even for accounts whose key BIES
        // holds: those sign through the server.
        // First eligible app visit, including when a signed-in guest gains membership.
        // Only the member app's visits count: an older app or the website opening
        // isn't joining the community chat.
        if (res.locals.liveMemberApp === true || !liveMemberServer())
            void welcomeMember(user).catch(() => console.warn('[Community] Buildy welcome will retry on the next visit'));
        const account = publicUser(user);
        // Only the member app waits for a membership answer. Older apps, the
        // website and nginx's translation check (/_translate_signed_in) just
        // need the account.
        if (account.communityAccess === null && (res.locals.liveMemberApp === true || !liveMemberServer())) {
            res.set('Retry-After', '10').status(503).json({ reason: 'membership_unavailable', error: 'Membership verification is temporarily unavailable' });
            return;
        }
        res.json(account);
    } catch (error) {
        console.error('Get me error:', error);
        res.status(500).json({ error: 'Failed to get user info' });
    }
}

/**
 * POST /auth/refresh
 * Swap a refresh token for a new access token and the next refresh token.
 * The web app's refresh token is its cookie; other clients send
 * `{ refreshToken }`. No access token needed: it has usually just expired.
 */
export async function refresh(req: Request, res: Response): Promise<void> {
    try {
        const result = await refreshSession(refreshTokenFromRequest(req));
        if (!result.ok) {
            if (clientKind(req) === 'web') clearRefreshCookie(res);
            res.status(401).json({ error: SESSION_END_MESSAGES[result.reason], reason: result.reason });
            return;
        }
        res.json(deliverSession(req, res, result.user, result.session));
    } catch (error) {
        console.error('Session refresh error:', error);
        res.status(503).json({ error: 'Please try again in a moment' });
    }
}

/**
 * POST /auth/logout
 * End this device's session, so neither its access token nor its refresh
 * token works again, even before they expire. Works with an expired access
 * token, or with the refresh token alone. `pushToken`, if sent, is this
 * phone's push registration, removed so it stops getting the account's
 * notifications.
 */
/**
 * POST /auth/end-other-sessions
 * End every other session of this member, at once: their next request or
 * refresh fails and their sockets close. This device stays signed in.
 */
export async function logoutOthers(req: Request, res: Response): Promise<void> {
    try {
        const ended = await revokeOtherSessions(req.user!.id, req.sessionId!, 'logout_others');
        res.json({ ended });
    } catch (error) {
        console.error('Logout others error:', error);
        res.status(500).json({ error: 'Failed to sign out your other devices' });
    }
}

export async function logout(req: Request, res: Response): Promise<void> {
    let ended: { sessionId: string; userId: string } | null = null;
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
        const token = verifyAccessToken(authHeader.slice(7), { ignoreExpiration: true });
        if (token.ok) ended = { sessionId: token.claims.sid, userId: token.claims.userId };
    }

    // Clear the web cookie first, so the browser drops it even if the rest
    // fails (the app then retries with its access token). Not when it belongs
    // to another session: a retried logout of an older session must not sign
    // out the one this browser holds now.
    if (clientKind(req) === 'web') {
        const cookieSession = claimedSessionId(readRefreshCookie(req));
        if (!ended || !cookieSession || cookieSession === ended.sessionId) clearRefreshCookie(res);
    }

    try {
        if (!ended) ended = await sessionFromRefreshToken(refreshTokenFromRequest(req));

        if (ended) {
            res.locals.auditUserId = ended.userId;
            await revokeSession(ended.sessionId, 'logout');
            const pushToken = req.body?.pushToken;
            if (typeof pushToken === 'string' && pushToken.length <= 512) {
                await prisma.deviceToken.deleteMany({ where: { userId: ended.userId, token: pushToken } });
            }
        }
        res.json({ message: 'Logged out successfully' });
    } catch (error) {
        console.error('Logout error:', error);
        res.status(500).json({ error: 'Logout failed' });
    }
}
