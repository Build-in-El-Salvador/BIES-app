// The digest bot (the Buildy in the Builders in El Salvador WhatsApp group,
// BIES CORE/BUILDY) asks here for the introductions it posts. WhatsApp's API
// can't post in that group, so the bot does: when someone joins it sends their
// number, and every minute or so it asks for the ones the team said to post now.
//
// Server-to-server only: the bot sends BUILDY_BOT_KEY (shared through both
// servers' env files) as X-Buildy-Key. Without the key set, it's all off.

import { Router, type Request } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { route } from './chatValidation';
import { introductionFor, requestedIntroductions, markIntroduced } from '../services/explorer.service';

const router = Router();

const digest = (value: string) => createHash('sha256').update(value).digest();
/** The bot's key, compared in constant time. */
export function botKeyOk(req: Pick<Request, 'get'>): boolean {
    const key = process.env.BUILDY_BOT_KEY || '';
    const sent = req.get('x-buildy-key') || '';
    return key.length >= 32 && sent.length > 0 && timingSafeEqual(digest(key), digest(sent));
}

router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!process.env.BUILDY_BOT_KEY) { res.sendStatus(503); return; }
    if (!botKeyOk(req)) { res.sendStatus(401); return; }
    next();
});

// Someone joined the group: their introduction, if they're an Explorer the team invited who hasn't been introduced.
const joinedInput = z.object({ number: z.string().trim().regex(/^\+?\d{8,15}$/) }).strict();
router.post('/joined', route(async (req, res) => {
    const parsed = joinedInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Send the number that joined' }); return; }
    const intro = await introductionFor(parsed.data.number);
    if (!intro) { res.sendStatus(204); return; }
    res.json(intro);
}));

// The ones the team asked to post now (they joined from another number).
router.get('/introductions', route(async (_req, res) => {
    res.json({ introductions: await requestedIntroductions() });
}));

// Posted: it isn't offered again, and the application page says so.
router.post('/introductions/:id/posted', route(async (req, res) => {
    const status = await markIntroduced(String(req.params.id));
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ introduced: true });
}));

export default router;
