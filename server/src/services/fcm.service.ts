/**
 * FCM service: native push to Android phones through Firebase Cloud
 * Messaging's HTTP v1 API, beside APNs (apns.service.ts) for iPhones.
 *
 * FCM_SERVICE_ACCOUNT holds the Firebase project's service account key
 * (Firebase console → Project settings → Service accounts → Generate new
 * private key), as its JSON or as that JSON in base64. Unset, the server
 * logs one line at startup and every send is a no-op, as with APNs.
 *
 * The key signs a short assertion that Google trades for an access token
 * (an hour; reused until five minutes before it runs out).
 */

import jwt from 'jsonwebtoken';
import prisma from '../lib/prisma';
import { config } from '../config';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TIMEOUT_MS = 15_000;

/** The notification channel the app makes on Android (pushService.js): alerts that pop up. */
export const ANDROID_CHANNEL = 'bies_alerts';

type ServiceAccount = { projectId: string; clientEmail: string; privateKey: string };

let account: ServiceAccount | null = null;
let accessToken: { value: string; expiresAt: number } | null = null;
let fetching: Promise<string> | null = null;

/** A service account key, from its JSON or that JSON in base64; null when it isn't one. */
export function parseServiceAccount(raw: string): ServiceAccount | null {
    const text = raw.trim();
    if (!text) return null;
    let json: Record<string, unknown>;
    try {
        json = JSON.parse(text.startsWith('{') ? text : Buffer.from(text, 'base64').toString('utf8'));
    } catch {
        return null;
    }
    const { type, project_id: projectId, client_email: clientEmail, private_key: privateKey } = json ?? {};
    if (type !== 'service_account' || typeof projectId !== 'string' || typeof clientEmail !== 'string' || typeof privateKey !== 'string') return null;
    if (!projectId || !clientEmail || !privateKey.includes('PRIVATE KEY')) return null;
    return { projectId, clientEmail, privateKey: privateKey.replace(/\\n/g, '\n') };
}

function assertion(a: ServiceAccount): string {
    const now = Math.floor(Date.now() / 1000);
    return jwt.sign({ iss: a.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }, a.privateKey, { algorithm: 'RS256' });
}

/**
 * Set up FCM at startup. One log line either way; a key that isn't a
 * service account key, or can't sign, leaves Android push off rather than
 * stopping the server.
 */
export function initFcm(): void {
    account = null;
    accessToken = null;
    if (!config.fcm.serviceAccount) {
        console.log('[FCM] Not configured — Android push disabled');
        return;
    }
    const parsed = parseServiceAccount(config.fcm.serviceAccount);
    if (!parsed) {
        console.error('[FCM] FCM_SERVICE_ACCOUNT is not a Firebase service account key — Android push disabled');
        return;
    }
    try {
        assertion(parsed);
    } catch (error: any) {
        console.error('[FCM] The service account key cannot sign — Android push disabled:', error?.message || error);
        return;
    }
    account = parsed;
    console.log(`[FCM] Initialized (project ${parsed.projectId})`);
}

export function isFcmEnabled(): boolean {
    return account !== null;
}

/** Google's access token for sending, fetched once at a time and reused while it lasts. */
async function getAccessToken(): Promise<string> {
    if (accessToken && Date.now() < accessToken.expiresAt) return accessToken.value;
    if (!fetching) {
        const a = account!;
        fetching = (async () => {
            const res = await fetch(TOKEN_URL, {
                method: 'POST',
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: assertion(a) }),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            const json: any = await res.json().catch(() => ({}));
            if (!res.ok || typeof json.access_token !== 'string') throw new Error(`Google answered ${res.status}${json.error ? ' ' + json.error : ''}`);
            const lifetime = Math.max(60, (Number(json.expires_in) || 3600) - 300);
            accessToken = { value: json.access_token, expiresAt: Date.now() + lifetime * 1000 };
            return json.access_token as string;
        })().finally(() => { fetching = null; });
    }
    return fetching;
}

type SendResult = 'ok' | 'stale' | 'failed';

/** One message to one phone. Never throws. */
async function sendOne(token: string, message: Record<string, unknown>): Promise<SendResult> {
    try {
        const bearer = await getAccessToken();
        const res = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account!.projectId)}/messages:send`, {
            method: 'POST',
            headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
            body: JSON.stringify({ message: { token, ...message } }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.ok) return 'ok';
        const json: any = await res.json().catch(() => ({}));
        const code: string = json?.error?.details?.find?.((d: any) => d?.errorCode)?.errorCode || json?.error?.status || '';
        // Only signs that the phone's token is dead remove it: the app was
        // removed or the token replaced (UNREGISTERED), or it was never a
        // token. Anything else (a bad message, Google down, a wrong key)
        // must not wipe every member's phones.
        if (res.status === 404 || code === 'UNREGISTERED') return 'stale';
        if (code === 'INVALID_ARGUMENT' && /registration token/i.test(json?.error?.message || '')) return 'stale';
        if (res.status === 401) accessToken = null; // fetch a fresh one next time
        console.error(`[FCM] Push failed (${res.status} ${code}) for token ${token.slice(0, 12)}…`);
        return 'failed';
    } catch (error: any) {
        console.error('[FCM] Push failed:', error?.message || error);
        return 'failed';
    }
}

/**
 * A notification to each of a member's Android phones, which shows it on
 * the BIES alerts channel (it pops up) and opens `url` when tapped
 * (pushService.js). Removes phones whose token is dead. Returns how many
 * phones took it.
 */
export async function sendFcmToUser(userId: string, payload: {
    title: string;
    body: string;
    url?: string;
    data?: Record<string, unknown>;
}): Promise<number> {
    if (!isFcmEnabled()) return 0;

    // The member's push switch (Settings → Notifications), as for iPhones.
    const settings = await prisma.userSettings.findUnique({ where: { userId }, select: { pushNotifications: true } });
    if (settings && !settings.pushNotifications) return 0;

    // Android phones only: an iPhone's token means nothing to Google.
    const tokens = await prisma.deviceToken.findMany({ where: { userId, platform: 'android' } });
    if (tokens.length === 0) return 0;

    // FCM's data values must all be strings.
    const data: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...(payload.data || {}), ...(payload.url ? { url: payload.url } : {}) })) {
        if (value !== undefined && value !== null) data[key] = typeof value === 'string' ? value : JSON.stringify(value);
    }
    const message = {
        notification: { title: payload.title, body: payload.body },
        data,
        android: { priority: 'high', notification: { channel_id: ANDROID_CHANNEL, sound: 'default' } },
    };

    let sent = 0;
    const staleIds: string[] = [];
    await Promise.allSettled(tokens.map(async (t) => {
        const result = await sendOne(t.token, message);
        if (result === 'ok') sent++;
        else if (result === 'stale') staleIds.push(t.id);
    }));
    if (staleIds.length > 0) {
        await prisma.deviceToken.deleteMany({ where: { id: { in: staleIds } } });
        console.log(`[FCM] Cleaned up ${staleIds.length} stale device token(s) for user ${userId}`);
    }
    return sent;
}

/** For tests: forget the cached access token. */
export function resetFcmForTests(): void {
    accessToken = null;
    fetching = null;
}
