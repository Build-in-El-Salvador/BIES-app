/**
 * What older app builds ask about invite-only sign-up, which was retired on
 * 1 Dec 2026 (services/invite.service.ts). Every answer is no-store: an invite code
 * never sits in a cache.
 */

import { Request, Response } from 'express';
import { z } from 'zod';
import { checkInvite, giveBackInviteTry, isInviteOnly, takeInviteTry } from '../services/invite.service';

const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');

export const checkInviteSchema = z.object({ code: z.string().max(64) });

/** GET /invites/status: whether new accounts need a code (the app's first screen). */
export async function inviteStatus(_req: Request, res: Response): Promise<void> {
    try {
        noStore(res);
        res.json({ inviteOnly: await isInviteOnly() });
    } catch (error) {
        console.error('Invite status error:', error);
        res.status(500).json({ error: 'Could not load sign-up settings' });
    }
}

/**
 * POST /invites/check { code }: whether a code would let a new account in.
 * Doesn't use it up. The same answer for every code that doesn't work, and
 * wrong codes count toward the guessing limit.
 */
export async function checkInviteCode(req: Request, res: Response): Promise<void> {
    try {
        noStore(res);
        const wait = takeInviteTry(req.ip);
        if (wait > 0) {
            res.setHeader('Retry-After', String(wait));
            res.status(429).json({ valid: false, error: 'Too many codes tried. Please wait a while before trying again.', reason: 'invite_rate_limited', retryAfterSeconds: wait });
            return;
        }
        const result = await checkInvite((req.body as z.infer<typeof checkInviteSchema>).code);
        if (!result.ok) {
            res.status(400).json({ valid: false, error: "That code didn't work. It may have been used or expired. Ask the person who invited you for a new one.", reason: 'invite_invalid' });
            return;
        }
        giveBackInviteTry(req.ip);
        res.json({ valid: true, expiresAt: result.expiresAt });
    } catch (error) {
        console.error('Invite check error:', error);
        res.status(500).json({ error: 'Could not check the code' });
    }
}
