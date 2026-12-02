/**
 * WebSocket service — real-time notifications and presence.
 *
 * Supports:
 *   - Authenticated connections: the access token travels as a WebSocket
 *     subprotocol (`new WebSocket(url, ['bies.v1', token])`), not in the URL,
 *     which proxies write to their logs. The session is checked on connect,
 *     and its sockets close when it ends (logout, ban, deletion).
 *   - Per-user notification push
 *   - Typing indicators for DMs
 *   - Online presence tracking
 *   - Heartbeat / keepalive (prevents proxy timeouts)
 *
 * Scales to 500+ concurrent connections on a single Node process.
 * For multi-instance horizontal scaling, swap the in-process Map for
 * a Redis Pub/Sub adapter (e.g. socket.io-redis or ioredis pub/sub).
 */

import { WebSocketServer, WebSocket } from 'ws';
import { IncomingMessage, Server } from 'http';
import { config } from '../config';
import { checkSession, onSessionsEnded, verifyAccessToken } from './session.service';
import { isEnabled } from './featureFlags.service';
import { blockedEitherWay } from './moderation.service';

// ─── Types ────────────────────────────────────────────────────────────────────

import { accessNotRefused, memberTestServer } from './memberAccess';
interface AuthenticatedWebSocket extends WebSocket {
    identity?: {email:string|null;nostrPubkey:string};
    /** Closes the socket (4001) when its access token expires; the app refreshes and reconnects. */
    expiryTimer?: NodeJS.Timeout;
    userId?: string;
    sessionId?: string;
    isAlive?: boolean;
}

interface WsMessage {
    type: string;
    [key: string]: unknown;
}

// ─── Connection store ─────────────────────────────────────────────────────────

// userId → Set of open WebSocket connections (one user can have multiple tabs)
const connections = new Map<string, Set<AuthenticatedWebSocket>>();

// Sockets whose session check is still running. A session that ends during
// the check closes them too, so they can't register afterwards.
const pending = new Set<AuthenticatedWebSocket>();

// ─── Authentication ───────────────────────────────────────────────────────────

/** The subprotocol the app asks for; the second one it offers is its token. */
export const WS_PROTOCOL = 'bies.v1';

// Close codes the app acts on: refresh the token and reconnect, or sign out.
const MAX_SOCKETS_PER_MEMBER = 12;
const CLOSE_REFRESH = 4001;
const CLOSE_SESSION_ENDED = 4003;

function tokenFromRequest(req: IncomingMessage): string | null {
    const offered = (req.headers['sec-websocket-protocol'] || '').split(',').map((p) => p.trim());
    if (offered[0] !== WS_PROTOCOL || !offered[1]) return null;
    return offered[1];
}

// ─── Public API ───────────────────────────────────────────────────────────────

let wss: WebSocketServer | null = null;

/**
 * Attach a WebSocket server to the existing HTTP server.
 * Call this once from index.ts after creating the http.Server.
 */
export function attachWebSocketServer(httpServer: Server): void {
    wss = new WebSocketServer({
        server: httpServer,
        path: '/ws',
        maxPayload: 64 * 1024,
        // Answer with our protocol name, never with the token.
        handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
    });

    // A session that ends closes its sockets: logout on this device; a ban,
    // deletion or merge on every device; taking the key on every other one.
    onSessionsEnded(({ sessionId, userId, exceptSessionId }) => {
        const ends = (ws: AuthenticatedWebSocket) =>
            (sessionId && ws.sessionId === sessionId) ||
            (userId && ws.userId === userId && ws.sessionId !== exceptSessionId);
        for (const ws of pending) {
            if (ends(ws)) ws.close(CLOSE_SESSION_ENDED, 'session_ended');
        }
        for (const [id, sockets] of connections) {
            for (const ws of sockets) {
                if (!ends(ws)) continue;
                ws.close(CLOSE_SESSION_ENDED, 'session_ended');
                // Out now, not when the closing handshake finishes.
                sockets.delete(ws);
            }
            if (sockets.size === 0) connections.delete(id);
        }
    });

    wss.on('connection', (ws: AuthenticatedWebSocket, req: IncomingMessage) => {
        // Not yet registered, but the heartbeat must not cut it off mid-check.
        ws.isAlive = true;
        const token = tokenFromRequest(req);
        if (!token) {
            ws.close(CLOSE_REFRESH, 'Authentication required');
            return;
        }

        const checked = verifyAccessToken(token);
        if (!checked.ok) {
            ws.close(CLOSE_REFRESH, checked.reason);
            return;
        }

        // The socket lasts as long as its token: then 4001, and the app
        // reconnects with a fresh one, which checks the session again. A copied
        // token can't keep a stream open past its 15 minutes.
        const expiresInMs = (checked.claims.exp ?? 0) * 1000 - Date.now();
        if (expiresInMs <= 0) {
            ws.close(CLOSE_REFRESH, 'Token expired');
            return;
        }
        ws.expiryTimer = setTimeout(() => ws.close(CLOSE_REFRESH, 'Token expired'), expiresInMs);
        ws.once('close', () => clearTimeout(ws.expiryTimer));

        // Messages that arrive before the session check are dropped: the
        // listeners below aren't attached yet.
        ws.userId = checked.claims.userId;
        ws.sessionId = checked.claims.sid;
        pending.add(ws);
        checkSession(checked.claims.sid, checked.claims.userId).then((session) => {
            pending.delete(ws);
            if (!session.ok) {
                ws.close(CLOSE_SESSION_ENDED, session.reason);
                return;
            }
            if (!memberTestServer() && session.user.role === 'ATTENDEE') { ws.close(1008, 'membership_required'); return; }
            // Closed meanwhile, by the client or because the session ended.
            if (ws.readyState !== WebSocket.OPEN) return;
            // A definite no only: while the roster can't say (after a restart), the socket stays.
            if (!accessNotRefused(session.user)) { ws.close(1008, 'Membership required'); return; }
            ws.identity = session.user;
            register(ws, session.user.id, checked.claims.sid);
        }).catch((err) => {
            pending.delete(ws);
            console.error('[WS] Session check failed:', err);
            ws.close(1011, 'Try again');
        });
    });

    function register(ws: AuthenticatedWebSocket, userId: string, sessionId: string): void {
        ws.userId = userId;
        ws.sessionId = sessionId;
        ws.isAlive = true;

        // Track connection. A member's tabs and devices, a dozen at most: the
        // oldest goes to make room, so nobody holds hundreds open.
        if (!connections.has(userId)) connections.set(userId, new Set());
        const theirs = connections.get(userId)!;
        if (theirs.size >= MAX_SOCKETS_PER_MEMBER) {
            const oldest = theirs.values().next().value;
            if (oldest) {
                theirs.delete(oldest);
                oldest.close(1008, 'Too many connections');
            }
        }
        theirs.add(ws);

        console.log(`[WS] User ${userId} connected (total: ${countConnections()})`);

        // Send a welcome ping
        sendToSocket(ws, { type: 'connected', userId });

        // Pong handler for keepalive
        ws.on('pong', () => { ws.isAlive = true; });

        // Incoming messages from client
        ws.on('message', (data: Buffer) => {
            try {
                const msg: WsMessage = JSON.parse(data.toString());
                handleClientMessage(ws, userId, msg);
            } catch {
                // Ignore malformed messages
            }
        });

        ws.on('close', () => {
            connections.get(userId)?.delete(ws);
            if (connections.get(userId)?.size === 0) connections.delete(userId);
            console.log(`[WS] User ${userId} disconnected (total: ${countConnections()})`);
        });

        ws.on('error', (err) => {
            console.error(`[WS] Error for user ${userId}:`, err.message);
        });
    }

    // Heartbeat: ping all connections every 30s to detect dead sockets
    const heartbeat = setInterval(() => {
        wss!.clients.forEach((ws) => {
            const socket = ws as AuthenticatedWebSocket;
            if (!socket.isAlive || (socket.identity && !accessNotRefused(socket.identity))) {
                socket.terminate();
                return;
            }
            socket.isAlive = false;
            socket.ping();
        });
    }, 30_000);

    wss.on('close', () => clearInterval(heartbeat));

    console.log(`[WS] WebSocket server ready at ws://localhost:${config.port}/ws`);
}

// ─── Client message handling ──────────────────────────────────────────────────

function handleClientMessage(
    ws: AuthenticatedWebSocket,
    userId: string,
    msg: WsMessage
): void {
    switch (msg.type) {
        case 'ping':
            sendToSocket(ws, { type: 'pong' });
            break;

        case 'typing_start':
        case 'typing_stop':
            // "Typing…" in a conversation: only while Messages is on, and
            // never between members in a block either way.
            if (msg.recipientId && typeof msg.recipientId === 'string' && msg.recipientId !== userId) {
                const recipientId = msg.recipientId;
                const type = msg.type;
                void (async () => {
                    if (!(await isEnabled('messages')) || await blockedEitherWay(userId, recipientId)) return;
                    sendToUser(recipientId, { type, fromUserId: userId });
                })().catch(() => { /* not sent */ });
            }
            break;

        case 'mark_read':
            // Client acknowledges reading messages — handled via REST but we can relay here too
            break;

        default:
            break;
    }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sendToSocket(ws: WebSocket, data: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(data));
    }
}

function countConnections(): number {
    let count = 0;
    for (const sockets of connections.values()) count += sockets.size;
    return count;
}

// ─── Exported helpers for use throughout the app ─────────────────────────────

/**
 * Push a message to all open sockets for a user.
 * Returns the number of sockets the message was sent to.
 */
export function sendToUser(userId: string, data: unknown): number {
    const sockets = connections.get(userId);
    if (!sockets || sockets.size === 0) return 0;

    let sent = 0;
    for (const ws of sockets) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        sendToSocket(ws, data);
        sent++;
    }
    return sent;
}

/**
 * Broadcast to all connected users (e.g. system announcements).
 * Use sparingly.
 */
export function broadcast(data: unknown): void {
    // Signed-in sockets only, not ones still waiting on their session check.
    for (const sockets of connections.values()) {
        for (const ws of sockets) sendToSocket(ws, data);
    }
}

/**
 * Check if a user has at least one open WebSocket connection (is online).
 */
export function isUserOnline(userId: string): boolean {
    return (connections.get(userId)?.size ?? 0) > 0;
}

/**
 * Get all online user IDs.
 */
export function getOnlineUserIds(): string[] {
    return Array.from(connections.keys());
}
