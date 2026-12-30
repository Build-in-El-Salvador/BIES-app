import { pruneMembershipReservations } from './services/membershipProspect.service';
import { deleteOldExplorerApplications, startExplorerCalendly, startExplorerFollowUps } from './services/explorer.service';
import { deleteOldMediaLeads, startMediaLeads } from './services/mediaLeads.service';
import { deleteOldCrmPeople, startCrm } from './services/crm.service';
import { deleteOldBuildyChats } from './services/buildyInbox.service';
import express from 'express';
import cors from 'cors';
import { publicSatlantisCalendar } from './services/publicSatlantisCalendar';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import path from 'path';
import fs from 'fs';
import http from 'http';
import { config } from './config';
import { errorHandler } from './middleware/errorHandler';
import { sanitize } from './middleware/sanitize';
import { auditLog, forgetOldAuditIps } from './middleware/audit';
import { featureGate } from './middleware/featureGate';
import { rateLimitKey } from './utils/rateLimitKey';
import { attachWebSocketServer } from './services/websocket.service';
import { deleteOldSessions } from './services/session.service';
import { deleteOldReports } from './services/moderation.service';
import { startProposalSweep } from './services/eventProposals.service';
import { startCardSweep } from './services/shareCard.service';
import { startTwitterRefreshLoop } from './services/twitter.service';
import { initWebPush, cleanupStaleSubscriptions } from './services/webpush.service';
import { initApns } from './services/apns.service';
import { initFcm } from './services/fcm.service';
import { startPointsScorer, startPointsMaintenanceLoop } from './services/points.indexer';
import { startBountyMaintenanceLoop } from './services/bounty.service';
import { publishBadgeDefinitions } from './services/badges.publisher';

// ─── Version ─────────────────────────────────────────────────────────────────
const versionFile = path.resolve(__dirname, '..', '..', 'version.json');
const appVersion: string = fs.existsSync(versionFile)
    ? JSON.parse(fs.readFileSync(versionFile, 'utf8')).version
    : process.env.APP_VERSION || '0.0.0';

// ─── Route imports ────────────────────────────────────────────────────────────
import { startMemberTestRelay } from './services/relayWhitelist.service';
import { liveMemberServer, memberTestServer } from './services/memberAccess';
import { DINING_CATEGORIES, HEALTH_CATEGORIES } from './services/directorySections';
import { membershipRoutes, startMembershipVerification } from './routes/membership.routes';
import { authenticate } from './middleware/auth';
import { memberTestGate } from './middleware/memberTest';
import communityRoutes from './routes/community.routes';
import discoveryRoutes from './routes/memberDiscovery';
import { startBuildyJobs } from './services/buildyJobs';
import { startChatDeliverySweep } from './services/chatDelivery';
import authRoutes from './routes/auth.routes';
import profileRoutes from './routes/profile.routes';
import projectRoutes from './routes/project.routes';
import uploadRoutes from './routes/upload.routes';
import messageRoutes from './routes/message.routes';
import watchlistRoutes from './routes/watchlist.routes';
import investmentRoutes from './routes/investment.routes';
import notificationRoutes from './routes/notification.routes';
import eventRoutes from './routes/events.routes';
import coworkRoutes from './routes/cowork.routes';
import analyticsRoutes from './routes/analytics.routes';
import searchRoutes from './routes/search.routes';
import adminRoutes from './routes/admin.routes';
import explorerRoutes from './routes/explorer.routes';
import buildyBotRoutes from './routes/buildyBot.routes';
import investorRoutes from './routes/investor.routes';
import statsRoutes from './routes/stats.routes';
import settingsRoutes from './routes/settings.routes';
import accountRoutes from './routes/account.routes';
import contentRoutes from './routes/content.routes';
import newsRoutes from './routes/news.routes';
import mediaRoutes from './routes/media.routes';
import matchRoutes from './routes/match.routes';
import nip05Routes from './routes/nip05.routes';
import satlantisWalletRoutes from './routes/satlantisWallet.routes';
import walletRoutes from './routes/wallet.routes';
import feedbackRoutes, { adminFeedbackRouter } from './routes/feedback.routes';
import pointsRoutes from './routes/points.routes';
import directoryRoutes from './routes/directory.routes';
import talentRoutes from './routes/talent.routes';
import albumRoutes from './routes/album.routes';
import coursesRoutes from './routes/courses.routes';
import voucherRoutes from './routes/voucher.routes';
import inviteRoutes from './routes/invite.routes';
import marketplaceRoutes from './routes/marketplace.routes';
import bountyRoutes from './routes/bounty.routes';
import previewRoutes from './routes/preview.routes';
import flagsRoutes from './routes/flags.routes';
import signerRoutes from './routes/signer.routes';
import moderationRoutes from './routes/moderation.routes';
import { servableUploadsOnly } from './middleware/uploads';

const app = express();
const DINING = new Set(DINING_CATEGORIES);
const HEALTH = new Set(HEALTH_CATEGORIES);
type Legacy = { dining: boolean; health: boolean };
function legacyListingCategories(value: unknown, legacy: Legacy, depth = 0): unknown {
    if (depth > 8 || !value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => legacyListingCategories(item, legacy, depth + 1));
    // Plain objects only: a Date (or any other class) must reach res.json as
    // it is, or it serialises as {} instead of its ISO string.
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = legacyListingCategories(item, legacy, depth + 1);
    const category = out.category;
    if (out.type === 'PROVIDER' && typeof category === 'string') {
        if (legacy.dining && DINING.has(category)) out.category = 'food';
        if (legacy.health && HEALTH.has(category)) out.category = 'health';
    }
    return out;
}
// Keep build 19 and website integrations on their existing API contract. The
// new native release uses the same database and authenticated relay through
// a membership-gated entry point. Only the server sets this request marker.
app.use((req, res, next) => {
    if (liveMemberServer() && req.url.startsWith('/api/member/')) {
        res.locals.liveMemberApp = true;
        req.url = '/api/' + req.url.slice('/api/member/'.length);
    }
    next();
});
// Restaurants, cafés and bars were split out of "food" on 1 Dec 2026, and
// doctors, dentists, clinics… out of "health" on 2 Dec 2026. Clients from
// before then (build 19, the old website; build 50 for health) have no names
// for the new categories, so they keep seeing and filtering one "food" and
// one "health" category. A client says what it knows in X-BIES-Client:
// "luma" (dining), "health".
app.use('/api', (req, res, next) => {
    res.vary('X-BIES-Client');
    const knows = new Set((req.get('X-BIES-Client') || '').split(/[\s,]+/));
    const memberTest = process.env.BIES_MEMBER_TEST === '1';
    const legacy: Legacy = {
        dining: !(res.locals.liveMemberApp === true || knows.has('luma') || memberTest),
        health: !(knows.has('health') || memberTest),
    };
    if (!legacy.dining && !legacy.health) return next();
    res.locals.legacyCategories = legacy.dining;
    res.locals.legacyHealth = legacy.health;
    const json = res.json.bind(res);
    res.json = (body: unknown) => json(legacyListingCategories(body, legacy));
    next();
});

// ─── Trust proxy (for correct IP behind Nginx / load balancer) ───────────────
// Must match the number of proxies in front of the server, or every visitor
// shares one IP and one rate limit. Production: TRUST_PROXY=2.
app.set('trust proxy', config.trustProxy);

// ─── Security headers ─────────────────────────────────────────────────────────
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:', 'https:'],
            connectSrc: ["'self'", 'wss:', 'https:'],
            fontSrc: ["'self'"],
            objectSrc: ["'none'"],
            frameSrc: ["'none'"],
        },
    },
    crossOriginEmbedderPolicy: false, // Allow media loading from S3
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    hsts: {
        maxAge: 31536000,
        includeSubDomains: true,
        preload: true,
    },
}));

// ─── Health check (before CORS so Docker healthchecks work) ──────────────────
app.get('/api/health', (_req, res) => {
    res.json({
        status: 'ok',
        version: appVersion,
        timestamp: new Date().toISOString(),
    });
});

// ─── Version endpoint ────────────────────────────────────────────────────────
app.get('/api/version', (_req, res) => {
    res.json({
        version: appVersion,
        environment: config.nodeEnv,
        commit: process.env.GIT_COMMIT ?? 'unknown',
        commitShort: process.env.GIT_COMMIT_SHORT ?? 'unknown',
        branch: process.env.GIT_BRANCH ?? 'unknown',
        committedAt: process.env.GIT_COMMITTED_AT ?? null,
    });
});

// ─── CORS ─────────────────────────────────────────────────────────────────────
// Web origins from CORS_ORIGIN plus the Capacitor native WebView origins
// (capacitor://localhost on iOS, https://localhost on Android)
const allowedOrigins = [config.corsOrigin, config.corsNativeOrigin]
    .join(',')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
app.use(cors({
    origin: (origin, callback) => {
        // Allow requests with no Origin (same-origin browser requests and server-to-server)
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin)) return callback(null, true);
        // Reject with false instead of throwing — avoids triggering the 500
        // error handler for simple CORS mismatches (returns 403-like with no
        // Access-Control-Allow-Origin header, so the browser blocks it).
        callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-BIES-Client'],
    // The phone app (capacitor://localhost) is cross-origin, so each API call
    // first sends an OPTIONS check. Let the app reuse that answer for 10
    // minutes (WebKit's ceiling) instead of 5 seconds: one round trip fewer
    // per call on a phone. The allowed origins above don't change.
    maxAge: 600,
}));

// ─── Compression (gzip) ───────────────────────────────────────────────────────
app.use(compression());

// ─── Rate limiting ────────────────────────────────────────────────────────────
// General, per 15 min: 600 per signed-in account, 300 per IP signed out
// (utils/rateLimitKey.ts): a room on one Wi-Fi shares an IP. Opening a
// member's profile alone makes about ten calls, so 300 could stop someone
// browsing members; signed-out traffic keeps the lower limit.
const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: (req) => (rateLimitKey(req).startsWith('user:') ? 600 : 300),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later' },
    skip: (req) => req.method === 'OPTIONS',
    keyGenerator: rateLimitKey,
});

// Upload: 60 files per 15 min per account (per IP signed out), so a room on
// one Wi-Fi doesn't share one budget and an album's photos go up in one go.
// Only uploads count: not deck downloads, nor the cleanup after a delete.
const uploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Upload limit reached, please try again later' },
    skip: (req) => req.method !== 'POST' || req.path === '/discard',
    keyGenerator: rateLimitKey,
});

// Search / autocomplete: 120 per minute per account (per IP signed out), so
// a room on one Wi-Fi doesn't share one budget.
const searchLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    message: { error: 'Search rate limit reached' },
    skip: (req) => req.method === 'OPTIONS',
    keyGenerator: rateLimitKey,
});


// Existing mobile clients poll for incoming calls even while another page is open.
const callStatusLimiter = rateLimit({
    windowMs: 60_000, max: 60, keyGenerator: rateLimitKey,
    standardHeaders: true, legacyHeaders: false,
    message: { error: 'Call status checks are temporarily limited.' },
});
const callDeviceLimiter = rateLimit({
    windowMs: 60_000, max: 8, keyGenerator: rateLimitKey,
    standardHeaders: true, legacyHeaders: false,
    message: { error: 'Call device registration is temporarily limited.' },
});
// Explorer: the WhatsApp webhook and the website's signed applications are
// verified over their raw bytes, so they come before the JSON parser, the
// sanitizer and the general limiter (they carry their own limits).
app.use('/api/explorer', explorerRoutes);

app.use('/api/', (req, res, next) => {
    if (memberTestServer()) {
        const path = req.path.replace(/\/$/, '').toLowerCase();
        const limiter = req.method === 'GET' && path === '/community/calls/current' ? callStatusLimiter
            : req.method === 'POST' && path === '/community/calls/device' ? callDeviceLimiter : undefined;
        if (limiter && rateLimitKey(req).startsWith('user:')) return limiter(req, res, next);
    }
    return generalLimiter(req, res, next);
});
app.use('/api/upload', uploadLimiter);
app.use('/api/search', searchLimiter);

// ─── Body parsing ─────────────────────────────────────────────────────────────
// After the limiters, so a request over its limit is turned away before its
// body is read. Bodies are small JSON (files go up as multipart, through
// multer, in upload.routes); compressed bodies aren't taken, so a small
// request can't unpack into a big one.
app.use(express.json({ limit: '1mb', inflate: false }));
app.use(express.urlencoded({ extended: true, limit: '100kb', inflate: false }));

// ─── Input sanitization ───────────────────────────────────────────────────────
app.use(sanitize);

// ─── NIP-05 identity (must be before other routes) ───────────────────────────
app.use('/.well-known', nip05Routes);

// ─── Static files (local upload fallback) ────────────────────────────────────
app.use('/uploads', servableUploadsOnly, express.static(path.join(__dirname, '..', 'uploads')));

// ─── Signed-in answers stay out of caches ─────────────────────────────────────
// What a member sees is theirs: the browser mustn't keep it on disk for the
// next person on a shared computer. A route can still set its own header.
app.use('/api', (req, res, next) => {
    if (req.headers.authorization) res.setHeader('Cache-Control', 'private, no-store');
    next();
});

// ─── Audit logging (runs after auth middleware attaches req.user) ─────────────
app.use(auditLog);

// The digest bot's server-to-server calls (its own key, not a member's session),
// before the membership gate below.
app.use('/api/buildy-bot', buildyBotRoutes);

// ─── API Routes ───────────────────────────────────────────────────────────────
// Runtime feature toggles: `featureGate(slug)` 404s a whole prefix while the
// flag is off. Core prefixes (auth, profiles, admin, flags, …) are never
// gated — admins must always be able to re-enable a feature. `/api/news` is
// gated per-endpoint inside its router because the Media page and the admin
// panel depend on `/api/news/settings`. The watchlist belongs to projects,
// matches to investors, and articles (`/api/content`) to news.
if (memberTestServer()) {
    app.use('/api/membership', membershipRoutes);
    if (!liveMemberServer()) app.use('/api/satlantis-wallet', satlantisWalletRoutes);
    app.get('/api/satlantis-calendar', publicSatlantisCalendar);
    // The original address (build 19, the old website) stays open to any
    // account until BIES_GATE_LEGACY_API=1, set once the member app is in the
    // stores (Mike, 1 Dec 2026). Then membership is required there too, for
    // signed-in requests: signed-out ones (link cards, share previews, public
    // stats) keep what each route allows without an account.
    app.use('/api', (req,res,next) => {
        const legacyGate = process.env.BIES_GATE_LEGACY_API === '1' && Boolean(req.headers.authorization);
        if (!liveMemberServer() || res.locals.liveMemberApp || legacyGate ||
            /^\/community(?:\/|$)/i.test(req.path)) return memberTestGate(req,res,next);
        next();
    });
    app.use('/api/community/discovery', discoveryRoutes);
    app.use('/api/community', communityRoutes);
} else {
    app.get('/api/satlantis-calendar', publicSatlantisCalendar);
    app.use('/api/community/discovery', authenticate, discoveryRoutes);
}
app.use('/api/flags', flagsRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/signer', signerRoutes);
app.use('/api/profiles', profileRoutes);
app.use('/api/projects', featureGate('projects'), projectRoutes);
app.use('/api/upload', uploadRoutes);
// The member app's Messages is the BIES inbox (/api/community, mutual friends
// only). The older direct-message endpoint has none of its rules, so on a
// member server it never sends, even when Messages is switched on.
if (memberTestServer()) app.post(/^\/api\/messages\/?$/i, (_req, res) => { res.status(410).json({ error: 'Use the BIES Messages tab to send a direct message.' }); });
app.use('/api/messages', featureGate('messages'), messageRoutes);
app.use('/api/watchlist', featureGate('projects'), watchlistRoutes);
app.use('/api/investments', featureGate('investors'), investmentRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/events', featureGate('events'), eventRoutes);
app.use('/api/cowork', featureGate('cowork'), coworkRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/investors', featureGate('investors'), investorRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/account', accountRoutes);
app.use('/api/content', featureGate('news'), contentRoutes);
app.use('/api/news', newsRoutes);
app.use('/api/media', featureGate('media'), mediaRoutes);
// Investors matched to projects, and projects to investors: an investors feature.
app.use('/api/match', featureGate('investors'), matchRoutes);
app.use('/api/wallet', featureGate('zaps'), walletRoutes);
app.use('/api/feedback', featureGate('feedback'), feedbackRoutes);
app.use('/api/points', featureGate('points'), pointsRoutes);
app.use('/api/directory', featureGate('directories'), directoryRoutes);
app.use('/api/talent', featureGate('talent'), talentRoutes);
app.use('/api/albums', albumRoutes);
app.use('/api/courses', featureGate('courses'), coursesRoutes);
app.use('/api/vouchers', voucherRoutes);
app.use('/api/invites', inviteRoutes);
app.use('/api/marketplace', featureGate('marketplace'), marketplaceRoutes);
app.use('/api/bounties', featureGate('bounties'), bountyRoutes);
// Shared pages for people not signed in (each checks its own feature flag).
app.use('/api/preview', previewRoutes);
app.use('/api', moderationRoutes); // /api/reports, /api/blocks

// ─── 404 handler ──────────────────────────────────────────────────────────────
app.use((_req, res) => {
    res.status(404).json({ error: 'Route not found' });
});

// ─── Global error handler (must be last) ─────────────────────────────────────
app.use(errorHandler);

// ─── Unhandled rejections ─────────────────────────────────────────────────────
// Express 4 drops the promise an async handler returns, so an error thrown
// outside a handler's try/catch would otherwise end the whole process (Node's
// default) and take every member's connection with it. Log it instead.
process.on('unhandledRejection', (reason) => {
    console.error('[Server] Unhandled rejection:', reason);
});

// ─── HTTP server + WebSocket ──────────────────────────────────────────────────
const server = http.createServer(app);
attachWebSocketServer(server);

// ─── Start ────────────────────────────────────────────────────────────────────
server.listen(config.port, () => {
    console.log(`
╔══════════════════════════════════════════════════════════════════╗
║                  BIES Backend Server v${appVersion.padEnd(39)}║
╠══════════════════════════════════════════════════════════════════╣
║  Server:   http://localhost:${config.port}                              ║
║  WS:       ws://localhost:${config.port}/ws                            ║
║  Health:   http://localhost:${config.port}/api/health                  ║
║  ENV:      ${config.nodeEnv.padEnd(55)}║
╠══════════════════════════════════════════════════════════════════╣
║  Routes: auth | profiles | projects | upload | messages          ║
║          watchlist | investments | notifications | events        ║
║          analytics | search | admin | stats                      ║
║          settings | content | news | match | websocket           ║
╚══════════════════════════════════════════════════════════════════╝
  `);

    // Both the store app and the isolated member service register iPhones and Android phones.
    initApns();
    initFcm();
    if (memberTestServer()) {
        startBuildyJobs(); startChatDeliverySweep(); startMembershipVerification();
        if (!liveMemberServer()) { startMemberTestRelay(); return; }
    }

    // Start background Twitter feed refresh
    startTwitterRefreshLoop();

    // Initialize Web Push notifications
    initWebPush();
    cleanupStaleSubscriptions().catch(() => {});

    // Delete sessions that ended over 30 days ago and reports closed over 12
    // months ago, and blank audit entries' IP addresses after 90 days
    // (privacy notice), now and twice a day.
    const pruneSessions = () => deleteOldSessions()
        .then((count) => { if (count) console.log(`[Sessions] Deleted ${count} old sessions`); })
        .catch((err) => console.error('[Sessions] Cleanup failed:', err));
    const pruneReports = () => deleteOldReports()
        .then((count) => { if (count) console.log(`[Moderation] Deleted ${count} old reports`); })
        .catch((err) => console.error('[Moderation] Cleanup failed:', err));
    const pruneAuditIps = () => forgetOldAuditIps()
        .then((count) => { if (count) console.log(`[Audit] Removed IP addresses from ${count} entries over 90 days old`); })
        .catch((err) => console.error('[Audit] Cleanup failed:', err));
    const pruneProspects = () => pruneMembershipReservations().catch(() => console.error('[Membership] Reservation cleanup failed'));
    // Explorer applications and their WhatsApp interviews, and other WhatsApp chats (the inbox): 12 months.
    // And the CRM's people who aren't members, 12 months after their last activity.
    const pruneExplorer = () => Promise.all([deleteOldExplorerApplications(), deleteOldBuildyChats(), deleteOldCrmPeople(), deleteOldMediaLeads()])
        .then(([apps, chats, people]) => {
            if (apps) console.log(`[Explorer] Deleted ${apps} applications over 12 months old`);
            if (chats) console.log(`[Explorer] Deleted ${chats} WhatsApp chats over 12 months old`);
            if (people) console.log(`[CRM] Deleted ${people} people with nothing new for 12 months`);
        })
        .catch((err) => console.error('[Explorer] Cleanup failed:', err));
    pruneProspects();
    pruneSessions();
    pruneReports();
    pruneAuditIps();
    pruneExplorer();
    setInterval(() => { pruneProspects(); pruneSessions(); pruneReports(); pruneAuditIps(); pruneExplorer(); }, 12 * 60 * 60 * 1000).unref();

    // Staff → CRM: new applicants, the website's paid-plan applications and Buildy's profiles, every minute.
    startCrm();

    // Explorer interviews gone quiet: Buildy follows up (at most twice, within WhatsApp's 24 hours), every five minutes.
    startExplorerFollowUps();
    // Media Leads: the same follow-ups, and the team is told about leads that went quiet or never opened WhatsApp.
    startMediaLeads();
    // The calls applicants book with the call link, read from Calendly when CALENDLY_TOKEN is set, every five minutes.
    startExplorerCalendly();

    // Proposed meetups past their decide-by time without enough people: called off.
    startProposalSweep();

    // Shared events' link preview pictures of events no longer shared, and half-written ones.
    startCardSweep();

    // Points scorer (relay indexer) + monthly rollover loop — a scorer
    // failure must never take down the API.
    try {
        startPointsScorer().catch((err) =>
            console.error('[Points] Scorer failed to start:', err)
        );
    } catch (err) {
        console.error('[Points] Scorer failed to start:', err);
    }
    try {
        startPointsMaintenanceLoop();
    } catch (err) {
        console.error('[Points] Maintenance loop failed to start:', err);
    }

    // Bounty maintenance loop (deadline expiry + escrow refunds) — a failure
    // must never take down the API.
    try {
        startBountyMaintenanceLoop();
    } catch (err) {
        console.error('[Bounties] Maintenance loop failed to start:', err);
    }

    // NIP-58 badge definitions (kind 30009, replaceable — republish is
    // harmless). Whitelists the issuer pubkey on the relay first; skipped
    // with one warn log when BIES_ISSUER_PRIVKEY is unset.
    publishBadgeDefinitions().catch((err) =>
        console.error('[Badges] Definition publish failed:', err)
    );
});

export default app;
