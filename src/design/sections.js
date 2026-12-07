/**
 * The app bar's sense of place (the design study's F1/F31): which section a
 * path belongs to, the crumb that names it, whether the page is a section's
 * home (no back key), where back goes when there's no history, and the
 * "…" sheet's default actions.
 *
 * Pure module (no browser globals or React) so it runs under `node --test`.
 */

import { categorySection } from '../components/directory/categories.js';

// [section, the feature switch it needs (FeatureFlagsContext), its home]
const SECTIONS = {
    directory: ['directory', '/directory'],
    services: ['services', '/trusted'],
    farms: ['farms', '/farms'],
    dining: ['dining', '/dining'],
    health: ['health', '/health'],
    talents: ['talent', '/talents'],
    opportunities: ['projects', '/opportunities'],
    marketplace: ['marketplace', '/market'],
    events: ['events', '/events'],
    wallet: ['wallet', '/wallet'],
    members: ['members', '/members'],
    profile: [null, '/profile'],
    feed: ['feed', '/feed'],
    notifications: ['notifications', '/notifications'],
    leaderboard: ['points', '/leaderboard'],
    community: ['community', '/community'],
    messages: ['messages', '/messages'],
    courses: ['courses', '/courses'],
    dashboard: ['dashboard', '/dashboard'],
    hub: ['hub', '/hub'],
    staff: [null, '/admin'],
    settings: [null, '/settings'],
};
export const SECTION_IDS = Object.keys(SECTIONS);

// First match wins. A page that isn't listed (or a missing page) is in
// Settings, as the study's "Page unavailable" is.
const RULES = [
    [/^\/(wallet|membership-connect)(\/|$)|^\/settings\/(wallet|membership)(\/|$)/, 'wallet'],
    [/^\/members\/[^/]+\/(followers|following|network)\/?$/, 'profile'],
    [/^\/(members|builders|investors|discover)(\/|$)/, 'members'],
    [/^\/(builder|investor|profile|albums|profile-setup)(\/|$)/, 'profile'],
    [/^\/directory(\/|$)/, 'directory'],
    [/^\/(trusted|discover\/trusted|discover\/certified)(\/|$)/, 'services'],
    [/^\/(farms|discover\/farms)(\/|$)/, 'farms'],
    [/^\/dining(\/|$)/, 'dining'],
    [/^\/health(\/|$)/, 'health'],
    [/^\/talents(\/|$)/, 'talents'],
    [/^\/(opportunities|project|bounties)(\/|$)/, 'opportunities'],
    [/^\/(market|discover\/market)(\/|$)/, 'marketplace'],
    [/^\/(events|cowork)(\/|$)/, 'events'],
    [/^\/(feed|news|media)(\/|$)/, 'feed'],
    [/^\/notifications(\/|$)/, 'notifications'],
    [/^\/leaderboard(\/|$)/, 'leaderboard'],
    [/^\/community(\/|$)/, 'community'],
    [/^\/messages(\/|$)/, 'messages'],
    [/^\/courses(\/|$)/, 'courses'],
    [/^\/dashboard(\/|$)/, 'dashboard'],
    [/^\/(hub|home)(\/|$)/, 'hub'],
    [/^\/admin(\/|$)/, 'staff'],
    [/^\/(settings|feedback)(\/|$)/, 'settings'],
];

/**
 * The section a path is part of. `isOn(flag)` says whether a feature is on:
 * a section whose feature is off isn't named (the page is "unavailable"),
 * so the crumb never mentions a switched-off feature.
 */
// Where a page goes when its section's feature is off but its own isn't:
// course authoring is in the dashboard, and in Courses without it.
const FALLBACKS = [[/^\/dashboard\/(courses|builder\/(new-course|course\/))/, 'courses']];

export function sectionOf(pathname, isOn = () => true) {
    const path = typeof pathname === 'string' && pathname ? pathname : '/';
    const match = RULES.find(([pattern]) => pattern.test(path));
    const id = match ? match[1] : 'settings';
    const flag = SECTIONS[id][0];
    if (!flag || isOn(flag)) return id;
    const fallback = FALLBACKS.find(([pattern, other]) => pattern.test(path) && isOn(SECTIONS[other][0]));
    return fallback ? fallback[1] : 'settings';
}

/**
 * The i18n key of a section's crumb. `ticketsOnly`: a store build, where the
 * wallet is Tickets (utils/storeBuild.js); there, membership (and a wallet
 * settings link, which is unavailable) are in Settings, not Tickets.
 */
export function crumbKey(section, { ticketsOnly = false, pathname = '' } = {}) {
    if (section === 'wallet' && ticketsOnly) return String(pathname).startsWith('/settings/') ? 'lk.sections.settings' : 'lk.sections.tickets';
    return 'lk.sections.' + (SECTIONS[section] ? section : 'settings');
}

/**
 * What the crumb says, first match wins: `label`, the chrome's own text
 * (the guest chrome's Events, Wallet or Account); `pageKey`, the page's own
 * (chrome.js, usePageCrumb); else its section's. A store build's wallet is
 * Tickets whoever names it. Returns { label } or { key } (an i18n key).
 */
export function resolveCrumb({ label, pageKey, section, ticketsOnly = false, pathname = '' }) {
    if (label != null) return { label };
    if (pageKey) return { key: ticketsOnly && pageKey === 'lk.sections.wallet' ? 'lk.sections.tickets' : pageKey };
    return { key: crumbKey(section, { ticketsOnly, pathname }) };
}

/**
 * The section a business or farm listing is in, by what it is rather than
 * the path it was opened at: a farm, a dining venue (a restaurant, café or
 * bar), a health or wellness place, or a service. Null while it isn't known, or when that section's
 * feature is off (the crumb then stays the path's).
 */
export function listingSection(listing, isOn = () => true) {
    if (!listing?.type) return null;
    const id = listing.type === 'FARM' ? 'farms' : categorySection(listing.category);
    return isOn(SECTIONS[id][0]) ? id : null;
}

/** A section's own page (one path segment): no back key unless it was pushed. */
export const isSectionHome = (pathname) => String(pathname || '/').split('/').filter(Boolean).length <= 1;

/**
 * Where back goes when there's no history to go back through (the page was
 * opened from a link or a notification): one level up in Settings, Staff
 * and the dashboard, otherwise the section's home.
 */
// Pages whose level up isn't a page of its own: a course's builder pages
// lead to the builder, the builder and a new course to My courses, a lesson
// to its course.
const PARENTS = [
    [/^\/dashboard\/builder\/course\/([^/]+)\/(extras|lesson\/[^/]+)\/?$/, (m) => `/dashboard/builder/course/${m[1]}`],
    [/^\/dashboard\/builder\/(course\/[^/]+|new-course)\/?$/, () => '/dashboard/courses'],
    [/^\/courses\/([^/]+)\/lesson\/[^/]+\/?$/, (m) => `/courses/${m[1]}`],
];

export function parentPath(pathname, isOn = () => true) {
    for (const [pattern, to] of PARENTS) {
        const m = String(pathname || '').match(pattern);
        if (m) return to(m);
    }
    const parts = String(pathname || '/').split('/').filter(Boolean);
    if (parts.length >= 3 && ['settings', 'admin', 'dashboard'].includes(parts[0])) return '/' + parts.slice(0, -1).join('/');
    const home = SECTIONS[sectionOf(pathname, isOn)][1];
    return home === pathname ? '/directory' : home;
}

const DIRECTORY_FLAGS = ['directory'];

/**
 * The "…" sheet when the page offers nothing of its own: two shortcut tiles
 * and "Report something". Icons are lucide names; labels are i18n keys.
 * Nothing refers to a feature that's off.
 */
export function defaultActions(section, isOn = () => true) {
    const tiles = [];
    if (section === 'events' && isOn('events')) tiles.push({ id: 'savedEvents', labelKey: 'lk.actions.savedEvents', icon: 'Bookmark', to: '/events?tab=saved' });
    else if (DIRECTORY_FLAGS.every(isOn)) tiles.push({ id: 'savedListings', labelKey: 'lk.actions.savedListings', icon: 'Bookmark', to: '/directory/saved' });
    if (isOn('members')) tiles.push({ id: 'findMembers', labelKey: 'lk.actions.findMembers', icon: 'Users', to: '/members' });
    const commands = isOn('feedback') ? [{ id: 'report', labelKey: 'lk.actions.report', icon: 'Flag', to: '/feedback', report: true }] : [];
    return { titleKey: 'lk.actions.more', tiles, commands };
}

// The drawer's tile tones (the study's iconTones), by navPages id.
const TILE_TONES = {
    directory: 'leaf', events: 'fig', wallet: 'leaf', marketplace: 'sand', members: 'leaf', community: 'rose',
    farms: 'leaf', trusted: 'sky', dining: 'sand', health: 'rose', talent: 'fig', opportunities: 'gold', hub: 'sky', messages: 'sky',
    profile: 'rose', feed: 'fig', notifications: 'gold', courses: 'fig', dashboard: 'sky', leaderboard: 'gold',
    settings: 'sand',
};
export const tileTone = (id) => TILE_TONES[id] || 'sky';
