import type { Request, Response, NextFunction } from 'express';
import { authenticate } from './auth';
import { verifiedCommunityAccess } from '../services/memberAccess';

export function memberTestGate(req:Request,res:Response,next:NextFunction):void {
    // Public startup and personal account operations have their own authentication.
    const path = req.path.toLowerCase().replace(/\/+$/, '');
    if (path.startsWith('/auth/') || path.startsWith('/account/') ||
        path === '/flags' || path === '/health' || path === '/invites/status' || (req.method === 'POST' && path === '/invites/check')) { next(); return; }
    // Members can browse copied BIES events in the normal event screens. Calendar
    // publishing and ticket checkout still follow the member preview workflow.
    const memberEventRead = req.method === 'GET' && (path === '/events' || /^\/events\/c[a-z0-9]{24}$/.test(path));
    if (!memberEventRead && /^\/(?:events|admin\/events|preview\/events)(?:\/|$)/.test(path)) {
        res.status(410).json({error:'Open this event in the BIES Satlantis calendar.'}); return;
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
