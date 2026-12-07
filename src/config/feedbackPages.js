// The pages a report can be about (Report / Feedback, src/pages/Feedback.jsx),
// in the order the form lists them, with the paths that are part of each. The
// form starts on the page the member came from (pageFromPath); admins see
// the page by the same name (AdminFeedback.jsx). Labels: feedback.pages.<id>.
// `flags:` pages show only while every one of those features is on (in this copy of the app).
// The server takes any id of this shape (feedback.controller.ts), so a page
// added here needs nothing there.
export const FEEDBACK_PAGES = [
    { id: 'hub', paths: ['/hub', '/home'], flags: ['hub'] },
    { id: 'directory', paths: ['/directory'], flags: ['directory'] },
    { id: 'feed', paths: ['/feed'], flags: ['feed'] },
    { id: 'members', paths: ['/members', '/discover', '/builder', '/builders', '/investor', '/investors'], flags: ['members'] },
    { id: 'profile', paths: ['/profile', '/albums'] },
    { id: 'farms', paths: ['/farms', '/discover/farms'], flags: ['directories', 'farms'] },
    { id: 'trusted', paths: ['/trusted', '/discover/trusted', '/discover/certified'], flags: ['directories', 'services'] },
    { id: 'dining', paths: ['/dining'], flags: ['directories', 'dining'] },
    { id: 'health', paths: ['/health'], flags: ['directories', 'health'] },
    { id: 'talent', paths: ['/talents'], flags: ['talent'] },
    { id: 'opportunities', paths: ['/opportunities', '/project'], flags: ['projects'] },
    { id: 'market', paths: ['/market'], flags: ['marketplace'] },
    { id: 'events', paths: ['/events'], flags: ['events'] },
    { id: 'community', paths: ['/community'], flags: ['community'] },
    { id: 'messages', paths: ['/messages'], flags: ['messages'] },
    { id: 'wallet', paths: ['/wallet', '/settings/wallet'], flags: ['wallet'] },
    { id: 'notifications', paths: ['/notifications'], flags: ['notifications'] },
    { id: 'settings', paths: ['/settings'] },
    { id: 'signin', paths: ['/login', '/signup', '/invite', '/join', '/access'] },
    { id: 'other', paths: [] },
];

export const FEEDBACK_PAGE_IDS = FEEDBACK_PAGES.map((page) => page.id);

/**
 * The page a path is part of (the longest path that matches), or '' when it
 * isn't one of them (the form then asks).
 * @param {string} pathname
 */
export function pageFromPath(pathname) {
    if (typeof pathname !== 'string' || !pathname) return '';
    let best = { id: '', length: 0 };
    for (const page of FEEDBACK_PAGES) {
        for (const path of page.paths) {
            const matches = pathname === path || pathname.startsWith(`${path}/`);
            if (matches && path.length > best.length) best = { id: page.id, length: path.length };
        }
    }
    return best.id;
}
