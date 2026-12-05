// Staff → Buildy → Explorer applications (admins only, see admin.routes.ts).

import { Router } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { route } from './chatValidation';
import { listApplications, getApplication, decide, inviteToGroup, explorerSettings, updateExplorerSettings, buildyScore, saveTeamNote } from '../services/explorer.service';

const router = Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

router.get('/', route(async (req, res) => {
    const filter = req.query.filter === 'decided' || req.query.filter === 'all' ? req.query.filter : 'review';
    res.json(await listApplications(filter, String(req.query.q || '').slice(0, 100)));
}));

router.get('/settings', route(async (_req, res) => { res.json(await explorerSettings()); }));

const settingsInput = z.object({
    autoApprove: z.boolean().optional(),
    notifyAdmins: z.boolean().optional(),
    // WhatsApp's Copy link adds "?mode=…" now; only the link itself is kept.
    inviteLink: z.string().trim().max(300)
        .refine(v => v === '' || /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+(?:\?\S*)?$/.test(v), 'Use a chat.whatsapp.com invite link')
        .transform(v => v.replace(/\?.*$/, '')).optional(),
    // The page approved applicants book their call on (Calendly or similar). Empty: the default.
    callLink: z.string().trim().max(300)
        .refine(v => v === '' || /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(v), 'Use an https:// booking link')
        .optional(),
    // Who they meet: “Michael Ruiz”. Empty: the default.
    callWith: z.string().trim().max(80).refine(v => !/[<>\n]/.test(v), 'Use a plain name').optional(),
}).strict();

router.put('/settings', route(async (req, res) => {
    const parsed = settingsInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings' }); return; }
    const settings = await updateExplorerSettings(parsed.data);
    await prisma.auditLog.create({ data: { userId: req.user!.id, action: 'EXPLORER_SETTINGS', resource: 'explorer:settings', metadata: JSON.stringify(parsed.data) } });
    res.json(settings);
}));

// How often Buildy's call matched the team's decision (before /:id).
router.get('/score', route(async (_req, res) => { res.json(await buildyScore()); }));

router.get('/:id', route(async (req, res) => {
    const app = await getApplication(String(req.params.id));
    if (!app) { res.sendStatus(404); return; }
    res.json(app);
}));

// Approving sends the link to book a call.
router.post('/:id/approve', route(async (req, res) => {
    const result = await decide(String(req.params.id), req.user!.id, { approve: true });
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

// After the call: the invitation to the community group.
router.post('/:id/invite', route(async (req, res) => {
    const result = await inviteToGroup(String(req.params.id), req.user!.id);
    if (result.status === 422) { res.status(422).json({ error: 'no_invite' }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

const declineInput = z.object({ reason: z.string().trim().min(3).max(550) }).strict();

router.post('/:id/decline', route(async (req, res) => {
    const parsed = declineInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Give the applicant a reason (3–550 characters).' }); return; }
    const result = await decide(String(req.params.id), req.user!.id, { approve: false, reason: parsed.data.reason });
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

const noteInput = z.object({ note: z.string().trim().max(500) }).strict();

router.put('/:id/note', route(async (req, res) => {
    const parsed = noteInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Keep the note under 500 characters.' }); return; }
    const status = await saveTeamNote(String(req.params.id), parsed.data.note);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ note: parsed.data.note });
}));

export default router;
