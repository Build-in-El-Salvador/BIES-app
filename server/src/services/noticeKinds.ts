/**
 * Which notices the app shows: none about a feature that's switched off,
 * retired, or left out of the store app, nor any whose link goes to a page
 * that isn't there. The server's unread count, the iPhone badge and pushes
 * follow it, so they never count or announce a notice the app hides.
 *
 * Mirrors the app's src/utils/noticeKinds.js and src/utils/appPaths.js
 * (pathAvailable): keep them in sync.
 */

import type { FeatureFlags, FeatureSlug } from './featureFlags.service';

// The feature each kind of notice is about.
const FEATURE_OF: Record<string, FeatureSlug> = {
    NEW_MESSAGE: 'messages',
    COMMUNITY_MESSAGE: 'community',
    POST_LIKE: 'feed', COMMENT_LIKE: 'feed', POST_COMMENT: 'feed', COMMENT_REPLY: 'feed',
    LEVEL_UP: 'points', BADGE_EARNED: 'points',
    EVENT_RSVP: 'events',
    ZAP_RECEIVED: 'zaps',
    INVESTMENT_INTEREST: 'projects', INVESTMENT_STATUS: 'projects', WATCHLIST_ADD: 'projects',
    DECK_REQUEST: 'projects', DECK_APPROVED: 'projects', DECK_DENIED: 'projects',
    PROJECT_VIEW: 'projects', PROJECT_UPDATE: 'projects',
};

// Retired with bounties and vouchers (1 Dec 2026): older ones stay stored, unseen.
const RETIRED = new Set(['BOUNTY_SUBMISSION', 'BOUNTY_AWARDED', 'BOUNTY_PAID', 'BOUNTY_REFUNDED', 'BOUNTY_CANCELLED', 'VOUCHER_REDEEMED']);

// Pitch decks and investment interest in projects, and zaps (no sats in the
// store app, even with Zaps on): the store app leaves them out.
const STORE_LEFT_OUT = new Set(['INVESTMENT_INTEREST', 'INVESTMENT_STATUS', 'WATCHLIST_ADD', 'DECK_REQUEST', 'DECK_APPROVED', 'DECK_DENIED', 'PROJECT_VIEW', 'PROJECT_UPDATE',
    'ZAP_RECEIVED']);

// The app's sections, and the feature each needs. A page under several needs them all.
const SECTIONS: [string, FeatureSlug][] = [
    ['/directory', 'directory'], ['/dining', 'directories'], ['/dining', 'dining'], ['/health', 'directories'], ['/health', 'health'], ['/hub', 'hub'], ['/feed', 'feed'],
    ['/members', 'members'], ['/community', 'community'], ['/notifications', 'notifications'],
    ['/farms', 'directories'], ['/farms', 'farms'],
    ['/trusted', 'directories'],
    ['/discover/directory', 'directories'],
    ['/talents', 'talent'],
    ['/opportunities', 'projects'],
    ['/events', 'events'],
    ['/dashboard/events', 'events'],
    ['/leaderboard', 'points'],
    ['/media', 'media'],
    ['/news', 'news'],
    ['/messages', 'messages'],
    ['/dashboard/messages', 'messages'],
    ['/wallet', 'zaps'],
    ['/access', 'zaps'],
    ['/join', 'zaps'],
    ['/feedback', 'feedback'],
    ['/cowork', 'cowork'],
    ['/market', 'marketplace'],
    ['/bounties', 'bounties'],
    ['/dashboard', 'dashboard'],
    ['/courses', 'courses'],
];

// Single pages that need one more switch than their section: BIES Trusted's
// list and its form need Services; a business's own page opens whenever the
// directories are on.
const PAGES: [string, FeatureSlug][] = [['/trusted', 'services'], ['/trusted/new', 'services']];

type Notice = { type: string; data?: unknown };

/** A notice's data, parsed (stored as a JSON string). */
export function noticeData(notice: Notice): Record<string, unknown> {
    const data = notice.data;
    if (data && typeof data === 'object') return data as Record<string, unknown>;
    try {
        const parsed = JSON.parse(typeof data === 'string' && data ? data : '{}');
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

/** The feature a notice is about, or null for the account's own. */
export function noticeFeature(notice: Notice): FeatureSlug | null {
    if (FEATURE_OF[notice.type]) return FEATURE_OF[notice.type];
    // A course approved, sent back, or someone enrolled: SYSTEM notices.
    return noticeData(notice).courseId ? 'courses' : null;
}

const isAppPath = (path: unknown): path is string => typeof path === 'string' && /^\/(?![/\\])/.test(path);

/** Whether the page at an in-app path is there, with these switches (the member app's: its wallet is BIES Wallet). */
function pathAvailable(path: string, flags: FeatureFlags, memberApp: boolean): boolean {
    const pathname = path.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
    if (memberApp && pathname === '/wallet') return flags.wallet !== false;
    return SECTIONS.every(([prefix, slug]) => !(pathname === prefix || pathname.startsWith(`${prefix}/`)) || flags[slug] !== false)
        && PAGES.every(([page, slug]) => pathname !== page || flags[slug] !== false);
}

/**
 * Whether the app shows the notice.
 * @param native - the store app (iOS or Android)
 * @param memberApp - the member app (a member server's), whose /wallet is BIES Wallet
 */
export function noticeShown(notice: Notice, flags: FeatureFlags, native = false, memberApp = true): boolean {
    if (RETIRED.has(notice.type)) return false;
    if (native && STORE_LEFT_OUT.has(notice.type)) return false;
    const feature = noticeFeature(notice);
    if (feature && flags[feature] === false) return false;
    // A notice about a page that isn't there (a farm while Farms is off).
    const { link } = noticeData(notice);
    return !isAppPath(link) || pathAvailable(link, flags, memberApp);
}
