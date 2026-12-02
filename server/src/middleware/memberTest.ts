import type { Request, Response, NextFunction } from 'express';
import { authenticate } from './auth';
import { verifiedCommunityAccess } from '../services/memberAccess';

export function memberTestGate(req:Request,res:Response,next:NextFunction):void {
    // Public startup and personal account operations have their own authentication.
    const path = req.path.toLowerCase().replace(/\/+$/, '');
    if (path.startsWith('/auth/') || path.startsWith('/account/') ||
        path === '/flags' || path === '/health' || path === '/invites/status' || (req.method === 'POST' && path === '/invites/check')) { next(); return; }
    // The shared Satlantis calendar is a provider-owned catalog. Local events
    // continue through the normal event router and its per-action permissions.
    if (/^\/events\/satlantis-\d+(?:\/|$)/.test(path) && req.method !== 'GET') {
        res.status(410).json({error:'Manage this event on Satlantis.'}); return;
    }
    if (path === '/messages' && req.method === 'POST') {
        res.status(410).json({error:'Use the BIES Messages tab to send a direct message.'}); return;
    }
    authenticate(req,res,() => {
        const access = req.user ? verifiedCommunityAccess(req.user) : false;
        if (access === null) {
            res.set('Retry-After', '10').status(503).json({reason:'membership_unavailable',error:'Membership verification is temporarily unavailable'});
            return;
        }
        if (!access) {
            res.status(403).json({reason:'membership_required',error:'BIES membership required'}); return;
        }
        next();
    });
}
