/**
 * Sign in with Apple, on the server.
 *
 * The app (ios/App/App/AppleSignInPlugin.swift) asks Apple to sign the member
 * in with the SHA-256 of a random nonce, then sends here Apple's identity
 * token, the one-time authorization code and the raw nonce. BIES:
 * - verifies the identity token (verifyIdentityToken): RS256, signed by one
 *   of Apple's keys (https://appleid.apple.com/auth/keys, cached, fetched
 *   again for a key id it doesn't know), issued by Apple, for one of the
 *   app's bundle IDs (APPLE_SIGNIN_CLIENT_IDS), issued in the last few
 *   minutes, and for that nonce. Each token is taken once;
 * - with the team's Sign in with Apple key configured (APPLE_TEAM_ID,
 *   APPLE_SIGNIN_KEY_ID, APPLE_SIGNIN_KEY_FILE or APPLE_SIGNIN_KEY), swaps
 *   the authorization code for a refresh token, kept encrypted, so that
 *   deleting the account revokes the app's access with Apple, as Apple
 *   requires (revokeAppleAccess). Without the key that step is skipped with
 *   a warning: sign-in and deletion still work.
 *
 * Which account an Apple ID signs in to is decided in auth.controller.ts.
 * Nothing here logs a token, a code or the Apple user id.
 */

import crypto, { type KeyObject } from 'crypto';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { decryptSecretAsync, encryptSecret } from './crypto.service';

export const APPLE_ISSUER = 'https://appleid.apple.com';
const KEYS_URL = `${APPLE_ISSUER}/auth/keys`;
const TOKEN_URL = `${APPLE_ISSUER}/auth/token`;
const REVOKE_URL = `${APPLE_ISSUER}/auth/revoke`;

// Clocks differ a little between Apple, the phone and this server.
const LEEWAY_SECONDS = 60;
// The app sends the token the moment Apple hands it over: an older one was
// kept somewhere, and isn't taken.
const MAX_TOKEN_AGE_SECONDS = 10 * 60;
const HTTP_TIMEOUT_MS = 10_000;

/** Apple's address for members who hide theirs ("Hide My Email"). */
const PRIVATE_RELAY_DOMAIN = 'privaterelay.appleid.com';

export function isPrivateRelayEmail(email: string | null | undefined): boolean {
    return !!email && email.trim().toLowerCase().endsWith(`@${PRIVATE_RELAY_DOMAIN}`);
}

/** Whether Sign in with Apple is on: the app's bundle IDs are configured. */
export function appleSignInEnabled(): boolean {
    return config.apple.clientIds.length > 0;
}

/** SHA-256 in hex: what the app puts in Apple's request in place of the nonce. */
export function sha256Hex(text: string): string {
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function sameText(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ─── Apple's signing keys ─────────────────────────────────────────────────────

// Kept a day. A key id not among them fetches the set again (Apple rotates
// keys), at most a few times a minute, so made-up key ids can't flood Apple.
const KEYS_TTL_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_KID_FETCHES_PER_MINUTE = 5;

let appleKeys = new Map<string, KeyObject>();
let keysFetchedAt = 0;
let keysLoading: Promise<void> | null = null;
let unknownKidFetches: number[] = [];

function loadKeys(): Promise<void> {
    keysLoading ??= (async () => {
        try {
            const res = await fetch(KEYS_URL, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const body = (await res.json()) as { keys?: unknown };
            const next = new Map<string, KeyObject>();
            for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
                if (!jwk || typeof jwk !== 'object') continue;
                const { kty, kid, use, alg, n, e } = jwk as Record<string, unknown>;
                if (kty !== 'RSA' || typeof kid !== 'string' || typeof n !== 'string' || typeof e !== 'string') continue;
                if ((use !== undefined && use !== 'sig') || (alg !== undefined && alg !== 'RS256')) continue;
                try {
                    next.set(kid, crypto.createPublicKey({ key: { kty: 'RSA', n, e }, format: 'jwk' }));
                } catch { /* not a usable key */ }
            }
            if (next.size === 0) throw new Error('no usable keys');
            appleKeys = next;
            keysFetchedAt = Date.now();
        } finally {
            keysLoading = null;
        }
    })();
    return keysLoading;
}

async function appleKey(kid: string): Promise<KeyObject | null> {
    const now = Date.now();
    let fetchNow = now - keysFetchedAt > KEYS_TTL_MS;
    if (!fetchNow && !appleKeys.has(kid)) {
        unknownKidFetches = unknownKidFetches.filter((at) => now - at < 60_000);
        if (unknownKidFetches.length < UNKNOWN_KID_FETCHES_PER_MINUTE) {
            unknownKidFetches.push(now);
            fetchNow = true;
        }
    }
    if (fetchNow) {
        try {
            await loadKeys();
        } catch (err) {
            console.warn("[Apple] Could not fetch Apple's sign-in keys:", errorText(err));
        }
    }
    return appleKeys.get(kid) ?? null;
}

// ─── Identity tokens ──────────────────────────────────────────────────────────

export interface AppleIdentity {
    /** Apple's stable id for this person and this developer team. Never leaves the server. */
    sub: string;
    /** The bundle ID the token was made for (its `aud`). */
    clientId: string;
    /** As Apple gave it: real, or a private relay address. Only on the first sign-in, sometimes. */
    email: string | null;
    emailVerified: boolean;
    privateRelay: boolean;
}

// Tokens already taken, by hash, until they would be too old anyway.
const usedTokens = new Map<string, number>();
const MAX_USED_TOKENS = 50_000;

function takeToken(token: string, keepUntil: number): boolean {
    const now = Date.now();
    if (usedTokens.size >= MAX_USED_TOKENS) {
        for (const [hash, until] of usedTokens) if (until <= now) usedTokens.delete(hash);
        // Still full: the oldest go (they are in insertion order).
        while (usedTokens.size >= MAX_USED_TOKENS) usedTokens.delete(usedTokens.keys().next().value as string);
    }
    const hash = sha256Hex(token);
    const until = usedTokens.get(hash);
    if (until !== undefined && until > now) return false;
    usedTokens.set(hash, keepUntil);
    return true;
}

const yes = (value: unknown) => value === true || value === 'true';

/**
 * The person an Apple identity token signs in, or null if it isn't a valid,
 * fresh token from Apple, for this app, made with this nonce (`nonceHash`:
 * the SHA-256 hex the app sent Apple), and not taken before. Why it failed
 * isn't said: every failure is the same to the caller.
 */
export async function verifyIdentityToken(token: unknown, nonceHash: string): Promise<AppleIdentity | null> {
    const clientIds = config.apple.clientIds;
    if (!clientIds.length || typeof token !== 'string' || token.length > 8192) return null;

    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || typeof decoded.payload !== 'object' || decoded.payload === null) return null;
    const { alg, kid } = decoded.header;
    if (alg !== 'RS256' || typeof kid !== 'string' || !kid) return null;
    const key = await appleKey(kid);
    if (!key) return null;

    let claims: jwt.JwtPayload;
    try {
        claims = jwt.verify(token, key, {
            algorithms: ['RS256'],
            issuer: APPLE_ISSUER,
            audience: clientIds as [string, ...string[]],
            clockTolerance: LEEWAY_SECONDS,
        }) as jwt.JwtPayload;
    } catch {
        return null;
    }

    const now = Math.floor(Date.now() / 1000);
    // jsonwebtoken checks `exp` only when present, and `iat` not at all here.
    if (typeof claims.exp !== 'number' || typeof claims.iat !== 'number') return null;
    if (claims.iat > now + LEEWAY_SECONDS || now - claims.iat > MAX_TOKEN_AGE_SECONDS + LEEWAY_SECONDS) return null;
    if (typeof claims.aud !== 'string' || !clientIds.includes(claims.aud)) return null;
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) return null;
    if (typeof claims.nonce !== 'string' || !sameText(claims.nonce, nonceHash)) return null;

    if (!takeToken(token, (Math.max(claims.exp, claims.iat + MAX_TOKEN_AGE_SECONDS) + LEEWAY_SECONDS) * 1000)) return null;

    const email = typeof claims.email === 'string' && claims.email.length <= 254 ? claims.email.trim().toLowerCase() : null;
    return {
        sub: claims.sub,
        clientId: claims.aud,
        email,
        emailVerified: !!email && yes(claims.email_verified),
        privateRelay: isPrivateRelayEmail(email) || yes(claims.is_private_email),
    };
}

// ─── Refresh tokens, and revoking them ────────────────────────────────────────

// The key as last read, and the settings it was read with.
let signing: { settings: string; pem: string | null } | null = null;
let warnedUnconfigured = false;

/** The team's Sign in with Apple key (.p8), or null when not configured or unreadable. */
function signingKey(): string | null {
    const { teamId, keyId, keyFile, key } = config.apple;
    const settings = JSON.stringify([teamId, keyId, keyFile, key]);
    if (signing?.settings === settings) return signing.pem;
    signing = { settings, pem: null };
    if (!teamId || !keyId || (!keyFile && !key)) return null;
    try {
        const pem = keyFile ? fs.readFileSync(keyFile, 'utf8') : key;
        crypto.createPrivateKey(pem); // a key, not a typo
        signing.pem = pem;
    } catch (err) {
        console.error('[Apple] The Sign in with Apple key could not be read:', errorText(err));
    }
    return signing.pem;
}

/** Whether BIES can swap codes for tokens and revoke them (the team's key is set). */
export function appleRevocationConfigured(): boolean {
    return signingKey() !== null;
}

function warnUnconfigured(what: string): void {
    console.warn(`[Apple] ${what}: APPLE_TEAM_ID, APPLE_SIGNIN_KEY_ID and APPLE_SIGNIN_KEY_FILE (or APPLE_SIGNIN_KEY) are not all set.`);
}

/** The client secret Apple's token endpoints take: an ES256 JWT signed with the team's key. */
function clientSecret(clientId: string, pem: string): string {
    const now = Math.floor(Date.now() / 1000);
    return jwt.sign(
        { iss: config.apple.teamId, iat: now, exp: now + 5 * 60, aud: APPLE_ISSUER, sub: clientId },
        pem,
        { algorithm: 'ES256', keyid: config.apple.keyId },
    );
}

async function postForm(url: string, form: Record<string, string>): Promise<Response> {
    return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
}

/** Swap a one-time authorization code for Apple's tokens. Null if that fails. */
async function exchangeCode(clientId: string, code: string, pem: string): Promise<{ refreshToken?: string; accessToken?: string } | null> {
    try {
        const res = await postForm(TOKEN_URL, {
            client_id: clientId,
            client_secret: clientSecret(clientId, pem),
            code,
            grant_type: 'authorization_code',
        });
        if (!res.ok) {
            // Apple's error is a short word (invalid_grant, invalid_client), never a token.
            const reason = await res.json().then((b: { error?: unknown }) => String(b?.error ?? '')).catch(() => '');
            console.warn(`[Apple] Code exchange refused: HTTP ${res.status} ${reason.slice(0, 40)}`);
            return null;
        }
        const body = (await res.json()) as { refresh_token?: unknown; access_token?: unknown };
        return {
            refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
            accessToken: typeof body.access_token === 'string' ? body.access_token : undefined,
        };
    } catch (err) {
        console.warn('[Apple] Code exchange failed:', errorText(err));
        return null;
    }
}

async function revokeToken(clientId: string, token: string, hint: 'refresh_token' | 'access_token', pem: string): Promise<boolean> {
    try {
        const res = await postForm(REVOKE_URL, {
            client_id: clientId,
            client_secret: clientSecret(clientId, pem),
            token,
            token_type_hint: hint,
        });
        if (!res.ok) console.warn(`[Apple] Token revocation refused: HTTP ${res.status}`);
        return res.ok;
    } catch (err) {
        console.warn('[Apple] Token revocation failed:', errorText(err));
        return false;
    }
}

/**
 * At sign-in: swap the authorization code for a refresh token, sealed for
 * the users table (appleRefreshToken), so deleting the account can revoke
 * it. Null when not configured or Apple refused; sign-in goes on regardless.
 */
export async function keepRefreshToken(clientId: string, authorizationCode: string): Promise<string | null> {
    const pem = signingKey();
    if (!pem) {
        if (!warnedUnconfigured) warnUnconfigured('Not keeping Apple refresh tokens, so deleting an account cannot revoke Sign in with Apple');
        warnedUnconfigured = true;
        return null;
    }
    const tokens = await exchangeCode(clientId, authorizationCode, pem);
    if (!tokens?.refreshToken) return null;
    return encryptSecret(JSON.stringify({ clientId, refreshToken: tokens.refreshToken }));
}

/**
 * For a deleted account: revoke the app's access with Apple, with the
 * refresh token kept at sign-in or, failing that, by swapping a fresh
 * authorization code (the one the member confirmed the deletion with).
 * Never throws; true if Apple took a revocation.
 */
export async function revokeAppleAccess(
    { sealed, fresh }: { sealed?: string | null; fresh?: { clientId: string; authorizationCode: string } | null },
): Promise<boolean> {
    const pem = signingKey();
    if (!pem) {
        warnUnconfigured('Deleted an account without revoking Sign in with Apple');
        return false;
    }
    if (sealed) {
        try {
            const kept = JSON.parse(await decryptSecretAsync(sealed)) as { clientId?: unknown; refreshToken?: unknown };
            if (typeof kept.clientId === 'string' && typeof kept.refreshToken === 'string'
                && await revokeToken(kept.clientId, kept.refreshToken, 'refresh_token', pem)) return true;
        } catch (err) {
            console.warn('[Apple] The kept refresh token could not be read:', errorText(err));
        }
    }
    if (fresh?.authorizationCode) {
        const tokens = await exchangeCode(fresh.clientId, fresh.authorizationCode, pem);
        if (tokens?.refreshToken) return revokeToken(fresh.clientId, tokens.refreshToken, 'refresh_token', pem);
        if (tokens?.accessToken) return revokeToken(fresh.clientId, tokens.accessToken, 'access_token', pem);
    }
    console.warn('[Apple] Deleted an account without revoking Sign in with Apple: no token to revoke');
    return false;
}
