import type { Request, Response } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { reserveMembershipIdentity } from '../services/membershipProspect.service';

export async function membershipProspect(req: Request, res: Response) {
    res.set('Cache-Control', 'no-store');
    const key = process.env.BIES_MEMBERSHIP_BRIDGE_KEY;
    if (!key || key.length < 32) { res.sendStatus(503); return; }
    const { purpose, id, email, issued } = req.body || {};
    const signature = req.get('X-BIES-Provision-Signature') || '';
    if (!/^[a-f0-9]{64}$/.test(signature) || purpose !== 'bies-prospect-v1' ||
        typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id) ||
        typeof email !== 'string' || email.length > 254 || email !== email.trim().toLowerCase() ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !Number.isSafeInteger(issued) || Math.abs(Date.now()/1000-issued) > 180) {
        res.sendStatus(401); return;
    }
    const body = JSON.stringify({ purpose, id, email, issued });
    const expected = createHmac('sha256', key).update(body).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) { res.sendStatus(401); return; }
    try {
        await reserveMembershipIdentity(email);
        res.status(204).end();
    } catch {
        res.sendStatus(503);
    }
}
