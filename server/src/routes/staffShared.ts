// Shared by Staff → Buildy (explorerAdmin.ts) and Staff → CRM (crmAdmin.ts).

import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { route } from './chatValidation';
import { alertTeam, type AlertKind } from '../services/teamActions.service';

/** The app that sent this request names `word` in X-BIES-Client (src/services/api.js). */
export const appKnows = (req: Request, word: string) => (req.get('X-BIES-Client') || '').split(/[\s,]+/).includes(word);
/** The app that sent this request knows "Not yet". */
export const knowsNotYet = (req: Request) => appKnows(req, 'notyet');

/**
 * "Not yet" is new on 2026-12-30: an app from before it (no "notyet" in
 * X-BIES-Client, src/services/api.js) has no name for it, so it sees those
 * people as declined, as they were until then.
 */
export const notYetForOlderApps = forAppsWithout('notyet', (key, value) =>
    value === 'not_yet' && (key === 'status' || key === 'stage' || key === 'decision') ? 'declined' : value);
/** Media leads came to the CRM and the inbox the same day ("media"): an older app sees people who came that way as added by the team. */
export const mediaForOlderApps = forAppsWithout('media', (key, value) =>
    value !== 'media' ? value : key === 'source' ? 'manual' : key === 'kind' ? 'application' : value);

/** Rewords answers for an app that doesn't send `word` in X-BIES-Client. */
function forAppsWithout(word: string, reword: (key: string, value: unknown) => unknown): RequestHandler {
    return (req, res, next) => {
        if (appKnows(req, word)) { next(); return; }
        const json = res.json.bind(res);
        res.json = (body: unknown) => json(JSON.parse(JSON.stringify(body ?? null, reword)));
        next();
    };
}

/** "Alert a team member" about an application, an enquiry or someone in the CRM. */
const alertInput = z.object({ to: z.array(z.string().min(1).max(64)).min(1).max(20), note: z.string().trim().max(300).optional() }).strict();
export const sendAlert = (kind: AlertKind) => route(async (req, res) => {
    const parsed = alertInput.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Choose who to alert (and keep the note under 300 characters).' }); return; }
    const result = await alertTeam(kind, String(req.params.id), req.user!.id, parsed.data.to, parsed.data.note || '');
    if (result.status === 400) { res.status(400).json({ error: result.error }); return; }
    if (result.status !== 200) { res.sendStatus(result.status); return; }
    res.json({ alerts: result.alerts, actions: result.actions });
});
