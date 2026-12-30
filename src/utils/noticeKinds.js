/**
 * Which of the app's own notifications (server: notification.service.ts)
 * this copy of the app shows: none about a feature that's switched off
 * (config/featureSlugs.js), retired, or left out of the store app.
 * Notifications and the bell use it, so neither lists nor counts them.
 *
 * Pure module (no browser globals at import) so it runs under `node --test`.
 */

import { isAppPath, pathAvailable } from './appPaths.js';

/** The newest app notice shown in a list, to the millisecond. */
export function newestNoticeAt(notices) {
    let latest = -Infinity;
    for (const notice of notices) {
        const at = Date.parse(notice.createdAt);
        if (at > latest) latest = at;
    }
    return Number.isFinite(latest) ? new Date(latest).toISOString() : null;
}

/** Storage for one account's relay notification history on this device. */
export function relayNoticeKeys(id) {
    return { seen: 'bies_notif_seen:' + id, read: 'bies_notif_read:' + id };
}

// The feature each kind of notice is about.
const FEATURE_OF = {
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

// Pitch decks and investment interest in projects: the store app leaves them
// out (config/appScope.js), with their switch in Settings → Notifications.
// Zaps too: no sats in the store app, even with Zaps on (utils/storeBuild.js).
const STORE_LEFT_OUT = new Set(['INVESTMENT_INTEREST', 'INVESTMENT_STATUS', 'WATCHLIST_ADD', 'DECK_REQUEST', 'DECK_APPROVED', 'DECK_DENIED', 'PROJECT_VIEW', 'PROJECT_UPDATE',
    'ZAP_RECEIVED']);

/** A notice's data, parsed (the server sends it as a JSON string). */
export function noticeData(notice) {
    const data = notice?.data;
    if (data && typeof data === 'object') return data;
    try {
        const parsed = JSON.parse(data || '{}');
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

/** The feature a notice is about ("feed", "courses"…), or null for the account's own. */
export function noticeFeature(notice) {
    if (FEATURE_OF[notice?.type]) return FEATURE_OF[notice.type];
    // A course approved, sent back, or someone enrolled: SYSTEM notices.
    return noticeData(notice).courseId ? 'courses' : null;
}

/**
 * Whether this copy of the app shows the notice.
 * @param {object} notice - { type, data }
 * @param {Record<string, boolean>} flags - the app's flags (missing ⇒ on)
 * @param {boolean} [native] - the store app (iOS or Android)
 */
export function noticeShown(notice, flags = {}, native = false) {
    if (!notice || RETIRED.has(notice.type)) return false;
    if (native && STORE_LEFT_OUT.has(notice.type)) return false;
    const feature = noticeFeature(notice);
    if (feature && flags[feature] === false) return false;
    // A notice about a page that isn't here (a farm while Farms is off).
    const { link } = noticeData(notice);
    return !isAppPath(link) || pathAvailable(link, flags);
}
