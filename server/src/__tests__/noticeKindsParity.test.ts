import { describe, expect, it } from 'vitest';
import { noticeShown as serverShown } from '../services/noticeKinds';
// @ts-expect-error the app's module is plain JS
import { noticeShown as appShown } from '../../../src/utils/noticeKinds.js';

// The server's unread count, badge and pushes must hide exactly what the app's
// Notifications list hides, so the two copies of the rules can't drift apart.
const TYPES = ['NEW_MESSAGE', 'COMMUNITY_MESSAGE', 'POST_LIKE', 'POST_COMMENT', 'COMMENT_REPLY', 'LEVEL_UP', 'BADGE_EARNED',
    'EVENT_RSVP', 'ZAP_RECEIVED', 'DECK_REQUEST', 'PROJECT_UPDATE', 'BOUNTY_PAID', 'VOUCHER_REDEEMED', 'FOLLOW', 'SYSTEM', 'MENTION'];
const LINKS = [undefined, '/feed', '/members/abc', '/community?channel=general-chat', '/messages?group=g-1', '/farms/f1', '/trusted/t1',
    '/dining/d1', '/talents/t1', '/opportunities/o1', '/market/m1', '/courses/c1', '/events/e1', '/leaderboard', '/dashboard', '/hub'];
const SLUGS = ['directory', 'hub', 'community', 'feed', 'members', 'notifications', 'services', 'dining', 'farms', 'directories',
    'talent', 'points', 'events', 'messages', 'zaps', 'feedback', 'projects', 'marketplace', 'dashboard', 'courses'];
const allOn = Object.fromEntries(SLUGS.map((s) => [s, true]));

describe('notice rules: server and app agree', () => {
    it('for every kind, link, switch turned off and build', () => {
        const disagreements: string[] = [];
        for (const type of TYPES) for (const link of LINKS) for (const off of [null, ...SLUGS]) for (const native of [false, true]) {
            const flags = off ? { ...allOn, [off]: false } : allOn;
            const notice = { type, data: JSON.stringify(link ? { link } : {}) };
            const server = serverShown(notice, flags as never, native);
            const app = appShown(notice, flags, native);
            if (server !== app) disagreements.push(`${type} ${link ?? '-'} off=${off ?? '-'} native=${native}: server ${server}, app ${app}`);
        }
        expect(disagreements).toEqual([]);
    });
});
