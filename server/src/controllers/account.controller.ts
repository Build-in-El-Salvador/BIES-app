import { Request, Response } from 'express';
import { z } from 'zod';
import { getEventHash } from 'nostr-tools/pure';
import prisma from '../lib/prisma';
import {
    CODE_TTL_SECONDS,
    RESEND_COOLDOWN_SECONDS,
    isReviewAddress,
    issueEmailCode,
    normalizeEmail,
    verifyEmailCode,
    type EmailCodePurpose,
} from '../services/emailCode.service';
import {
    checkSignedChallenge,
    deleteAccount,
    exportKey,
    issueChallenge,
    releaseKey,
    type ChallengeCheck,
} from '../services/account.service';
import { clearRefreshCookie, clientKind } from '../services/session.service';
import { remoteLoginTarget } from '../shared/remoteLogin';
import { config } from '../config';
import { createNotification } from '../services/notification.service';
import { signAsHostedUser } from '../services/hostedSigner.service';
import { publicUser } from './auth.controller';
import { HOSTED_FIELDS, isHosted } from '../utils/hostedAccount';

// ─── Request bodies ───────────────────────────────────────────────────────────

export const remoteLoginSchema = z.object({
    code: z.string().trim().regex(/^\d{6}$/),
    event: z.object({
        kind: z.number().int(), created_at: z.number().int(), pubkey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
        tags: z.array(z.array(z.string().max(2048)).length(2)).max(3), content: z.string().max(4096),
    }),
});

const HEX64 = /^[0-9a-f]{64}$/;

const lang = z.enum(['en', 'es']).optional();
const code = z.string().trim().regex(/^\d{6}$/, 'The code is 6 digits');

/** A signed Nostr event, as the app sends it. The signature is checked later. */
const signedEvent = z.object({
    id: z.string().regex(HEX64),
    pubkey: z.string().regex(HEX64),
    created_at: z.number().int().nonnegative(),
    kind: z.number().int().nonnegative(),
    tags: z.array(z.array(z.string().max(256)).max(4)).max(8),
    content: z.string().max(1024),
    sig: z.string().regex(/^[0-9a-f]{128}$/),
});

export const langSchema = z.object({ lang });
export const remoteLoginStartSchema = z.object({ lang, eventId:z.string().regex(HEX64) });

export const deleteConfirmSchema = z.object({
    code: code.optional(),
    signedEvent: signedEvent.optional(),
    lang,
});

export const keyExportSchema = z.object({ code });

export const keyReleaseSchema = z.object({ signedEvent, lang });

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function account(userId: string) {
    return prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, nostrPubkey: true, ...HOSTED_FIELDS },
    });
}

const NOT_HOSTED = {
    error: 'BIES holds no key for this account: it signs in with Nostr.',
    reason: 'not_hosted',
};

// Taking the key ends email sign-in for the account, and App Review signs in
// by email with the code from the review notes: the demo account keeps its key.
const REVIEW_ACCOUNT = {
    error: "Taking the key isn't available on the App Review demo account: it would end email sign-in for it.",
    reason: 'review_account',
};
const isReviewAccount = (email: string | null) => !!email && isReviewAddress(normalizeEmail(email));

/** Email a confirmation code, answering the way email sign-in does. */
async function sendCode(req: Request, res: Response, email: string, purpose: EmailCodePurpose, binding?: string): Promise<boolean> {
    const result = await issueEmailCode(email, purpose, { ip: req.ip ?? null, lang: req.body.lang, binding });
    if (result.ok) return true;
    if (result.reason === 'send_failed') {
        res.status(503).json({ error: "We couldn't send the email. Please try again in a minute.", reason: 'send_failed' });
        return false;
    }
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
    res.status(429).json({
        error: result.reason === 'busy'
            ? 'Email is busy right now. Please try again later.'
            : 'Too many codes requested. Please wait before asking for another.',
        reason: result.reason,
        retryAfterSeconds: result.retryAfterSeconds,
    });
    return false;
}

/** Check a code; on failure, answer as email sign-in does and return false. */
async function checkCode(res: Response, email: string, purpose: EmailCodePurpose, value: string, binding?: string): Promise<boolean> {
    const result = await verifyEmailCode(email, purpose, value, binding);
    if (result.ok) return true;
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
    return false;
}

const SIGNATURE_ERRORS: Record<Exclude<ChallengeCheck, 'ok'>, string> = {
    challenge_expired: 'This confirmation has expired. Please start again.',
    bad_signature: 'That signature does not confirm this request.',
};

// ─── Delete account ───────────────────────────────────────────────────────────

/**
 * POST /account/delete/start
 * Begin deleting the account: email accounts get a code by email, Nostr
 * accounts a challenge to sign with their key.
 */
export async function startDeletion(req: Request, res: Response): Promise<void> {
    try {
        const user = await account(req.user!.id);
        if (!user) { res.status(404).json({ error: 'Account not found' }); return; }
        // The shared App Review account must survive: its code is distributed
        // to reviewers, so it must not be able to delete itself.
        if (isReviewAccount(user.email)) { res.status(409).json(REVIEW_ACCOUNT); return; }

        if (isHosted(user)) {
            if (!user.email) {
                res.status(409).json({ error: 'This account has no email address to confirm with.', reason: 'no_email' });
                return;
            }
            if (!(await sendCode(req, res, user.email, 'delete_account'))) return;
            res.json({
                method: 'email',
                email: user.email,
                expiresInSeconds: CODE_TTL_SECONDS,
                resendAfterSeconds: RESEND_COOLDOWN_SECONDS,
            });
            return;
        }
        res.json({ method: 'nostr', challenge: issueChallenge(user.id, 'delete_account') });
    } catch (error) {
        console.error('Start account deletion error:', error);
        res.status(500).json({ error: 'Could not start the deletion' });
    }
}

/**
 * POST /account/delete
 * Delete the account for good, with the emailed code (email accounts) or a
 * signature over the challenge (Nostr accounts).
 */
export async function confirmDeletion(req: Request, res: Response): Promise<void> {
    try {
        const body = req.body as z.infer<typeof deleteConfirmSchema>;
        const user = await account(req.user!.id);
        if (!user) { res.status(404).json({ error: 'Account not found' }); return; }
        if (isReviewAccount(user.email)) { res.status(409).json(REVIEW_ACCOUNT); return; }

        if (isHosted(user)) {
            if (!body.code || !user.email) {
                res.status(400).json({ error: 'Enter the code we emailed you.', reason: 'code_required' });
                return;
            }
            if (!(await checkCode(res, user.email, 'delete_account', body.code))) return;
        } else {
            if (!body.signedEvent) {
                res.status(400).json({ error: 'Confirm with your Nostr key.', reason: 'signature_required' });
                return;
            }
            const check = await checkSignedChallenge(user.id, user.nostrPubkey, 'delete_account', body.signedEvent);
            if (check !== 'ok') {
                res.status(400).json({ error: SIGNATURE_ERRORS[check], reason: check });
                return;
            }
        }

        const result = await deleteAccount(user.id, { lang: body.lang });
        if (clientKind(req) === 'web') clearRefreshCookie(res);
        res.json({ deleted: true, emailed: result.emailed });
    } catch (error) {
        console.error('Account deletion error:', error);
        res.status(500).json({ error: 'Could not delete the account. Please try again.' });
    }
}

// ─── Take your key ────────────────────────────────────────────────────────────

/**
 * POST /account/key/start
 * Email a code that unlocks the key. Email accounts only.
 */
export async function startKeyExport(req: Request, res: Response): Promise<void> {
    try {
        const user = await account(req.user!.id);
        if (!user || !isHosted(user)) { res.status(409).json(NOT_HOSTED); return; }
        if (isReviewAccount(user.email)) { res.status(409).json(REVIEW_ACCOUNT); return; }
        if (!user.email) {
            res.status(409).json({ error: 'This account has no email address to confirm with.', reason: 'no_email' });
            return;
        }
        if (!(await sendCode(req, res, user.email, 'export_key'))) return;
        res.json({ email: user.email, expiresInSeconds: CODE_TTL_SECONDS, resendAfterSeconds: RESEND_COOLDOWN_SECONDS });
    } catch (error) {
        console.error('Start key export error:', error);
        res.status(500).json({ error: 'Could not send the code' });
    }
}

/**
 * POST /account/key/export
 * The key, once the code checks out, and the challenge to sign with it once
 * it is saved. Never cached anywhere on the way.
 */
export async function exportKeyHandler(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const { code: value } = req.body as z.infer<typeof keyExportSchema>;
        const user = await account(req.user!.id);
        if (!user || !isHosted(user)) { res.status(409).json(NOT_HOSTED); return; }
        if (isReviewAccount(user.email)) { res.status(409).json(REVIEW_ACCOUNT); return; }
        if (!user.email) {
            res.status(409).json({ error: 'This account has no email address to confirm with.', reason: 'no_email' });
            return;
        }
        if (!(await checkCode(res, user.email, 'export_key', value))) return;

        const exported = await exportKey(user.id);
        if (!exported) { res.status(409).json(NOT_HOSTED); return; }
        res.json(exported);
    } catch (error) {
        console.error('Key export error:', error);
        res.status(500).json({ error: 'Could not get your key' });
    }
}

/**
 * POST /account/key/release
 * The member signed the challenge with the key they saved: BIES deletes its
 * copy. This device stays signed in; the others must sign in with Nostr.
 */
export async function releaseKeyHandler(req: Request, res: Response): Promise<void> {
    try {
        const body = req.body as z.infer<typeof keyReleaseSchema>;
        const user = await account(req.user!.id);
        if (!user || !isHosted(user)) { res.status(409).json(NOT_HOSTED); return; }
        if (isReviewAccount(user.email)) { res.status(409).json(REVIEW_ACCOUNT); return; }

        const check = await checkSignedChallenge(user.id, user.nostrPubkey, 'take_key', body.signedEvent);
        if (check !== 'ok') {
            res.status(400).json({ error: SIGNATURE_ERRORS[check], reason: check });
            return;
        }

        if (!(await releaseKey(user.id, req.sessionId!, body.lang))) {
            res.status(409).json(NOT_HOSTED);
            return;
        }
        const updated = await prisma.user.findUnique({ where: { id: user.id }, include: { profile: true } });
        res.json({ user: publicUser(updated) });
    } catch (error) {
        console.error('Key release error:', error);
        res.status(500).json({ error: 'Could not finish. Please try again.' });
    }
}

/** BIES's own hosts, which a remote sign-in never goes to: the app, its origins and the API's own address. */
function ownHosts(): string[] {
    const hosts = new Set<string>();
    for (const origin of [config.appPublicUrl, process.env.API_PUBLIC_URL || '', ...String(config.corsOrigin).split(',')]) {
        try { hosts.add(new URL(origin.trim()).hostname.toLowerCase()); } catch { /* not a URL */ }
    }
    return [...hosts];
}

// Remote logins use their own one-use email proof. An ordinary app session
// retains the existing restrictions on /signer/sign.
export async function remoteLogin(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const user = await account(req.user!.id);
        if (!user || !isHosted(user) || !user.email || isReviewAccount(user.email)) {
            res.status(409).json({ error: 'This account cannot approve a sign-in by email.' });
            return;
        }
        if (!req.body.event) {
            if (await sendCode(req,res,user.email,'remote_login',req.sessionId+':'+req.body.eventId)) res.json({ email: user.email });
            return;
        }
        const { code: value, event } = req.body as z.infer<typeof remoteLoginSchema>;
        const target = remoteLoginTarget(event,user.nostrPubkey,undefined,ownHosts());
        if (!target) {
            res.status(400).json({ error: 'The sign-in request is invalid or expired.' });
            return;
        }
        if (!(await checkCode(res,user.email,'remote_login',value,req.sessionId+':'+getEventHash({...event,pubkey:user.nostrPubkey})))) return;
        const signed = await signAsHostedUser(user.id,event,'app');
        if (!signed) { res.status(403).json({ error: 'Signing is unavailable for this account.' }); return; }
        // A record for staff, and a notice for the member: if they didn't
        // mean to approve this, they can see it and act.
        const site = target.destination === 'Satlantis' ? 'Satlantis' : new URL(target.destination).host;
        await prisma.auditLog.create({ data: { userId: user.id, action: 'REMOTE_LOGIN_APPROVED', resource: `user:${user.id}`,
            metadata: JSON.stringify({ site }) } }).catch(() => {});
        await createNotification({ userId: user.id, type: 'SYSTEM', title: 'Sign-in approved',
            body: `Your BIES account approved a sign-in to ${site}. If this wasn't you, sign out of other devices in Settings and tell BIES.` });
        res.json({event:signed});
    } catch {
        res.status(500).json({ error: 'Could not approve the remote sign-in.' });
    }
}
