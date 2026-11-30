import { createHmac } from 'node:crypto';
import type { Request, Response } from 'express';

const sites = new Set(['https://buildinelsalvador.com', 'https://www.buildinelsalvador.com']);
const requestId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function membershipIdentity(req: Request, res: Response): void {
    res.set('Cache-Control', 'no-store');
    const key = process.env.BIES_MEMBERSHIP_BRIDGE_KEY;
    if (!key || key.length < 32) {
        res.status(503).json({ error: 'Membership account linking is temporarily unavailable.' });
        return;
    }
    const { id, site } = req.body ?? {};
    const local = process.env.NODE_ENV !== 'production' && site === 'http://localhost:8788';
    if ((!sites.has(site) && !local) || typeof id !== 'string' || !requestId.test(id) ||
        !req.user || !/^[a-f0-9]{64}$/.test(req.user.nostrPubkey)) {
        res.status(400).json({ error: 'Open membership sign-in from your BIES application.' });
        return;
    }
    const claims = { purpose: 'bies-membership-application-v1', site, id, pubkey: req.user.nostrPubkey,
        exp: Math.floor(Date.now() / 1000) + 3600 };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const signature = createHmac('sha256', key).update(payload).digest('hex');
    res.json({ proof: payload + '.' + signature });
}
