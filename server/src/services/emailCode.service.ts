/**
 * One-time email codes: issue, send and verify.
 *
 * Used for sign-in, and for confirming two things an email account can't
 * undo: deleting it and taking its Nostr key. Each has its own `purpose`, so a
 * code sent for one can never be spent on another.
 *
 * Rules:
 * - 6 digits, valid for 10 minutes from when the email goes out (not
 *   before), 5 tries per code. A new code replaces the previous one once it
 *   has been sent.
 * - Per address: one code a minute for each purpose, and 5 an hour and 10 a
 *   day in all. This also caps guessing: at most 50 tries a day against any
 *   one account. The flip side: someone who requests 10 codes for an address
 *   blocks new email sign-ins for it for a day. Sessions already signed in
 *   are unaffected. (Per purpose, so a member who has just signed in can ask
 *   to delete their account straight away.)
 * - Per IP: 50 an hour. Kept generous on purpose: event Wi-Fi and mobile
 *   carriers put many people behind one address.
 * - In total: config.email.maxCodesPerDay, so a flood can't use up the Resend
 *   quota that pretix tickets share.
 * - Codes, addresses and IPs are stored only as HMACs, and rows are deleted
 *   after 24 hours.
 * - The App Review address (config.reviewLogin) gets the fixed code from the
 *   server's environment instead of an email. Every other rule still applies.
 */

import crypto from 'crypto';
import prisma from '../lib/prisma';
import { config } from '../config';
import { sendEmail, type OutgoingEmail } from './email.service';
import { createNotification } from './notification.service';

export type EmailCodePurpose = 'login' | 'delete_account' | 'export_key' | 'remote_login';
export type EmailLang = 'en' | 'es';

export const CODE_TTL_SECONDS = 10 * 60;
export const RESEND_COOLDOWN_SECONDS = 60;
export const MAX_ATTEMPTS = 5;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const PER_EMAIL_LIMITS = [
    { windowMs: RESEND_COOLDOWN_SECONDS * 1000, max: 1, samePurposeOnly: true },
    { windowMs: HOUR, max: 5, samePurposeOnly: false },
    { windowMs: DAY, max: 10, samePurposeOnly: false },
];
// Generous per IP: members share one at events (venue Wi-Fi) and behind
// mobile carriers' NAT. The daily ceiling's share for members (below) is what
// keeps a flood from locking them out.
const MAX_PER_IP_PER_HOUR = 50;
const MAX_PER_IP_PER_DAY = 200;
// The share of the daily ceiling codes for addresses with no account may use:
// the rest is kept for members, so made-up addresses can't lock them out.
// An account made in the last day still counts as new, so making accounts
// doesn't buy a share of what's kept for members.
const NEW_ADDRESS_SHARE = 2 / 3;
const ESTABLISHED_AFTER_MS = 24 * 60 * 60 * 1000;
// Sign-in codes stop short of the ceiling, so the emails for deleting an
// account or taking its key still go out on a day sign-ins used it up.
const SIGN_IN_SHARE = 0.9;
const RETENTION_MS = DAY;
const SENSITIVE_WINDOW_MS = 7 * DAY;
const MAX_WRONG_PER_WEEK = 15;
// Each member's address gets this many codes a day beyond the shared daily
// ceiling, so a few addresses (members' or made up) using it up can't stop
// everyone else signing in. At most this many extra in all, so pretix's
// share of the email provider's daily limit stays its own.
const MEMBER_CODES_PAST_CEILING = 2;
const MAX_PAST_CEILING = 20;

const REVIEW_CODE_RE = /^\d{6}$/;
if (config.reviewLogin.email && !REVIEW_CODE_RE.test(config.reviewLogin.code)) {
    console.warn('[EmailCode] REVIEW_LOGIN_EMAIL is set but REVIEW_LOGIN_CODE is not 6 digits; review sign-in is off');
}

// ─── Hashing ──────────────────────────────────────────────────────────────────

// One key per use, derived from JWT_SECRET. Without the secret, a copy of the
// table can't be brute-forced offline (6 digits is only a million guesses),
// and the hashed addresses can't be matched against a list of emails.
function hmac(label: string, value: string): string {
    const key = crypto.createHash('sha256').update(`bies-email-code:${label}:${config.jwtSecret}`).digest();
    return crypto.createHmac('sha256', key).update(value).digest('hex');
}

export function normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
}

function hashCode(purpose: EmailCodePurpose, emailHash: string, code: string, binding?: string): string {
    return hmac('code', `${purpose}:${emailHash}:${code}` + (binding ? ':' + binding : ''));
}

export function isReviewAddress(email: string): boolean {
    return (
        process.env.BIES_MEMBER_TEST !== '1' && !!config.reviewLogin.email &&
        REVIEW_CODE_RE.test(config.reviewLogin.code) &&
        email === config.reviewLogin.email
    );
}

/**
 * Milliseconds until another code for `purpose` may go to this address (0 =
 * now), given its codes from the last day, oldest first.
 */
function waitForAddressLimits(
    sent: { at: number; purpose: string }[],
    purpose: EmailCodePurpose,
    now: number,
    review = false,
): number {
    let wait = 0;
    for (const { windowMs, max, samePurposeOnly } of PER_EMAIL_LIMITS) {
        // App Review's address gets no email, so no wait between codes: its
        // reviewers sign out and in again at once. The hourly and daily
        // limits still hold, since its code doesn't change.
        if (review && samePurposeOnly) continue;
        const inWindow = sent
            .filter((s) => s.at > now - windowMs && (!samePurposeOnly || s.purpose === purpose))
            .map((s) => s.at);
        if (inWindow.length >= max) {
            // A slot frees up when the oldest send that still counts ages out.
            wait = Math.max(wait, inWindow[inWindow.length - max] + windowMs - now);
        }
    }
    return wait;
}

// ─── Email content ────────────────────────────────────────────────────────────

// Only the code goes into the email, never anything the requester typed, so
// the sign-in form can't be used to send other text from the BIES address.
type CodeCopy = { subject: string; intro: string; body: string };

const COPY: Record<EmailCodePurpose, Record<EmailLang, CodeCopy>> = {
    login: {
        en: {
            subject: 'Your BIES sign-in code',
            intro: 'Your code to sign in to BIES:',
            body: "It expires in 10 minutes. BIES will never ask you for this code. If you didn't request it, ignore this email: nobody can sign in without it.",
        },
        es: {
            subject: 'Su código para iniciar sesión en BIES',
            intro: 'Su código para iniciar sesión en BIES:',
            body: 'Vence en 10 minutos. BIES nunca le pedirá este código. Si usted no lo solicitó, ignore este correo: nadie puede entrar sin el código.',
        },
    },
    remote_login: {
        en: { subject: 'Your code to sign in to another app', intro: 'Your code to approve a Nostr sign-in from BIES:',
            body: 'Enter this code only in BIES, after checking the requesting app. It expires in 10 minutes.' },
        es: { subject: 'Su código para entrar en otra aplicación', intro: 'Su código para aprobar un inicio de sesión Nostr desde BIES:',
            body: 'Introduzca este código solo en BIES después de revisar la aplicación solicitante. Vence en 10 minutos.' },
    },
    delete_account: {
        en: {
            subject: 'Your code to delete your BIES account',
            intro: 'Your code to delete your BIES account:',
            body: "It expires in 10 minutes. Entering it deletes your account for good. BIES will never ask you for this code. If you didn't ask to delete your account, ignore this email: nothing happens without the code.",
        },
        es: {
            subject: 'Su código para eliminar su cuenta de BIES',
            intro: 'Su código para eliminar su cuenta de BIES:',
            body: 'Vence en 10 minutos. Al ingresarlo, su cuenta se elimina para siempre. BIES nunca le pedirá este código. Si usted no pidió eliminar su cuenta, ignore este correo: no pasa nada sin el código.',
        },
    },
    export_key: {
        en: {
            subject: 'Your code to take your Nostr key',
            intro: 'Your code to take your Nostr key from BIES:',
            body: "It expires in 10 minutes. Entering it shows your secret key. BIES will never ask you for this code. If you didn't ask for your key, ignore this email: nothing happens without the code.",
        },
        es: {
            subject: 'Su código para llevarse su clave de Nostr',
            intro: 'Su código para llevarse su clave de Nostr de BIES:',
            body: 'Vence en 10 minutos. Al ingresarlo, se muestra su clave secreta. BIES nunca le pedirá este código. Si usted no pidió su clave, ignore este correo: no pasa nada sin el código.',
        },
    },
};

export function renderCodeEmail(
    to: string,
    code: string,
    lang: EmailLang = 'en',
    purpose: EmailCodePurpose = 'login',
): OutgoingEmail {
    const copy = COPY[purpose] ?? COPY.login;
    const t = copy[lang] ?? copy.en;
    return {
        to,
        subject: `${t.subject}: ${code}`,
        text: `${t.intro}\n\n${code}\n\n${t.body}\n\nBuild in El Salvador\nhttps://buildinelsalvador.com\n`,
        html: `<!doctype html>
<html lang="${lang}"><body style="margin:0;padding:24px;background:#ffffff;color:#1a1a1a;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<p style="margin:0 0 16px;font-size:16px;">${t.intro}</p>
<p style="margin:0 0 16px;font-size:32px;font-weight:700;letter-spacing:6px;font-family:Menlo,Consolas,monospace;">${code}</p>
<p style="margin:0 0 24px;font-size:14px;line-height:1.5;color:#444444;">${t.body}</p>
<p style="margin:0;font-size:13px;color:#777777;">Build in El Salvador · <a href="https://buildinelsalvador.com" style="color:#121E5A;">buildinelsalvador.com</a></p>
</body></html>`,
    };
}

// ─── Issue ────────────────────────────────────────────────────────────────────

export type IssueResult =
    | { ok: true }
    | { ok: false; reason: 'rate_limited' | 'busy'; retryAfterSeconds: number }
    | { ok: false; reason: 'send_failed' };

// Checking the limits and reserving a row happen as one step: otherwise
// parallel requests all pass the limits before any of them has inserted its
// row. The server runs as a single process (SQLite), so an in-process queue
// is enough.
let reserveQueue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
    const run = reserveQueue.then(task, task);
    reserveQueue = run.catch(() => undefined);
    return run;
}

// A reserved code expires at the epoch, so it can't be verified until its
// email has gone out: nobody can guess at it while the send is in flight,
// and a failed send leaves nothing usable behind.
const NOT_YET_SENT = new Date(0);

type Reservation =
    | { ok: true; id: string; createdAt: Date }
    | { ok: false; reason: 'rate_limited' | 'busy'; retryAfterSeconds: number }
    // New addresses' share of the daily ceiling is used up (issueEmailCode):
    // a row was written as for any code, but nothing will be sent.
    | { ok: false; reason: 'quiet'; id: string; createdAt: Date };

async function reserveCode(
    emailHash: string,
    purpose: EmailCodePurpose,
    codeHash: string,
    ipHash: string | null,
    review: boolean,
    newAddress: boolean,
): Promise<Reservation> {
    const now = Date.now();
    // Sign-in codes go after a day; the ones that delete an account or show
    // its key are kept a week, for the weekly count of wrong tries below.
    await prisma.emailCode.deleteMany({
        where: {
            OR: [
                { purpose: 'login', createdAt: { lt: new Date(now - RETENTION_MS) } },
                { createdAt: { lt: new Date(now - SENSITIVE_WINDOW_MS) } },
            ],
        },
    });

    // Deleting the account or taking the key: after this many wrong tries in
    // a week, no more of those codes for the address until the week is out.
    // (Not sign-in: anyone who knows an address could lock its member out.)
    if (purpose !== 'login') {
        const tried = await prisma.emailCode.findMany({
            where: { emailHash, purpose, createdAt: { gte: new Date(now - SENSITIVE_WINDOW_MS) } },
            select: { attempts: true, consumedAt: true, createdAt: true },
            orderBy: { createdAt: 'asc' },
        });
        // A code used up before its last try was entered right once; one that
        // reached its last try was burnt by wrong ones (or, rarely, right on it).
        const wrong = tried.reduce((sum, r) => sum + r.attempts - (r.consumedAt && r.attempts < MAX_ATTEMPTS ? 1 : 0), 0);
        if (wrong >= MAX_WRONG_PER_WEEK) {
            const frees = tried[0].createdAt.getTime() + SENSITIVE_WINDOW_MS - now;
            return { ok: false, reason: 'rate_limited', retryAfterSeconds: Math.max(60, Math.ceil(frees / 1000)) };
        }
    }

    // Per-address limits protect the inbox: the hourly and daily ones count
    // every purpose.
    const recent = await prisma.emailCode.findMany({
        where: { emailHash, createdAt: { gte: new Date(now - DAY) } },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true, purpose: true },
    });
    const wait = waitForAddressLimits(
        recent.map((r) => ({ at: r.createdAt.getTime(), purpose: r.purpose })),
        purpose,
        now,
        review,
    );
    if (wait > 0) {
        return { ok: false, reason: 'rate_limited', retryAfterSeconds: Math.ceil(wait / 1000) };
    }

    if (ipHash) {
        const [fromIpHour, fromIpDay] = await Promise.all([
            prisma.emailCode.count({ where: { ipHash, createdAt: { gte: new Date(now - HOUR) } } }),
            prisma.emailCode.count({ where: { ipHash, createdAt: { gte: new Date(now - DAY) } } }),
        ]);
        if (fromIpHour >= MAX_PER_IP_PER_HOUR || fromIpDay >= MAX_PER_IP_PER_DAY) {
            return { ok: false, reason: 'rate_limited', retryAfterSeconds: 15 * 60 };
        }
    }

    // The review address sends no email, so it doesn't count against the
    // daily total; App Review must still get in on a busy day.
    if (!review) {
        const sentToday = await prisma.emailCode.count({
            where: { quiet: false, createdAt: { gte: new Date(now - DAY) } },
        });
        const ceiling = purpose === 'login'
            ? Math.floor(config.email.maxCodesPerDay * SIGN_IN_SHARE)
            : config.email.maxCodesPerDay;
        const memberPastCeiling = !newAddress
            && recent.length < MEMBER_CODES_PAST_CEILING
            && sentToday < config.email.maxCodesPerDay + MAX_PAST_CEILING;
        if (sentToday >= ceiling && !memberPastCeiling) {
            console.error(`[EmailCode] Daily ceiling of ${config.email.maxCodesPerDay} codes reached; email is refusing new ${purpose} codes`);
            return { ok: false, reason: 'busy', retryAfterSeconds: 60 * 60 };
        }
        if (newAddress) {
            const newToday = await prisma.emailCode.count({
                where: { newAddress: true, quiet: false, createdAt: { gte: new Date(now - DAY) } },
            });
            if (newToday >= Math.floor(config.email.maxCodesPerDay * NEW_ADDRESS_SHARE)) {
                console.error('[EmailCode] The share of the daily ceiling for new addresses is used up; their codes are not sent today');
                // Written like any code (the limits count it, and verify
                // answers as for any wrong code), but nobody receives it.
                const row = await prisma.emailCode.create({
                    data: {
                        emailHash, purpose, codeHash, ipHash, newAddress, quiet: true,
                        expiresAt: new Date(now + CODE_TTL_SECONDS * 1000),
                    },
                    select: { id: true, createdAt: true },
                });
                return { ok: false, reason: 'quiet', id: row.id, createdAt: row.createdAt };
            }
        }
    }

    const row = await prisma.emailCode.create({
        data: { emailHash, purpose, codeHash, expiresAt: NOT_YET_SENT, ipHash, newAddress },
        select: { id: true, createdAt: true },
    });
    return { ok: true, id: row.id, createdAt: row.createdAt };
}

/**
 * Create a code for this address and email it. The response to the caller
 * must not depend on whether an account exists, so nothing here looks at
 * users.
 */
export async function issueEmailCode(
    email: string,
    purpose: EmailCodePurpose,
    opts: { ip?: string | null; lang?: EmailLang; binding?: string } = {},
): Promise<IssueResult> {
    const address = normalizeEmail(email);
    const emailHash = hmac('email', address);
    const ipHash = opts.ip ? hmac('ip', opts.ip) : null;
    const review = isReviewAddress(address);
    const code = review ? config.reviewLogin.code : crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');

    // Only to know which share of the daily ceiling this code uses: the
    // answer to the caller is the same either way (see 'quiet' below).
    // Deleting an account or taking its key is asked for by its signed-in
    // member, so those codes always use the members' share.
    const account = purpose === 'login'
        ? await prisma.user.findUnique({ where: { email: address }, select: { createdAt: true } })
        : null;
    const newAddress = purpose === 'login'
        && (!account || account.createdAt.getTime() > Date.now() - ESTABLISHED_AFTER_MS);
    const reserved = await oneAtATime(() =>
        reserveCode(emailHash, purpose, hashCode(purpose, emailHash, code, opts.binding), ipHash, review, newAddress));
    if (!reserved.ok && reserved.reason === 'quiet') {
        // New addresses' share is used up: answer as if it were sent (so the
        // answer never tells whether an address has an account), send nothing,
        // and take about as long as a send would. Earlier codes stop working,
        // as when one is sent.
        await new Promise((resolve) => setTimeout(resolve, 250 + crypto.randomInt(0, 400)));
        await prisma.emailCode.updateMany({
            where: { emailHash, purpose, consumedAt: null, createdAt: { lt: reserved.createdAt } },
            data: { consumedAt: new Date() },
        });
        alertAdminsOnce();
        return { ok: true };
    }
    if (!reserved.ok) return reserved;

    if (review) {
        console.log('[EmailCode] App Review address: fixed code issued, no email sent');
    } else {
        try {
            await sendEmail(renderCodeEmail(address, code, opts.lang, purpose), 'account-code');
        } catch (err) {
            console.error('[EmailCode] Send failed:', err instanceof Error ? err.message : err);
            // A failed send doesn't count against the limits, and the code
            // the person may already have keeps working.
            await prisma.emailCode.delete({ where: { id: reserved.id } }).catch(() => {});
            return { ok: false, reason: 'send_failed' };
        }
    }

    // Sent: the code works from now. Earlier codes for this address and
    // purpose stop working; any reserved after this one are left alone.
    await prisma.emailCode.update({
        where: { id: reserved.id },
        data: { expiresAt: new Date(Date.now() + CODE_TTL_SECONDS * 1000) },
    });
    await prisma.emailCode.updateMany({
        where: { emailHash, purpose, consumedAt: null, createdAt: { lt: reserved.createdAt } },
        data: { consumedAt: new Date() },
    });
    return { ok: true };
}

// The admins hear when new addresses stop getting codes, at most once a day:
// the members affected can't tell (the answer is the same for everyone).
let alertedAt = 0;
function alertAdminsOnce(): void {
    if (Date.now() - alertedAt < DAY) return;
    alertedAt = Date.now();
    // Detached, and never able to fail the request that set it off.
    Promise.resolve()
        .then(() => prisma.user.findMany({ where: { isAdmin: true, isBanned: false, deletedAt: null }, select: { id: true } }))
        .then((admins) => Promise.all(admins.map((a) => createNotification({
            userId: a.id,
            type: 'SYSTEM',
            title: 'Sign-up emails are paused for today',
            body: `New addresses have used their share of today's ${config.email.maxCodesPerDay} sign-in emails, so their codes aren't being sent. Raise EMAIL_CODES_MAX_PER_DAY (and the Resend plan) to let them in.`,
        }))))
        .catch((err) => console.error('[EmailCode] Admin alert failed:', err));
}

// ─── Verify ───────────────────────────────────────────────────────────────────

export type VerifyResult =
    | { ok: true; email: string }
    | { ok: false; reason: 'invalid'; attemptsLeft: number }
    | { ok: false; reason: 'expired' };

/**
 * Check a code. On success the code is used up and the normalized address is
 * returned. "expired" covers a missing, expired, used or exhausted code.
 */
export async function verifyEmailCode(
    email: string,
    purpose: EmailCodePurpose,
    code: string,
    binding?: string,
): Promise<VerifyResult> {
    const address = normalizeEmail(email);
    const emailHash = hmac('email', address);

    const row = await prisma.emailCode.findFirst({
        where: { emailHash, purpose, consumedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
    });
    if (!row) return { ok: false, reason: 'expired' };

    // Spend one try before comparing, atomically, so parallel guesses can't
    // get more than MAX_ATTEMPTS comparisons out of one code.
    const claimed = await prisma.emailCode.updateMany({
        where: { id: row.id, consumedAt: null, attempts: { lt: MAX_ATTEMPTS } },
        data: { attempts: { increment: 1 } },
    });
    if (claimed.count === 0) return { ok: false, reason: 'expired' };

    const expected = Buffer.from(row.codeHash, 'hex');
    const actual = Buffer.from(hashCode(purpose, emailHash, code, binding), 'hex');
    const matches = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

    if (!matches) {
        const attemptsLeft = Math.max(0, MAX_ATTEMPTS - (row.attempts + 1));
        if (attemptsLeft === 0) {
            await prisma.emailCode.updateMany({
                where: { id: row.id, consumedAt: null },
                data: { consumedAt: new Date() },
            });
        }
        return { ok: false, reason: 'invalid', attemptsLeft };
    }

    // Use it up. If two correct submissions race, only one gets through.
    const used = await prisma.emailCode.updateMany({
        where: { id: row.id, consumedAt: null },
        data: { consumedAt: new Date() },
    });
    if (used.count === 0) return { ok: false, reason: 'expired' };

    return { ok: true, email: address };
}
