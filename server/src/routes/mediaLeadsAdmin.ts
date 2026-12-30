// Staff → Buildy → Media Leads (admins only, see admin.routes.ts).

import { Router, type Response } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { route } from './chatValidation';
import { followUpInput } from './crmAdmin';
import { sendAlert } from './staffShared';
import { NOT_YET_CODES } from '../services/mediaInterview';
import {
    LEAD_FILTERS, SEEN_STATUSES, addLeadFromChat, archiveLead, decideLead, deleteLead, getLead, handBackLead, listLeads, markLeadReplied, mediaSettings, notYetLead, remindLeadCall, replyToLead, rescoreLead, saveLeadNote, setCheckIn,
    setLeadOutcome, takeOverLead, updateMediaSettings,
} from '../services/mediaLeads.service';

const router = Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

const bad = (res: Response, error?: z.ZodError) => { res.status(400).json({ error: error?.issues[0]?.message || 'Invalid request' }); };

router.get('/', route(async (req, res) => {
    const filter = LEAD_FILTERS.find(f => f === req.query.filter) ?? 'review';
    res.json(await listLeads(filter, String(req.query.q || '').slice(0, 100), req.user!.id));
}));

router.get('/settings', route(async (_req, res) => { res.json(await mediaSettings()); }));

const settingsInput = z.object({
    callLink: z.string().trim().max(300).refine(v => v === '' || /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(v), 'Use an https:// booking link').optional(),
    callWith: z.string().trim().max(80).refine(v => !/[<>\n]/.test(v), 'Use a plain name').optional(),
    startMonth: z.string().refine(v => v === '' || /^\d{4}-(0[1-9]|1[0-2])$/.test(v), 'Pick a month').optional(),
    alertIds: z.array(z.string().min(1).max(64)).min(1, 'Choose at least one person').max(50).optional(),
    research: z.boolean().optional(),
}).strict();
router.put('/settings', route(async (req, res) => {
    const parsed = settingsInput.safeParse(req.body);
    if (!parsed.success) { bad(res, parsed.error); return; }
    const settings = await updateMediaSettings(parsed.data);
    await prisma.auditLog.create({ data: { userId: req.user!.id, action: 'MEDIA_LEAD_SETTINGS', resource: 'media-lead:settings', metadata: JSON.stringify(parsed.data) } });
    res.json(settings);
}));

// A chat in the inbox that's about the Media Engine: it goes on as a lead (before /:id).
const fromChatInput = z.object({ chatId: z.string().min(1).max(64), business: z.string().trim().max(120, 'Keep the business name under 120 characters.').default('') }).strict();
router.post('/from-chat', route(async (req, res) => {
    const parsed = fromChatInput.safeParse(req.body);
    if (!parsed.success) { bad(res, parsed.error); return; }
    const result = await addLeadFromChat(parsed.data.chatId, req.user!.id, parsed.data.business);
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json({ id: result.id });
}));

router.get('/:id', route(async (req, res) => {
    const lead = await getLead(String(req.params.id), req.user!.id);
    if (!lead) { res.sendStatus(404); return; }
    res.json(lead);
}));

// Send the call link or decline: Buildy's message, the team's own (`text`), or none (`quiet`).
// `from`: the status they were looking at when they decided. Someone else may have decided since.
const from = z.enum(SEEN_STATUSES).optional();
const teamNote = z.string().trim().max(550, 'Keep the note under 550 characters.');
const messageInput = z.object({ text: z.string().max(5000).optional(), quiet: z.boolean().optional(), note: teamNote.optional(), from }).strict();
const decide = (approve: boolean) => route(async (req, res) => {
    const parsed = messageInput.safeParse(req.body ?? {});
    if (!parsed.success) { bad(res, parsed.error); return; }
    const result = await decideLead(String(req.params.id), req.user!.id, { approve, ...parsed.data });
    if (result.status === 200) { res.json(result.delivery); return; }
    if ('error' in result) { res.status(result.status).json({ error: result.error }); return; }
    res.sendStatus(result.status);
});
router.post('/:id/approve', decide(true));
router.post('/:id/decline', decide(false));

// Not now, maybe later: why, the team's note, a message or none, and the day to check in.
const notYetInput = z.object({
    code: z.enum(NOT_YET_CODES, { error: 'Pick a reason from the list.' }), note: teamNote.default(''),
    text: z.string().max(5000).optional(), quiet: z.boolean().optional(), checkIn: followUpInput.optional(), from,
}).strict();
router.post('/:id/not-yet', route(async (req, res) => {
    const parsed = notYetInput.safeParse(req.body);
    if (!parsed.success) { bad(res, parsed.error); return; }
    const result = await notYetLead(String(req.params.id), req.user!.id, parsed.data);
    if (result.status === 200) { res.json(result.delivery); return; }
    if ('error' in result) { res.status(result.status).json({ error: result.error }); return; }
    res.sendStatus(result.status);
}));

const checkIn = (read: (body: unknown) => z.ZodSafeParseResult<z.infer<typeof followUpInput>> | null) => route(async (req, res) => {
    const parsed = read(req.body);
    if (parsed && !parsed.success) { bad(res, parsed.error); return; }
    const result = await setCheckIn(String(req.params.id), req.user!.id, parsed?.data ?? null);
    if ('error' in result) { res.status(result.status).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json({ ok: true });
});
router.put('/:id/check-in', checkIn(body => followUpInput.safeParse(body)));
router.delete('/:id/check-in', checkIn(() => null));

// `seen`: how many reminders had gone when they wrote this one.
const remindInput = z.object({ language: z.enum(['en', 'es']), text: z.string().trim().max(5000).optional(), seen: z.number().int().min(0).optional() }).strict();
router.post('/:id/remind-call', route(async (req, res) => {
    const parsed = remindInput.safeParse(req.body);
    if (!parsed.success) { bad(res); return; }
    const result = await remindLeadCall(String(req.params.id), req.user!.id, parsed.data.language, parsed.data.text, parsed.data.seen);
    if ('error' in result) { res.status(result.status).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

// `seen`: the last message they were looking at, for marking it.
const repliedInput = z.object({ replied: z.boolean(), seen: z.string().max(64).optional() }).strict().refine(v => !v.replied || v.seen);
router.post('/:id/replied', route(async (req, res) => {
    const parsed = repliedInput.safeParse(req.body);
    if (!parsed.success) { bad(res); return; }
    const status = await markLeadReplied(String(req.params.id), req.user!.id, parsed.data.replied, parsed.data.seen);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ replied: parsed.data.replied });
}));

// Team actions: ask other admins to look at this lead (they answer at /explorer/team-actions).
router.post('/:id/alert', sendAlert('lead'));

const outcomeInput = z.object({ status: z.enum(['won', 'lost', 'review']), from }).strict();
router.post('/:id/outcome', route(async (req, res) => {
    const parsed = outcomeInput.safeParse(req.body);
    if (!parsed.success) { bad(res); return; }
    const status = await setLeadOutcome(String(req.params.id), req.user!.id, parsed.data.status, parsed.data.from);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ status: parsed.data.status });
}));

const noteInput = z.object({ note: z.string().trim().max(2000, 'Keep the note under 2,000 characters.') }).strict();
router.put('/:id/note', route(async (req, res) => {
    const parsed = noteInput.safeParse(req.body);
    if (!parsed.success) { bad(res, parsed.error); return; }
    const status = await saveLeadNote(String(req.params.id), parsed.data.note);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ note: parsed.data.note });
}));

const replyInput = z.object({ text: z.string().trim().min(1).max(4096) }).strict();
router.post('/:id/reply', route(async (req, res) => {
    const parsed = replyInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Write a message (up to 4,096 characters).' }); return; }
    const result = await replyToLead(String(req.params.id), req.user!.id, parsed.data.text);
    if (result.status === 409) { res.status(409).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

// Buildy looks at their links again and scores again; the page updates when it's done.
router.post('/:id/score', route(async (req, res) => {
    const status = await rescoreLead(String(req.params.id), req.user!.id);
    if (status !== 202) { res.sendStatus(status); return; }
    res.status(202).json({ research: 'running' });
}));

router.post('/:id/take-over', route(async (req, res) => {
    const status = await takeOverLead(String(req.params.id), req.user!.id);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ withStaff: true });
}));

router.post('/:id/hand-back', route(async (req, res) => {
    const result = await handBackLead(String(req.params.id), req.user!.id);
    if (result.status === 503) { res.status(503).json({ error: 'claude_unavailable' }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.handedBack);
}));

const archiveInput = z.object({ archived: z.boolean() }).strict();
router.post('/:id/archive', route(async (req, res) => {
    const parsed = archiveInput.safeParse(req.body);
    if (!parsed.success) { bad(res); return; }
    const status = await archiveLead(String(req.params.id), req.user!.id, parsed.data.archived);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ archived: parsed.data.archived });
}));

router.delete('/:id', route(async (req, res) => {
    const status = await deleteLead(String(req.params.id), req.user!.id);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ deleted: true });
}));

export default router;
