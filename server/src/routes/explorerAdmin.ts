// Staff → Buildy → Membership applications (admins only, see admin.routes.ts).

import { Router } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { route } from './chatValidation';
import {
    listApplications, getApplication, decide, approveAfterCall, remind, explorerSettings, updateExplorerSettings, buildyScore, saveTeamNote, replyToApplicant, takeOver, handBack,
    notYet, remindCall, SEEN_STATUSES, markReplied, saveIntroduction, requestIntroduction, markIntroducedByTeam, scoreAgain, archiveApplication, deleteApplication, editDetails, setScoreRemoved,
} from '../services/explorer.service';
import { DECLINE_CODES, NOT_YET_CODES } from '../services/crm.service';
import { followUpInput } from './crmAdmin';
import { appKnows, notYetForOlderApps, sendAlert, knowsNotYet } from './staffShared';
import { INBOX_TYPES, listInbox, getChat, replyToChat, takeOverChat, handBackChat, liveAlerts, setLiveAlerts, markChatReplied, archiveChat, deleteChat } from '../services/buildyInbox.service';
import { replyToLead } from '../services/mediaLeads.service';
import { staffTeam } from '../services/staffTeam.service';
import { replyToAlert, markAlertDone } from '../services/teamActions.service';

const router = Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
router.use(notYetForOlderApps);

router.get('/', route(async (req, res) => {
    const filter = (['scheduled', 'decided', 'all', 'archived'] as const).find(f => f === req.query.filter) ?? 'review';
    res.json(await listApplications(filter, String(req.query.q || '').slice(0, 100), req.user!.id));
}));

router.get('/settings', route(async (_req, res) => { res.json(await explorerSettings()); }));

const settingsInput = z.object({
    autoApprove: z.boolean().optional(),
    notifyAdmins: z.boolean().optional(),
    followUps: z.boolean().optional(),
    autoIntroductions: z.boolean().optional(),
    // WhatsApp's Copy link adds "?mode=…" now; only the link itself is kept.
    inviteLink: z.string().trim().max(300)
        .refine(v => v === '' || /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+(?:\?\S*)?$/.test(v), 'Use a chat.whatsapp.com invite link')
        .transform(v => v.replace(/\?.*$/, '')).optional(),
    // The page approved applicants book their call on (Calendly or similar). Empty: the default.
    callLink: z.string().trim().max(300)
        .refine(v => v === '' || /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(v), 'Use an https:// booking link')
        .optional(),
    // Who they meet: “a member of the BIES core team”. Empty: the default.
    callWith: z.string().trim().max(80).refine(v => !/[<>\n]/.test(v), 'Use a plain name').optional(),
    // General enquiries: Buildy answers new chats with its menu.
    enquiryMenu: z.boolean().optional(),
    // The call sponsors and media partners book. Empty: Buildy passes them to the team.
    partnerCallLink: z.string().trim().max(300)
        .refine(v => v === '' || /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(v), 'Use an https:// booking link')
        .optional(),
    // Who they meet. Empty: “the BIES team”.
    partnerCallWith: z.string().trim().max(80).refine(v => !/[<>\n]/.test(v), 'Use a plain name').optional(),
    // Claude writes Buildy's replies to typed enquiries, and runs Explorer interviews.
    deskAI: z.boolean().optional(),
    interviewAI: z.boolean().optional(),
    // Facts the team wants Buildy to use in its answers.
    buildyNotes: z.string().trim().max(4000, 'Keep the notes under 4,000 characters').optional(),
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

// Take a decision out of Buildy's score (a test application, say), or put it back.
const scoreRemovedInput = z.object({ removed: z.boolean() }).strict();
router.put('/:id/score-removed', route(async (req, res) => {
    const parsed = scoreRemovedInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Say whether to remove it' }); return; }
    const status = await setScoreRemoved(String(req.params.id), req.user!.id, parsed.data.removed);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ removed: parsed.data.removed });
}));

// The inbox: every WhatsApp chat on the BIES number (before /:id).
const INBOX_FILTERS = ['buildy', 'enquiries', 'all', 'archived'] as const;
router.get('/inbox', route(async (req, res) => {
    const filter = INBOX_FILTERS.find(f => f === req.query.filter) ?? 'reply';
    const { enquiryMenu } = await explorerSettings();
    const [inbox, alerts] = await Promise.all([listInbox(filter, String(req.query.q || '').slice(0, 100), req.user!.id, enquiryMenu,
        { type: INBOX_TYPES.find(t => t === req.query.type), media: appKnows(req, 'media') }), liveAlerts(req.user!.id)]);
    res.json({ ...inbox, liveAlerts: alerts });
}));

// The admins who can see Staff → Buildy, for "Alert a team member" (before /:id).
router.get('/team', route(async (req, res) => { res.json({ team: await staffTeam(req.user!.id) }); }));

// Team actions (before /:id): answer an alert, which goes back to whoever asked; or mark it as done, and Undo.
const alertReplyInput = z.object({ note: z.string().trim().min(1).max(300) }).strict();
router.post('/team-actions/:alertId/reply', route(async (req, res) => {
    const parsed = alertReplyInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Write a reply (up to 300 characters).' }); return; }
    const result = await replyToAlert(String(req.params.alertId), req.user!.id, parsed.data.note);
    if (result.status === 400) { res.status(400).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json({ sent: true });
}));
const doneInput = z.object({ done: z.boolean() }).strict();
router.post('/team-actions/:alertId/done', route(async (req, res) => {
    const parsed = doneInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid request' }); return; }
    const status = await markAlertDone(String(req.params.alertId), req.user!.id, parsed.data.done);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ done: parsed.data.done });
}));

// "Mark as replied", and "Move back to Needs reply".
// `seen`: the last message they were looking at, for marking it.
const repliedInput = z.object({ replied: z.boolean(), seen: z.string().max(64).optional() }).strict().refine(v => !v.replied || v.seen);
const setReplied = (mark: (id: string, adminId: string, replied: boolean, seen?: string) => Promise<number>) => route(async (req, res) => {
    const parsed = repliedInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid request' }); return; }
    const status = await mark(String(req.params.id), req.user!.id, parsed.data.replied, parsed.data.seen);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ replied: parsed.data.replied });
});

// The row menu (press and hold, or ⋯): archive, delete for good.
const archiveInput = z.object({ archived: z.boolean() }).strict();
const setArchived = (archive: (id: string, adminId: string, archived: boolean) => Promise<number>) => route(async (req, res) => {
    const parsed = archiveInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid request' }); return; }
    const status = await archive(String(req.params.id), req.user!.id, parsed.data.archived);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ archived: parsed.data.archived });
});
const remove = (purge: (id: string, adminId: string) => Promise<number>) => route(async (req, res) => {
    const status = await purge(String(req.params.id), req.user!.id);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ deleted: true });
});

// Live alerts, for this admin: a notification when someone starts chatting with Buildy.
const alertsInput = z.object({ on: z.boolean() }).strict();
router.put('/live-alerts', route(async (req, res) => {
    const parsed = alertsInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid setting' }); return; }
    res.json({ liveAlerts: await setLiveAlerts(req.user!.id, parsed.data.on) });
}));

router.get('/chats/:id', route(async (req, res) => {
    const chat = await getChat(String(req.params.id), req.user!.id, (await explorerSettings()).enquiryMenu);
    if (!chat) { res.sendStatus(404); return; }
    res.json(chat);
}));

// Hand off to staff: Buildy stops answering the enquiry until it's handed back.
router.post('/chats/:id/take-over', route(async (req, res) => {
    const status = await takeOverChat(String(req.params.id), req.user!.id);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ withStaff: true });
}));

router.post('/chats/:id/hand-back', route(async (req, res) => {
    const result = await handBackChat(String(req.params.id), req.user!.id, await explorerSettings());
    if (result.status === 503) { res.status(503).json({ error: 'claude_unavailable' }); return; }
    if (result.status === 409 && 'error' in result) { res.status(409).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.handedBack);
}));

// A WhatsApp text: up to 4,096 characters.
const replyInput = z.object({ text: z.string().trim().min(1).max(4096) }).strict();

router.post('/chats/:id/alert', sendAlert('enquiry'));
router.post('/chats/:id/replied', setReplied(markChatReplied));
router.post('/chats/:id/archive', setArchived(archiveChat));
router.delete('/chats/:id', remove(deleteChat));

router.post('/chats/:id/reply', route(async (req, res) => {
    const parsed = replyInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Write a message (up to 4,096 characters).' }); return; }
    let result: Awaited<ReturnType<typeof replyToChat | typeof replyToLead>> = await replyToChat(String(req.params.id), req.user!.id, parsed.data.text);
    // An enquiry that became a media lead: its chat is the lead's now, wherever the page was opened from.
    if (result.status === 'lead') result = await replyToLead(result.lead, req.user!.id, parsed.data.text);
    if (result.status === 409) { res.status(409).json({ error: 'window_closed' }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

router.get('/:id', route(async (req, res) => {
    const app = await getApplication(String(req.params.id), req.user!.id);
    if (!app) { res.sendStatus(404); return; }
    res.json(app);
}));

// The team's message (Buildy's, or rewritten for the person; it keeps its link), or none: `quiet`, sent from the phone.
// `from`: the status they were looking at when they decided. Someone else may have decided since.
const from = z.enum(SEEN_STATUSES).optional();
const messageInput = z.object({ text: z.string().max(5000).optional(), quiet: z.boolean().optional(), from }).strict();
const messageOf = (body: unknown) => messageInput.safeParse(body ?? {});

// Approving sends the link to book a call.
router.post('/:id/approve', route(async (req, res) => {
    const parsed = messageOf(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid request' }); return; }
    const result = await decide(String(req.params.id), req.user!.id, { approve: true, ...parsed.data });
    if (result.status === 400) { res.status(400).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

// After the call: approved, and added to the community group (the invite link, or `quiet`: the team adds them).
router.post('/:id/invite', route(async (req, res) => {
    const parsed = messageOf(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid request' }); return; }
    const result = await approveAfterCall(String(req.params.id), req.user!.id, { ...parsed.data, olderApp: !knowsNotYet(req) });
    if (result.status === 422) { res.status(422).json({ error: 'no_invite' }); return; }
    if (result.status === 400) { res.status(400).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

// A nudge for an interview that stalled on their reply; Buildy carries on when they answer.
const remindInput = z.object({ text: z.string().max(5000).optional() }).strict();
router.post('/:id/remind', route(async (req, res) => {
    const parsed = remindInput.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'Invalid request' }); return; }
    const result = await remind(String(req.params.id), req.user!.id, parsed.data.text);
    if (result.status === 422) { res.status(422).json({ error: result.error }); return; }
    if (result.status === 400) { res.status(400).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

// A nudge to book the call: edited by the team within WhatsApp's 24 hours, the approved template after.
// `seen`: how many reminders had gone when they wrote this one.
const remindCallInput = z.object({ text: z.string().max(5000).optional(), language: z.enum(['en', 'es']), seen: z.number().int().min(0).optional() }).strict();
router.post('/:id/remind-call', route(async (req, res) => {
    const parsed = remindCallInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid request' }); return; }
    const result = await remindCall(String(req.params.id), req.user!.id, parsed.data.language, parsed.data.text, parsed.data.seen);
    if ('error' in result) { res.status(result.status).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

// The group introduction, as the team rewrote it for this person ('' goes back to Buildy's draft).
const introInput = z.object({ text: z.string().trim().max(1500, 'Keep the introduction under 1,500 characters.') }).strict();
router.put('/:id/intro', route(async (req, res) => {
    const parsed = introInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid introduction' }); return; }
    const status = await saveIntroduction(String(req.params.id), req.user!.id, parsed.data.text);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ text: parsed.data.text });
}));

// They joined from another number: the bot posts the introduction on its next look.
router.post('/:id/intro/post', route(async (req, res) => {
    const status = await requestIntroduction(String(req.params.id), req.user!.id);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ requested: true });
}));

// Introduced in the group by hand: Buildy won't post it.
router.post('/:id/intro/done', route(async (req, res) => {
    const status = await markIntroducedByTeam(String(req.params.id), req.user!.id);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ introduced: true });
}));

// An interview Claude ran that Claude couldn't score when it ended.
router.post('/:id/score', route(async (req, res) => {
    const status = await scoreAgain(String(req.params.id), req.user!.id);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ scored: true });
}));

router.post('/:id/alert', sendAlert('application'));
router.post('/:id/replied', setReplied(markReplied));
router.post('/:id/archive', setArchived(archiveApplication));
router.delete('/:id', remove(deleteApplication));

// Before the call: a note for the team, and the message the team wrote, or none (`quiet`).
// After it: why, from the list, a note (needed for "other"), a message only if the team
// wrote one, and a day to follow up. An older app sends only the reason they're sent.
const REASON_NEEDED = 'Give the applicant a reason (3–550 characters).';
const declineInput = z.object({
    reason: z.string().trim().max(550, 'Keep the note under 550 characters.').default(''),
    code: z.enum(DECLINE_CODES, { error: 'Pick a reason from the list.' }).optional(),
    message: z.string().max(5000, 'WhatsApp messages can be up to 4,096 characters.').optional(),
    quiet: z.boolean().optional(),
    followUp: followUpInput.optional(),
    from,
}).strict();

// "Not yet": why, a note for the team, the message (or none), and the day to check in.
const notYetInput = z.object({
    code: z.enum(NOT_YET_CODES, { error: 'Pick a reason from the list.' }),
    note: z.string().trim().max(550, 'Keep the note under 550 characters.').default(''),
    message: z.string().max(5000, 'WhatsApp messages can be up to 4,096 characters.').optional(),
    quiet: z.boolean().optional(),
    followUp: followUpInput.optional(),
    from,
}).strict().refine(v => v.quiet || v.message !== undefined, { message: 'Write the message first.' });
router.post('/:id/not-yet', route(async (req, res) => {
    const parsed = notYetInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request' }); return; }
    const result = await notYet(String(req.params.id), req.user!.id, parsed.data);
    if (result.status === 400) { res.status(400).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json({ ...result.delivery, ...('followUpError' in result && result.followUpError ? { followUpError: result.followUpError } : {}) });
}));

router.post('/:id/decline', route(async (req, res) => {
    const parsed = declineInput.safeParse(req.body);
    // Say which part is wrong: the reason, the reason from the list, the message or the follow-up.
    if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || REASON_NEEDED }); return; }
    const result = await decide(String(req.params.id), req.user!.id, { approve: false, ...parsed.data });
    if (result.status === 400) { res.status(400).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json({ ...result.delivery, ...('followUpError' in result && result.followUpError ? { followUpError: result.followUpError } : {}) });
}));

// Staff correct the name or email they applied with.
const detailsInput = z.object({
    name: z.string().trim().min(1, 'Add their name').max(150).refine(v => !/[<>\n]/.test(v), 'Use a plain name').optional(),
    email: z.string().trim().max(254).refine(v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Check the email').optional(),
    language: z.enum(['en', 'es'], { error: 'Pick English or Spanish.' }).optional(),
}).strict();
router.put('/:id/details', route(async (req, res) => {
    const parsed = detailsInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check the details' }); return; }
    const status = await editDetails(String(req.params.id), req.user!.id, parsed.data);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ ok: true });
}));

// Staff write to an applicant from the app. Writing during an interview takes it over from Buildy.
router.post('/:id/reply', route(async (req, res) => {
    const parsed = replyInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Write a message (up to 4,096 characters).' }); return; }
    const result = await replyToApplicant(String(req.params.id), req.user!.id, parsed.data.text);
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.delivery);
}));

// Hand off to staff: Buildy stops replying until the chat is handed back.
router.post('/:id/take-over', route(async (req, res) => {
    const status = await takeOver(String(req.params.id), req.user!.id);
    if (status !== 200) { res.sendStatus(status); return; }
    res.json({ withStaff: true });
}));

router.post('/:id/hand-back', route(async (req, res) => {
    const result = await handBack(String(req.params.id), req.user!.id);
    if (result.status === 503) { res.status(503).json({ error: 'claude_unavailable' }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json(result.handedBack);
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
