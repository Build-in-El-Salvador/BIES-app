// Staff → CRM (beta), admins only (admin.routes.ts). services/crm.service.ts does the work.

import { Router } from 'express';
import { z } from 'zod';
import { route } from './chatValidation';
import { mediaForOlderApps, notYetForOlderApps, sendAlert } from './staffShared';
import {
    STAGES, SHOWS, CLIENTS, DECLINE_CODES, type Show, type DeclineCode, listPeople, getPerson, addPerson, editPerson, setEmailUpdates, addCall, personForExplorer,
    getCall, readCallAgain, deleteCall, profileAgain, deletePerson, cleanTranscript, setFollowUp, clearFollowUp,
} from '../services/crm.service';

const router = Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
router.use(notYetForOlderApps, mediaForOlderApps);

const status = (res: import('express').Response, code: 200 | 404 | 503, body: Record<string, unknown> = { ok: true }) => {
    if (code === 200) res.json(body); else res.sendStatus(code);
};
const problem = (error: z.ZodError) => error.issues[0]?.message || 'Check the details';

router.get('/', route(async (req, res) => {
    const show = (SHOWS as readonly string[]).includes(String(req.query.show)) ? req.query.show as Show : 'all';
    const reason = (DECLINE_CODES as readonly string[]).includes(String(req.query.reason)) ? req.query.reason as DeclineCode : '';
    res.json(await listPeople(show, req.query.emails === '1', String(req.query.q || '').trim().slice(0, 100), req.user!.id, { followUps: req.query.followups === '1', reason, client: CLIENTS.find(c => c === req.query.client) }));
}));

const contact = {
    email: z.string().trim().max(254).refine(v => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Check the email').optional(),
    phone: z.string().trim().max(40).refine(v => v === '' || /^\+?[\d\s().-]{7,}$/.test(v), 'Check the WhatsApp number').optional(),
    notes: z.string().max(8000, 'Keep notes under 8,000 characters').optional(),
};
const newPerson = z.object({ name: z.string().trim().min(1, 'Add their name').max(150), ...contact }).strict();
router.post('/', route(async (req, res) => {
    const parsed = newPerson.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: problem(parsed.error) }); return; }
    res.status(201).json(await addPerson(req.user!.id, parsed.data));
}));

// The Buildy page's Explorer application: its CRM record, and calls added from there (before /:id).
router.get('/explorer/:applicationId', route(async (req, res) => {
    const found = await personForExplorer(String(req.params.applicationId));
    if (!found) { res.sendStatus(404); return; }
    res.json(found);
}));

const heldOn = z.string().trim().refine(v => v === '' || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T12:00:00Z'))), 'Check the date').default('');
const newCall = z.object({
    transcript: z.string().max(400_000, 'That transcript is too long: keep it under 200,000 characters')
        .transform(cleanTranscript)
        .refine(v => v.length >= 40, 'Paste the transcript, or choose its file')
        .refine(v => v.length <= 200_000, 'That transcript is too long: keep it under 200,000 characters'),
    heldOn,
}).strict();

router.post('/explorer/:applicationId/calls', route(async (req, res) => {
    const parsed = newCall.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: problem(parsed.error) }); return; }
    const person = await personForExplorer(String(req.params.applicationId));
    const call = person && await addCall(req.user!.id, person.id, parsed.data.transcript, parsed.data.heldOn);
    if (!person || !call) { res.sendStatus(404); return; }
    res.status(201).json({ personId: person.id, ...call });
}));

router.get('/:id', route(async (req, res) => {
    const person = await getPerson(String(req.params.id), req.user!.id);
    if (!person) { res.sendStatus(404); return; }
    res.json(person);
}));

const edit = z.object({
    name: z.string().trim().min(1, 'Add their name').max(150).optional(),
    ...contact,
    // '' gives the stage back to their applications.
    stage: z.enum([...STAGES, '']).optional(),
}).strict();
router.put('/:id', route(async (req, res) => {
    const parsed = edit.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: problem(parsed.error) }); return; }
    status(res, await editPerson(req.user!.id, String(req.params.id), parsed.data));
}));

const emailUpdates = z.object({
    on: z.boolean(),
    note: z.string().trim().max(500).default(''),
}).strict().refine(v => !v.on || v.note.length >= 10, { message: 'Say how they agreed, e.g. “Said yes on the call on 10 Dec”' });
router.put('/:id/email-updates', route(async (req, res) => {
    const parsed = emailUpdates.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: problem(parsed.error) }); return; }
    status(res, await setEmailUpdates(req.user!.id, String(req.params.id), parsed.data.on, parsed.data.note));
}));

// A day to get back to them: Buildy notifies the admins in `to` (empty: whoever set it) on that day.
export const followUpInput = z.object({
    on: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a day'),
    note: z.string().trim().max(300, 'Keep the note under 300 characters').default(''),
    to: z.array(z.string().min(1).max(64)).max(20).default([]),
}).strict();
router.put('/:id/follow-up', route(async (req, res) => {
    const parsed = followUpInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: problem(parsed.error) }); return; }
    const result = await setFollowUp(req.user!.id, String(req.params.id), parsed.data);
    if (result.status === 400) { res.status(400).json({ error: result.error }); return; }
    status(res, result.status);
}));
router.delete('/:id/follow-up', route(async (req, res) => { status(res, await clearFollowUp(req.user!.id, String(req.params.id))); }));

router.post('/:id/calls', route(async (req, res) => {
    const parsed = newCall.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: problem(parsed.error) }); return; }
    const call = await addCall(req.user!.id, String(req.params.id), parsed.data.transcript, parsed.data.heldOn);
    if (!call) { res.sendStatus(404); return; }
    res.status(201).json(call);
}));

router.get('/:id/calls/:callId', route(async (req, res) => {
    const call = await getCall(String(req.params.id), String(req.params.callId));
    if (!call) { res.sendStatus(404); return; }
    res.json(call);
}));
router.post('/:id/calls/:callId/read', route(async (req, res) => { status(res, await readCallAgain(req.user!.id, String(req.params.id), String(req.params.callId))); }));
router.delete('/:id/calls/:callId', route(async (req, res) => { status(res, await deleteCall(req.user!.id, String(req.params.id), String(req.params.callId))); }));

router.post('/:id/alert', sendAlert('person'));
router.post('/:id/profile', route(async (req, res) => { status(res, await profileAgain(req.user!.id, String(req.params.id))); }));
router.delete('/:id', route(async (req, res) => { status(res, await deletePerson(req.user!.id, String(req.params.id))); }));

export default router;
