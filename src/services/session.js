/**
 * The signed-in session on this device: a short-lived access token for API
 * calls, renewed with a refresh token before it runs out.
 *
 *  - Access token: lasts 15 minutes. Kept in localStorage ('bies_token') so
 *    every tab uses the newest one.
 *  - Refresh token, web: an httpOnly cookie the server sets. Scripts on the
 *    page never see it; the browser sends it to /api/auth only.
 *  - Refresh token, native app: returned in the response body and kept in
 *    the phone's Keychain or Keystore (secureStore.js), so the member stays
 *    signed in after closing the app.
 *
 * Each refresh replaces the refresh token. The server ends the session if an
 * old one is used again, which is how a stolen copy shows up.
 */

import { isNativePlatform } from '../utils/platform.js';
import { flushSecureWrites, secureGet, secureRead, secureRemove, secureSet } from './secureStore.js';

export const API_BASE = import.meta.env?.VITE_API_URL || '/api';

const ACCESS_KEY = 'bies_token';
const USER_KEY = 'bies_user';
const SKEW_KEY = 'bies_clock_skew';
const LOGOUT_PENDING = 'logoutPending'; // secureStore.js

/**
 * Refresh this long before the access token expires: a minute, or a quarter
 * of the token's life if that is shorter, so a short-lived token doesn't
 * trigger a refresh on every request.
 */
const REFRESH_MARGIN_SECONDS = 60;
const REFRESH_TIMEOUT_MS = 15_000;
const LOGOUT_TIMEOUT_MS = 5_000;

/** 401 reasons that mean the session is over, rather than "refresh first". */
const SESSION_OVER = new Set(['missing_token', 'invalid_token', 'session_ended', 'suspended', 'account_deleted']);

export const getAccessToken = () => localStorage.getItem(ACCESS_KEY);

// Bumped whenever this device signs out, so a refresh that was already in
// flight can't write its tokens back afterwards.
let generation = 0;

/** Which sign-in this is: it changes whenever this device signs out. */
export const sessionGeneration = () => generation;

/** Store what sign-in or a refresh returned. */
export function saveSession({ token, refreshToken }) {
    if (token) {
        const previous = getAccessToken();
        if (!previous || claims(previous).sid !== claims(token).sid) generation++;
        localStorage.setItem(ACCESS_KEY, token);
        // How far this device's clock is from the server's, from when the
        // token was issued, so expiry is judged on the server's time.
        const { iat } = claims(token);
        if (Number.isFinite(iat)) localStorage.setItem(SKEW_KEY, String(iat - Math.floor(Date.now() / 1000)));
    }
    if (refreshToken && isNativePlatform()) secureSet('refresh', refreshToken);
    if (token) refreshAhead();
}

export function clearSession() {
    generation++;
    clearTimeout(aheadTimer);
    aheadTimer = null;
    localStorage.removeItem(ACCESS_KEY);
    secureRemove('refresh');
    localStorage.removeItem(USER_KEY);
}

/**
 * Sign out locally and tell the app (AuthContext listens). `force` when the
 * server has just said this session is over: another tab may already have
 * cleared the shared storage, and this tab must still sign out.
 */
export function endSession({ force = false } = {}) {
    const hadSession = !!getAccessToken();
    clearSession();
    if (hadSession || force) window.dispatchEvent(new CustomEvent('bies:unauthorized'));
}

export const isSessionOver = (reason) => SESSION_OVER.has(reason);

function claims(token) {
    try {
        const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        return JSON.parse(atob(payload.padEnd(payload.length + ((4 - (payload.length % 4)) % 4), '=')));
    } catch {
        return {};
    }
}

/** The server's clock, as far as this device can tell. */
function serverNowSeconds() {
    const skew = Number(localStorage.getItem(SKEW_KEY));
    return Math.floor(Date.now() / 1000) + (Number.isFinite(skew) ? skew : 0);
}

/** Seconds until a JWT expires on the server's clock, or 0 if it can't be read. */
export function secondsLeft(token) {
    const { exp } = claims(token);
    return Number.isFinite(exp) ? Math.max(0, exp - serverNowSeconds()) : 0;
}

function refreshMargin(token) {
    const { exp, iat } = claims(token);
    const lifetime = Number.isFinite(exp) && Number.isFinite(iat) ? exp - iat : 0;
    return lifetime > 0 ? Math.min(REFRESH_MARGIN_SECONDS, lifetime / 4) : REFRESH_MARGIN_SECONDS;
}

/** Time to refresh: inside the margin before expiry, or already expired. */
export function needsRefresh(token) {
    return secondsLeft(token) <= refreshMargin(token);
}

/** Seconds until a token is due for a refresh (0: due now). */
export function secondsUntilRefresh(token) {
    return Math.max(0, secondsLeft(token) - refreshMargin(token));
}

// ─── Refreshing ahead (phone app) ─────────────────────────────────────────────

let aheadTimer = null;
const AHEAD_RETRY_MS = 60_000;

/**
 * In the phone app the access token is renewed before a tap needs it, so no
 * page waits for /auth/refresh: when it comes due (a timer, armed by each
 * token saved and by the first request after launch), and when the app comes
 * back to the screen, as timers don't run in the background. Not in a
 * browser: its tabs share one session, and all of them renewing at the same
 * moment would race each other.
 */
function refreshAhead() {
    clearTimeout(aheadTimer);
    aheadTimer = null;
    const token = getAccessToken();
    if (!token || !isNativePlatform()) return;
    const wait = secondsUntilRefresh(token);
    if (wait > 0) {
        aheadTimer = setTimeout(refreshAhead, Math.min(wait * 1000 + 1000, 2 ** 31 - 1));
    } else {
        // Saving the new token arms the next timer; null means signed out.
        refreshSession().catch(() => {
            aheadTimer = setTimeout(refreshAhead, AHEAD_RETRY_MS);
            aheadTimer?.unref?.();
        });
    }
    // Node (the tests) needn't stay up for it; a browser's timer is a number.
    aheadTimer?.unref?.();
}

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') refreshAhead();
    });
}

// ─── Refresh ──────────────────────────────────────────────────────────────────

let inFlight = null;
let refreshingGeneration;

/**
 * Get a new access token. One request at a time: callers that arrive while
 * one is running share its answer.
 *
 * Resolves to the new token, or to null when the session is over (it then
 * signs out). Rejects when the server couldn't be reached or didn't answer
 * in time, which leaves the session as it is.
 */
export function refreshSession() {
    if (!inFlight || refreshingGeneration !== generation) {
        refreshingGeneration = generation;
        const request = doRefresh().finally(() => { if (inFlight === request) inFlight = null; });
        inFlight = request;
    }
    return inFlight;
}

async function doRefresh() {
    const startedIn = generation;
    const stale = getAccessToken();
    const native = isNativePlatform();
    const refreshToken = native ? await secureRead('refresh') : undefined;
    if (startedIn !== generation) return null;
    if (native && !(await flushSecureWrites())) throw new Error('Device secure storage is temporarily unavailable');
    if (startedIn !== generation) return null;
    if (native && !refreshToken) {
        endSession();
        return null;
    }

    const options = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            // Only so the server's rate limit counts this per account.
            ...(stale ? { Authorization: `Bearer ${stale}` } : {}),
        },
        body: JSON.stringify(native ? { refreshToken } : {}),
    };
    // The phone app's own networking, as for every API call (nativeHttp.js).
    const res = native
        ? await (await import('./nativeHttp.js')).nativeFetch(`${API_BASE}/auth/refresh`, { ...options, timeoutMs: REFRESH_TIMEOUT_MS })
        : await fetch(`${API_BASE}/auth/refresh`, { ...options, signal: AbortSignal.timeout?.(REFRESH_TIMEOUT_MS) });

    if (startedIn !== generation) return null; // signed out meanwhile
    if (res.status === 401) {
        const { reason } = await res.json().catch(() => ({}));
        if (startedIn !== generation) return null;
        if (!isSessionOver(reason)) throw new Error('Session refresh was not confirmed');
        endSession({ force: true });
        return null;
    }
    if (!res.ok) throw new Error(`Session refresh failed (${res.status})`);

    const data = await res.json();
    if (startedIn !== generation) return null;
    saveSession(data);
    if (native) await flushSecureWrites();
    return startedIn === generation ? data.token : null;
}

/**
 * The access token to send now, refreshed first if it is about to expire.
 * Null when signed out. If the server can't be reached, returns the old token
 * and lets the request fail on its own.
 */
export async function freshAccessToken() {
    const token = getAccessToken();
    // The first request after launch arms the renewal ahead of time (phone app).
    if (token && !aheadTimer && !inFlight) refreshAhead();
    if (!token || !needsRefresh(token)) return token;
    try {
        return await refreshSession();
    } catch {
        return token;
    }
}

// ─── Logout ───────────────────────────────────────────────────────────────────

let logoutInFlight = null;

/**
 * Sign-in waits for a logout that is still being sent: on the web, its answer
 * clears the refresh cookie, and it must not land after the new one.
 */
export function waitForLogout() {
    return logoutInFlight ?? Promise.resolve();
}

/**
 * End this device's session on the server, then locally. Signing out here
 * works offline too: if the server couldn't be told, the next launch tells
 * it (retryPendingLogout), so a shared computer doesn't keep a live session.
 * `pushToken` is this phone's push registration, removed with the session.
 */
export function logoutSession({ pushToken = null } = {}) {
    const record = {
        token: getAccessToken(),
        refreshToken: isNativePlatform() ? secureGet('refresh') : null,
        pushToken,
    };
    // Queue the removal even if iOS has not finished reading the Keychain.
    // A subsequent sign-in queues its new credential after this removal.
    clearSession();

    logoutInFlight = (async () => {
        if (!(await tellServerLogout(record))) {
            // The record names the old session's own tokens, so a retry after
            // a new sign-in still ends the old one and leaves the new one.
            writePending([...readPending(), record].slice(-5));
        }
    })().finally(() => { logoutInFlight = null; });
    return logoutInFlight;
}

/** Finish logouts the server never heard about. Called at startup. */
export async function retryPendingLogout() {
    const pending = readPending();
    if (!pending.length) return;
    const failed = [];
    for (const record of pending) {
        if (!(await tellServerLogout(record))) failed.push(record);
    }
    writePending(failed);
}

function readPending() {
    try {
        const value = JSON.parse(secureGet(LOGOUT_PENDING) || '[]');
        return Array.isArray(value) ? value : [];
    } catch {
        return [];
    }
}

function writePending(records) {
    // In the Keychain in the phone app: the records hold live tokens.
    if (records.length) secureSet(LOGOUT_PENDING, JSON.stringify(records));
    else secureRemove(LOGOUT_PENDING);
}

/** True once the server has confirmed the logout. */
async function tellServerLogout({ token, refreshToken, pushToken }) {
    try {
        const res = await fetch(`${API_BASE}/auth/logout`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                ...(refreshToken ? { refreshToken } : {}),
                ...(pushToken ? { pushToken } : {}),
            }),
            signal: AbortSignal.timeout?.(LOGOUT_TIMEOUT_MS),
        });
        return res.ok;
    } catch {
        return false;
    }
}
