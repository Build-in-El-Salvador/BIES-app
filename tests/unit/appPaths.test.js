/**
 * Whether a page is in this copy of the app (src/utils/appPaths.js): a
 * notification about a page the store app leaves out (messages, points,
 * bounties) opens the notifications instead.
 *
 * Run: npm run test:unit   (node --test; no network)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { afterSignInPath, pathAvailable, pathOrNotifications, isAppPath, NOTIFICATIONS_PATH } from '../../src/utils/appPaths.js';
import { scopeFlags } from '../../src/config/appScope.js';
import { DEFAULT_FLAGS } from '../../src/config/featureSlugs.js';

const app = scopeFlags({ ...DEFAULT_FLAGS }, true);
const web = { ...DEFAULT_FLAGS };
const member = scopeFlags({...DEFAULT_FLAGS}, true, true);

test('in the store app, its own pages open', () => {
    for (const path of ['/feed?post=abc', '/builder/123', '/farms/x', '/trusted/y', '/talents/z', '/opportunities/p',
        '/events/e', '/events', '/notifications', '/settings/notifications', '/admin/reports', '/albums/a', '/home', '/directory']) {
        assert.equal(pathAvailable(path, app), true, path);
        assert.equal(pathOrNotifications(path, app), path);
    }
});

test('in the store app, pages it leaves out open the notifications', () => {
    for (const path of ['/messages', '/leaderboard', '/bounties', '/bounties/b1', '/wallet', '/access/CODE', '/join/CODE',
        '/dashboard', '/dashboard/messages', '/media', '/news/x', '/market/n', '/courses/c', '/cowork']) {
        assert.equal(pathAvailable(path, app), false, path);
        assert.equal(pathOrNotifications(path, app), NOTIFICATIONS_PATH, path);
    }
});

test('on the website, every page whose feature is on', () => {
    assert.equal(pathOrNotifications('/courses/c1', web), '/courses/c1');
    assert.equal(pathOrNotifications('/messages', web), '/messages');
    assert.equal(pathOrNotifications('/courses/c1', { ...web, courses: false }), NOTIFICATIONS_PATH);
    // A page under two sections needs both.
    assert.equal(pathAvailable('/dashboard/messages', { ...web, messages: false }), false);
    assert.equal(pathAvailable('/dashboard/events', { ...web, events: false }), false);
    assert.equal(pathAvailable('/dashboard/following', web), true);
});

test('with Notifications switched off too, a tapped notice opens the app', () => {
    const off = { ...web, notifications: false };
    assert.equal(pathOrNotifications('/notifications', off), '/');
    assert.equal(pathOrNotifications('/courses/c1', { ...off, courses: false }), '/');
    assert.equal(pathOrNotifications('/events/e1', off), '/events/e1');
});

test('a farm, a dining place or a business needs the switch its page checks', () => {
    assert.equal(pathOrNotifications('/farms/f1', { ...web, farms: false }), NOTIFICATIONS_PATH);
    assert.equal(pathAvailable('/farms', { ...web, farms: false }), false);
    assert.equal(pathAvailable('/dining', { ...web, dining: false }), false);
    assert.equal(pathAvailable('/health', { ...web, health: false }), false);
    assert.equal(pathAvailable('/health/new', { ...web, directories: false }), false);
    assert.equal(pathAvailable('/health', { ...web, dining: false, services: false }), true);
    assert.equal(pathAvailable('/trusted', { ...web, services: false }), false);
    assert.equal(pathAvailable('/trusted/new', { ...web, services: false }), false);
    // A business's own page (or a dining place's) opens while the directories are on.
    assert.equal(pathAvailable('/trusted/b1', { ...web, services: false }), true);
    assert.equal(pathAvailable('/trusted/b1/', { ...web, directories: false }), false);
    assert.equal(pathAvailable('/farms/f1', { ...web, services: false, dining: false }), true);
});

test('a section is matched whole, with any query, hash or trailing slash', () => {
    assert.equal(pathAvailable('/eventsx', { ...web, events: false }), true);
    assert.equal(pathAvailable('/events/?tab=mine', { ...web, events: false }), false);
    assert.equal(pathAvailable('/events#top', { ...web, events: false }), false);
    assert.equal(pathAvailable('/messages/', app), false);
});

test('only in-app paths', () => {
    for (const bad of ['https://evil.example/x', '//evil.example/x', '/\\evil.example', 'feed', '', null, undefined, 42]) {
        assert.equal(isAppPath(bad), false, String(bad));
        assert.equal(pathOrNotifications(bad, web), NOTIFICATIONS_PATH);
    }
});

test('a private member build opens the conversation named in a message alert', () => {
    assert.equal(pathAvailable('/messages?contact=friend', member, true), true);
    assert.equal(pathAvailable('/dashboard/messages', app, true), false);
});

test('sign-in returns to a local shared page or Directory', () => {
    assert.equal(afterSignInPath(), '/directory');
    assert.equal(afterSignInPath({pathname:'/home'}), '/directory');
    assert.equal(afterSignInPath({pathname:'/login/nostr'}), '/directory');
    assert.equal(afterSignInPath({pathname:'//example.com'}), '/directory');
    assert.equal(afterSignInPath({pathname:'/events/e', search:'?register=1', hash:'#tickets'}), '/events/e?register=1#tickets');
});
