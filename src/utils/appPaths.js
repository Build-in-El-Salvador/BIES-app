/**
 * Whether one of the app's pages is there in this copy of the app: each
 * section needs its feature switched on (App.jsx's FeatureRoute flags), and
 * the store app has only those in APP_FEATURES (config/appScope.js), so a
 * notification about messages, points or bounties has nowhere to go there.
 * Links to such a page open the notifications instead.
 *
 * Pure module (no browser globals at import) so it runs under `node --test`.
 */

import { MEMBER_TEST } from '../config/featureFlags.js';

// The section, and the feature it needs. A page under several (the
// dashboard's messages) needs them all.
const SECTIONS = [
    ['/directory','directory'], ['/dining','directories'], ['/dining','dining'], ['/health','directories'], ['/health','health'], ['/hub','hub'], ['/feed','feed'],
    ['/members','members'], ['/community','community'], ['/notifications','notifications'],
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
// list and its form need Services, while a business's own page (a dining
// place's too, /trusted/<id>) opens whenever the directories are on.
const PAGES = [['/trusted', 'services'], ['/trusted/new', 'services']];

/** Where a notification goes when its page isn't in this copy of the app. */
export const NOTIFICATIONS_PATH = '/notifications';

/** An in-app path ("/feed?post=…"), not another site's address or "//host". */
export const isAppPath = (path) => typeof path === 'string' && /^\/(?![/\\])/.test(path);

// Login and account creation may resume a shared page, including an event
// registration. Every other successful sign-in goes through the member gate.
export function afterSignInPath(from) {
    const path = from?.pathname;
    if (!isAppPath(path) || path.startsWith('/login')) return '/directory';
    const destination = (path === '/home' ? '/directory' : path) + (from.search || '') + (from.hash || '');
    try {
        const origin = 'https://bies.invalid';
        const url = new URL(destination, origin);
        if (url.origin !== origin || !isAppPath(url.pathname) || url.pathname.startsWith('/login')) return '/directory';
        return url.pathname + url.search + url.hash;
    } catch { return '/directory'; }
}

/**
 * Whether the page at this path is in this copy of the app.
 * @param {string} path - "/bounties/abc", with any query or hash
 * @param {Record<string, boolean>} flags - the app's flags (useFeatureFlags().flags; missing ⇒ on)
 */
export function pathAvailable(path, flags = {}, memberTest = MEMBER_TEST) {
    if (!isAppPath(path)) return false;
    const pathname = path.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
    if (memberTest && pathname === '/wallet') return flags.wallet !== false;
    return SECTIONS.every(([prefix, slug]) =>
        !(pathname === prefix || pathname.startsWith(`${prefix}/`)) || flags[slug] !== false)
        && PAGES.every(([page, slug]) => pathname !== page || flags[slug] !== false);
}

/** The path when its page is here; else the notifications, or the app's start while those are off too. */
export function pathOrNotifications(path, flags = {}) {
    if (pathAvailable(path, flags)) return path;
    return flags.notifications === false ? '/' : NOTIFICATIONS_PATH;
}
