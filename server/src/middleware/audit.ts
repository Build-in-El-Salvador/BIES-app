/**
 * Audit logging middleware.
 *
 * Logs significant state-changing operations (POST/PUT/DELETE) to the AuditLog table.
 * Read operations (GET) are not logged here to avoid log bloat
 * (use analytics for read tracking instead).
 *
 * Runs asynchronously and never blocks the response.
 */

import { Request, Response, NextFunction } from 'express';
import prisma from '../lib/prisma';

/** How long an audit entry keeps the IP address and browser it came from. */
const KEEP_IP_DAYS = 90;

/**
 * After 90 days an audit entry keeps what happened, but no longer the IP
 * address or browser details (privacy notice). Returns how many were blanked.
 */
export async function forgetOldAuditIps(): Promise<number> {
    const cutoff = new Date(Date.now() - KEEP_IP_DAYS * 24 * 60 * 60 * 1000);
    const { count } = await prisma.auditLog.updateMany({
        where: { createdAt: { lt: cutoff }, OR: [{ ipAddress: { not: null } }, { userAgent: { not: null } }] },
        data: { ipAddress: null, userAgent: null },
    });
    // The same 90 days for the IPs kept beside voucher redemptions and the
    // old contact form's messages.
    await prisma.voucherRedemption.updateMany({ where: { createdAt: { lt: cutoff }, ipAddress: { not: null } }, data: { ipAddress: null } });
    await prisma.contactSubmission.updateMany({ where: { createdAt: { lt: cutoff }, ipAddress: { not: null } }, data: { ipAddress: null } });
    return count;
}

// Map of route patterns → action names
const ACTION_MAP: Array<{ method: string; pattern: RegExp; action: string }> = [
    // Before the general admin entries: the first match wins. Paths carry an
    // invite's id, never its code.
    { method: 'POST', pattern: /^\/api\/admin\/invites$/, action: 'INVITE_CREATE' },
    { method: 'POST', pattern: /^\/api\/admin\/invites\/[^/]+\/revoke$/, action: 'INVITE_REVOKE' },
    { method: 'PUT',  pattern: /^\/api\/admin\/invites\/settings$/, action: 'INVITE_ONLY_CHANGED' },
    { method: 'PUT',  pattern: /^\/api\/admin\/invites\/[^/]+\/note$/, action: 'INVITE_NOTE' },
    { method: 'POST', pattern: /^\/api\/auth\/email\/verify/, action: 'AUTH_EMAIL_LOGIN' },
    { method: 'POST', pattern: /^\/api\/auth\/nostr-login/, action: 'AUTH_NOSTR_LOGIN' },
    // Linking an Apple ID to an existing account writes its own record (AUTH_APPLE_LINKED).
    { method: 'POST', pattern: /^\/api\/auth\/apple/, action: 'AUTH_APPLE_LOGIN' },
    { method: 'PUT',  pattern: /^\/api\/auth\/role/, action: 'AUTH_ROLE_CHANGED' },
    { method: 'PUT',  pattern: /^\/api\/profiles\/me/, action: 'PROFILE_UPDATE' },
    { method: 'POST', pattern: /^\/api\/projects/, action: 'PROJECT_CREATE' },
    { method: 'PUT',  pattern: /^\/api\/projects\//, action: 'PROJECT_UPDATE' },
    { method: 'DELETE', pattern: /^\/api\/projects\//, action: 'PROJECT_DELETE' },
    { method: 'POST', pattern: /^\/api\/investments/, action: 'INVESTMENT_CREATE' },
    { method: 'PUT',  pattern: /^\/api\/investments\//, action: 'INVESTMENT_UPDATE' },
    { method: 'POST', pattern: /^\/api\/upload\//, action: 'FILE_UPLOAD' },
    { method: 'POST', pattern: /^\/api\/admin\//, action: 'ADMIN_ACTION' },
    { method: 'PUT',  pattern: /^\/api\/admin\//, action: 'ADMIN_ACTION' },
    { method: 'DELETE', pattern: /^\/api\/admin\//, action: 'ADMIN_ACTION' },
    { method: 'POST', pattern: /^\/api\/auth\/end-other-sessions/, action: 'AUTH_LOGOUT_OTHERS' },
    { method: 'POST', pattern: /^\/api\/auth\/logout/, action: 'AUTH_LOGOUT' },
    { method: 'POST', pattern: /^\/api\/projects\/.*\/deck\/request/, action: 'DECK_REQUEST' },
    { method: 'PUT',  pattern: /^\/api\/projects\/.*\/deck\/requests\//, action: 'DECK_REVIEW' },
    { method: 'POST', pattern: /^\/api\/profiles\/.*\/follow/, action: 'FOLLOW_CREATE' },
    { method: 'DELETE', pattern: /^\/api\/profiles\/.*\/follow/, action: 'FOLLOW_DELETE' },
    { method: 'POST', pattern: /^\/api\/contact/, action: 'CONTACT_SUBMIT' },
    { method: 'PUT',  pattern: /^\/api\/settings\//, action: 'SETTINGS_UPDATE' },
    // Account deletion writes its own record, without the address (account.service.ts).
    { method: 'POST', pattern: /^\/api\/account\/key\/export/, action: 'ACCOUNT_KEY_SHOWN' },
    { method: 'POST', pattern: /^\/api\/account\/key\/release/, action: 'ACCOUNT_KEY_TAKEN' },
    { method: 'POST', pattern: /^\/api\/content\//, action: 'CONTENT_CREATE' },
    { method: 'PUT',  pattern: /^\/api\/content\//, action: 'CONTENT_UPDATE' },
    { method: 'POST', pattern: /^\/api\/vouchers$/, action: 'VOUCHER_CREATE' },
    { method: 'POST', pattern: /^\/api\/vouchers\/code\/.*\/redeem/, action: 'VOUCHER_REDEEM' },
    { method: 'POST', pattern: /^\/api\/vouchers\/.*\/revoke/, action: 'VOUCHER_REVOKE' },
];

function resolveAction(method: string, path: string): string | null {
    // Express routes ignore case and repeated slashes, so the patterns must too,
    // or /API/AUTH//email/verify would reach the handler without an audit row.
    const normalized = path.toLowerCase().replace(/\/{2,}/g, '/');
    for (const entry of ACTION_MAP) {
        if (entry.method === method && entry.pattern.test(normalized)) {
            return entry.action;
        }
    }
    return null;
}

// A voucher's code is a bearer secret: the log keeps that one was used, not the code.
const loggedPath = (path: string) => path.replace(/^(\/api\/vouchers\/code\/)[^/]+/i, '$1:code');

export function auditLog(req: Request, res: Response, next: NextFunction): void {
    const action = resolveAction(req.method, req.path);

    if (!action) {
        next();
        return;
    }

    // Run after response is sent (non-blocking)
    res.on('finish', () => {
        const ipAddress = req.ip || req.socket.remoteAddress || '';
        const userAgent = req.headers['user-agent'] || '';

        // Only log successful or client-error responses (not 5xx internal errors)
        if (res.statusCode >= 500) return;

        const metadata: Record<string, unknown> = {
            statusCode: res.statusCode,
            path: loggedPath(req.path),
        };

        // Include non-sensitive body keys for context
        if (req.body) {
            const safeKeys = ['role', 'category', 'stage', 'status', 'type', 'inviteOnly'];
            for (const key of safeKeys) {
                if (req.body[key] !== undefined) metadata[key] = req.body[key];
            }
        }

        prisma.auditLog.create({
            data: {
                // Sign-in routes have no req.user; they name the account in res.locals.
                userId: req.user?.id || res.locals.auditUserId || null,
                action,
                resource: loggedPath(req.path),
                ipAddress,
                userAgent,
                metadata: JSON.stringify(metadata),
            },
        }).catch((err) => console.error('[Audit] Failed to write audit log:', err.message));
    });

    next();
}
