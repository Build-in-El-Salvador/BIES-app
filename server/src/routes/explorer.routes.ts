// Explorer membership public endpoints.
//
// /api/explorer/whatsapp      Meta's webhook for the BIES WhatsApp number.
// /api/explorer/applications  Called by the website's Worker, signed with
//                             BIES_MEMBERSHIP_BRIDGE_KEY, never by browsers.
// /api/explorer/media-leads   The same, for the Media Engine page's form.
// All are signed over the exact bytes sent, so this router is mounted before
// the JSON parser and the input sanitizer (see index.ts).

import express, { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { validSignature, signatureHeader } from '../services/whatsappCloud';
import { createApplication, handleWebhook } from '../services/explorer.service';
import { createLead } from '../services/mediaLeads.service';

const router = Router();

// Meta sends a few requests per message (message, then sent/delivered/read).
const webhookLimiter = rateLimit({ windowMs: 60_000, max: 600, standardHeaders: true, legacyHeaders: false });

router.get('/whatsapp', webhookLimiter, (req: Request, res: Response) => {
    const token = Buffer.from(process.env.WHATSAPP_VERIFY_TOKEN || '');
    const given = Buffer.from(String(req.query['hub.verify_token'] || ''));
    const ok = req.query['hub.mode'] === 'subscribe' && token.length > 0 && given.length === token.length && timingSafeEqual(given, token);
    if (!ok) { res.sendStatus(403); return; }
    res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
});

router.post('/whatsapp', webhookLimiter, express.raw({ type: '*/*', limit: '3mb' }), (req: Request, res: Response) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!validSignature(raw, req.get(signatureHeader()))) { res.sendStatus(401); return; }
    let payload: unknown;
    try { payload = JSON.parse(raw.toString('utf8')); } catch { res.sendStatus(400); return; }
    // Answer at once: Meta retries anything slow, which would duplicate work.
    res.sendStatus(200);
    handleWebhook(payload).catch(err => console.error('[explorer] webhook failed', (err as Error)?.message));
});

// Every application comes through the website's Worker, which limits each
// visitor (12 a minute). This only caps the total, so it's set well above
// what a busy day needs: one person can't use it up for everyone.
const applicationLimiter = rateLimit({ windowMs: 15 * 60_000, max: 300, standardHeaders: true, legacyHeaders: false });

const application = z.object({
    purpose: z.literal('bies-explorer-v1'),
    name: z.string().trim().min(1).max(100),
    email: z.string().trim().toLowerCase().email().max(254),
    phone: z.string().trim().regex(/^\+[0-9 ()-]{7,26}$/).refine(v => { const n = v.replace(/\D/g, '').length; return n >= 7 && n <= 15; }),
    publicBio: z.string().max(1200).default(''),
    eventEmails: z.boolean().default(false),
    consent: z.literal(true),
    issued: z.number().int(),
}).strict();

/** The Worker's signed request as `schema` reads it; answers the request and returns null when it isn't right. */
function signedInput<T extends { issued: number }>(req: Request, res: Response, schema: z.ZodType<T>): T | null {
    res.set('Cache-Control', 'no-store');
    const key = process.env.BIES_MEMBERSHIP_BRIDGE_KEY;
    if (!key || key.length < 32) { res.sendStatus(503); return null; }
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const signature = req.get('X-BIES-Provision-Signature') || '';
    if (!/^[a-f0-9]{64}$/.test(signature) ||
        !timingSafeEqual(createHmac('sha256', key).update(raw).digest(), Buffer.from(signature, 'hex'))) { res.sendStatus(401); return null; }
    let body: unknown;
    try { body = JSON.parse(raw.toString('utf8')); } catch { res.sendStatus(400); return null; }
    const parsed = schema.safeParse(body);
    if (!parsed.success) { res.sendStatus(400); return null; }
    if (Math.abs(Date.now() / 1000 - parsed.data.issued) > 180) { res.sendStatus(401); return null; }
    return parsed.data;
}

router.post('/applications', applicationLimiter, express.raw({ type: '*/*', limit: '16kb' }), async (req: Request, res: Response) => {
    const input = signedInput(req, res, application);
    if (!input) return;
    try {
        const { name, email, phone, publicBio, eventEmails } = input;
        res.status(201).json(await createApplication({ name, email, phone, publicBio, eventEmails }));
    } catch (err) {
        console.error('[explorer] application failed', (err as Error)?.message);
        res.sendStatus(503);
    }
});

// The Media Engine page's form (buildinelsalvador.com/media). `requestId` is the
// website's id for it, so sending it again gives the same code.
const mediaLead = z.object({
    purpose: z.literal('bies-media-v1'),
    requestId: z.uuid(),
    name: z.string().trim().min(1).max(150),
    business: z.string().trim().min(1).max(150),
    phone: z.string().trim().regex(/^\+[1-9]\d{6,14}$/),
    // Their website and social media: one line each, as they typed it.
    links: z.array(z.string().trim().min(1).max(300).refine(v => !/[\n\r]/.test(v))).min(1).max(6),
    consent: z.literal(true),
    issued: z.number().int(),
}).strict();

router.post('/media-leads', applicationLimiter, express.raw({ type: '*/*', limit: '16kb' }), async (req: Request, res: Response) => {
    const input = signedInput(req, res, mediaLead);
    if (!input) return;
    try {
        const { requestId, name, business, phone, links } = input;
        res.status(201).json(await createLead({ requestId, name, business, phone, links }));
    } catch (err) {
        console.error('[media-leads] application failed', (err as Error)?.message);
        res.sendStatus(503);
    }
});

export default router;
