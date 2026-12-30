import { WebSocketServer, WebSocket } from 'ws';
import crypto from 'crypto';
import fs from 'fs';
import { verifyEvent } from 'nostr-tools/pure';
import path from 'path';
import { refusal } from './noteFilter.js';
import { createWriteRules } from './writeRules.js';

// ─── Configuration ───────────────────────────────────────────────────────────
const LISTEN_PORT    = parseInt(process.env.PROXY_PORT || '7778', 10);
const UPSTREAM_URL   = process.env.UPSTREAM_RELAY || 'ws://bies-relay:7777';
const WHITELIST_PATH = process.env.WHITELIST_PATH || '/app/data/whitelist.txt';
const RELAY_URL      = process.env.RELAY_URL || 'wss://relay.buildinelsalvador.com';
// Other addresses the relay is reached at, comma-separated: the app and the website use this one.
const RELAY_URLS     = process.env.RELAY_URLS || 'wss://app.buildinelsalvador.com/relay';
const AUTH_TIMEOUT   = parseInt(process.env.AUTH_TIMEOUT_MS || '30000', 10);
// The largest message a client may send (an event or a REQ), and how many it
// may send before signing in; past either, the connection closes.
const MAX_PAYLOAD    = 512 * 1024;
const MAX_PENDING    = 50;
// And how much, in all, before signing in.
const MAX_PENDING_BYTES = 256 * 1024;
// Messages a signed-in connection may send at once, and how many a second after that.
const MSG_BURST      = 200;
const MSG_PER_SEC    = 20;
// Connections not yet signed in, per address at once: enough for a room on
// one venue Wi-Fi opening the app together, not for one machine opening
// thousands to hold memory.
const MAX_UNAUTHED_PER_IP = parseInt(process.env.MAX_UNAUTHED_PER_IP || '40', 10);
// How often open connections are checked against the whitelist, so a
// member who is suspended or deletes their account stops reading.
const RECHECK_MS     = parseInt(process.env.RECHECK_MS || '60000', 10);
// Posts moderators removed, beside the whitelist (writeRules.js).
const REMOVED_PATH   = process.env.REMOVED_PATH || path.join(path.dirname(WHITELIST_PATH), 'removed.txt');
const writeRules = createWriteRules({ removedPath: REMOVED_PATH });
setInterval(() => writeRules.prune(), 60 * 60 * 1000).unref();

// ─── Whitelist check ─────────────────────────────────────────────────────────
// Cached on file mtime — re-reading and re-splitting the file on every auth
// and every 60s recheck is a cheap disk-DoS amplifier as the list grows.
let whitelistCache = { mtimeMs: -1, set: new Set() };
function isWhitelisted(pubkey) {
    try {
        const stat = fs.statSync(WHITELIST_PATH);
        if (stat.mtimeMs !== whitelistCache.mtimeMs) {
            whitelistCache = {
                mtimeMs: stat.mtimeMs,
                set: new Set(fs.readFileSync(WHITELIST_PATH, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)),
            };
        }
        return whitelistCache.set.has(pubkey);
    } catch (err) {
        console.error('[Proxy] Whitelist read error:', err.message);
        return false;
    }
}

// ─── The relay URLs clients may sign ─────────────────────────────────────────
// From the settings, never from the request's Host or X-Forwarded-Proto. nginx
// serves the relay at /relay, so an address given without a path counts with
// that one too. In local dev, set RELAY_URL to the address the client connects to.
const trimSlashes = (url) => url.trim().replace(/\/+$/, '');
const ACCEPTED_RELAY_URLS = new Set([RELAY_URL, ...RELAY_URLS.split(',')].map(trimSlashes).filter(Boolean)
    .flatMap((url) => (/^wss?:\/\/[^/]+$/.test(url) ? [url, `${url}/relay`] : [url])));

// ─── NIP-42 AUTH verification ────────────────────────────────────────────────
function verifyAuthEvent(event, challenge) {
    // A well-formed event first.
    if (!event || typeof event !== 'object' || Array.isArray(event)) return 'invalid event';
    if (typeof event.pubkey !== 'string' || !Array.isArray(event.tags)
        || !event.tags.every((t) => Array.isArray(t) && t.every((v) => typeof v === 'string'))) {
        return 'invalid event';
    }

    // Must be kind 22242
    if (event.kind !== 22242) return 'invalid event kind';

    // Verify signature
    let valid = false;
    try { valid = verifyEvent(event); } catch { valid = false; }
    if (!valid) return 'invalid signature';

    // Check challenge tag
    const challengeTag = event.tags.find(t => t[0] === 'challenge');
    if (!challengeTag || challengeTag[1] !== challenge) return 'challenge mismatch';

    // Check relay tag, whatever its trailing slashes
    const relayTag = event.tags.find(t => t[0] === 'relay');
    if (!relayTag?.[1] || !ACCEPTED_RELAY_URLS.has(trimSlashes(relayTag[1]))) return 'relay URL mismatch';

    // Check created_at is within 10 minutes
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - event.created_at) > 600) return 'timestamp too far off';

    // Check pubkey is whitelisted
    if (!isWhitelisted(event.pubkey)) return 'pubkey not whitelisted';

    return null; // success
}

// ─── NIP-01 REQ normalisation ────────────────────────────────────────────────
// nostr-tools v2 sometimes sends filters wrapped in an extra array:
//   ["REQ","sub:1",[{"kinds":[1,6],"limit":50}]]
// NIP-01 requires each filter as a separate element:
//   ["REQ","sub:1",{"kinds":[1,6],"limit":50}]
// Normalise before forwarding so strfry accepts the request.
function normalizeMessage(text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return text; }
    if (!Array.isArray(msg) || msg[0] !== 'REQ' || msg.length < 3) return text;

    let changed = false;
    const normalized = [msg[0], msg[1]];
    for (let i = 2; i < msg.length; i++) {
        if (Array.isArray(msg[i])) {
            // Spread the nested filter array
            normalized.push(...msg[i]);
            changed = true;
        } else {
            normalized.push(msg[i]);
        }
    }
    return changed ? JSON.stringify(normalized) : text;
}

// ─── Who is connecting ───────────────────────────────────────────────────────
// Behind two nginx (the server's, then the app's), the visitor's address is
// the second from the right in X-Forwarded-For, as the API's TRUST_PROXY=2
// reads it; entries further left are whatever the visitor sent.
function clientIp(req) {
    const chain = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    return chain.length >= 2 ? chain[chain.length - 2] : (req.socket?.remoteAddress || 'unknown');
}

const unauthedByIp = new Map();
function countUnauthed(ip, change) {
    const next = (unauthedByIp.get(ip) || 0) + change;
    if (next > 0) unauthedByIp.set(ip, next); else unauthedByIp.delete(ip);
}

// ─── WebSocket proxy server ──────────────────────────────────────────────────
const wss = new WebSocketServer({ port: LISTEN_PORT, maxPayload: MAX_PAYLOAD });

// Signed-in connections and their pubkeys, for the whitelist recheck.
const authedSockets = new Map();
setInterval(() => {
    for (const [clientWs, pubkey] of authedSockets) {
        if (!isWhitelisted(pubkey)) {
            console.log(`[Proxy] No longer whitelisted, closing: ${pubkey.substring(0, 8)}...`);
            clientWs.close(4003, 'no longer a member');
        }
    }
}, RECHECK_MS).unref();

console.log(`[Proxy] NIP-42 auth proxy listening on :${LISTEN_PORT}`);
console.log(`[Proxy] Upstream relay: ${UPSTREAM_URL}`);
console.log(`[Proxy] Relay URLs for auth: ${[...ACCEPTED_RELAY_URLS].join(', ')}`);

wss.on('connection', (clientWs, req) => {
    const ip = clientIp(req);
    if ((unauthedByIp.get(ip) || 0) >= MAX_UNAUTHED_PER_IP) {
        clientWs.close(1013, 'too many connections');
        return;
    }
    countUnauthed(ip, 1);
    let counted = true;
    const uncount = () => { if (counted) { counted = false; countUnauthed(ip, -1); } };
    clientWs.on('close', uncount);
    let pendingBytes = 0;

    let authenticated = false;
    let upstream = null;
    let authTimer = null;
    const pendingMessages = [];      // Buffer client messages before auth completes
    const pendingUpstream = [];      // Buffer upstream messages before auth completes

    // Generate random challenge
    const challenge = crypto.randomBytes(32).toString('hex');

    // Open upstream connection to strfry
    upstream = new WebSocket(UPSTREAM_URL);

    upstream.on('error', (err) => {
        console.error('[Proxy] Upstream error:', err.message);
        clientWs.close(1011, 'upstream error');
    });

    upstream.on('close', () => {
        clientWs.close();
    });

    upstream.on('open', () => {
        // Send NIP-42 AUTH challenge to client
        clientWs.send(JSON.stringify(['AUTH', challenge]));
    });

    upstream.on('message', (data, isBinary) => {
        // Convert Buffers to strings so the browser receives text frames
        // (nostr-tools expects JSON text, not binary).
        const payload = isBinary ? data : data.toString();
        if (authenticated && clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(payload);
        } else if (!authenticated && pendingUpstream.length < MAX_PENDING && payload.length <= MAX_PENDING_BYTES) {
            // Buffer upstream responses so they aren't lost during auth
            pendingUpstream.push(payload);
        }
    });

    // Set auth timeout
    authTimer = setTimeout(() => {
        if (!authenticated) {
            clientWs.send(JSON.stringify([
                'NOTICE',
                'auth-required: authentication timeout',
            ]));
            clientWs.close(4001, 'auth timeout');
            if (upstream && upstream.readyState === WebSocket.OPEN) {
                upstream.close();
            }
        }
    }, AUTH_TIMEOUT);

    // A client message on to the relay, unless it's a post, reply or
    // marketplace listing with words the community rules don't allow
    // (noteFilter.js): that is
    // answered OK false, as the relay itself refuses an event, and goes no
    // further.
    function forward(text, msg) {
        const refused = refusal(msg) || writeRules.refusal(msg, authedSockets.get(clientWs), text.length);
        if (refused) {
            if (clientWs.readyState === WebSocket.OPEN) clientWs.send(JSON.stringify(refused));
            return;
        }
        if (upstream && upstream.readyState === WebSocket.OPEN) {
            upstream.send(normalizeMessage(text));
        }
    }

    // Flush buffered messages after successful auth
    function flushPending() {
        // Send buffered client messages to upstream
        while (pendingMessages.length > 0) {
            const buffered = pendingMessages.shift();
            const str = typeof buffered !== 'string' ? buffered.toString() : buffered;
            let msg = null;
            try { msg = JSON.parse(str); } catch { /* forwarded as it came */ }
            forward(str, msg);
        }
        // Send buffered upstream responses to client
        while (pendingUpstream.length > 0) {
            const buffered = pendingUpstream.shift();
            if (clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(buffered);
            }
        }
    }

    clientWs.on('message', (data) => {
        // An error in one connection closes that connection only.
        try {
            handleMessage(data);
        } catch (err) {
            console.error('[Proxy] Message error:', err.message);
            clientWs.close(1011, 'error');
        }
    });

    // Per-connection send rate, so one member can't flood the relay: opening
    // the Feed sends many messages at once, which a full allowance covers; a
    // client that keeps sending faster than it refills is cut off.
    let allowance = MSG_BURST;
    let refilledAt = Date.now();

    function handleMessage(data) {
        // Ensure we work with a string (ws delivers Buffers by default)
        const text = typeof data !== 'string' ? data.toString() : data;

        const now = Date.now();
        allowance = Math.min(MSG_BURST, allowance + ((now - refilledAt) / 1000) * MSG_PER_SEC);
        refilledAt = now;
        if (allowance < 1) {
            clientWs.close(4004, 'rate limit');
            return;
        }
        allowance -= 1;

        let msg;
        try {
            msg = JSON.parse(text);
        } catch {
            return; // ignore malformed messages
        }

        if (!Array.isArray(msg) || msg.length < 2) return;

        // Handle AUTH response
        if (msg[0] === 'AUTH' && !authenticated) {
            const event = msg[1];
            const error = verifyAuthEvent(event, challenge);

            if (error) {
                const who = typeof event?.pubkey === 'string' ? event.pubkey.substring(0, 8) : '?';
                console.log(`[Proxy] Auth failed: ${error} (pubkey: ${who}...)`);
                clientWs.send(JSON.stringify([
                    'OK', typeof event?.id === 'string' ? event.id : '', false, `auth-required: ${error}`,
                ]));
                clientWs.close(4001, 'auth failed');
                if (upstream && upstream.readyState === WebSocket.OPEN) {
                    upstream.close();
                }
                return;
            }

            // Auth success
            authenticated = true;
            uncount();
            authedSockets.set(clientWs, event.pubkey);
            clearTimeout(authTimer);
            console.log(`[Proxy] Authenticated: ${event.pubkey.substring(0, 8)}...`);
            clientWs.send(JSON.stringify(['OK', event.id, true, '']));

            // Forward any messages that arrived during the auth handshake
            flushPending();
            return;
        }

        // Before auth, buffer messages instead of dropping them (a few)
        if (!authenticated) {
            pendingBytes += text.length;
            if (pendingMessages.length >= MAX_PENDING || pendingBytes > MAX_PENDING_BYTES) {
                clientWs.close(4001, 'auth-required');
                return;
            }
            pendingMessages.push(text);
            return;
        }

        // After auth: on to upstream (posts and replies screened first)
        forward(text, msg);
    }

    clientWs.on('close', () => {
        authedSockets.delete(clientWs);
        clearTimeout(authTimer);
        if (upstream && upstream.readyState === WebSocket.OPEN) {
            upstream.close();
        }
    });

    clientWs.on('error', (err) => {
        console.error('[Proxy] Client error:', err.message);
        clearTimeout(authTimer);
        if (upstream && upstream.readyState === WebSocket.OPEN) {
            upstream.close();
        }
    });
});
