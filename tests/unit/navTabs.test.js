/**
 * The bottom bar's tabs (src/config/navPages.js): pages whose feature is off
 * drop out, and the default bar fills the slots they leave.
 *
 * Run: npm run test:unit   (node --test; no network)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { canPin, pageEnabled, hubLayout, HUB_APPS, moveApp, visibleTabs, DEFAULT_BOTTOM_NAV, NAV_PAGES, NAV_PAGES_BY_ID, MENU_PAGES, menuPages, sanitizeTabs, restoreTabs, savedTabs } from '../../src/config/navPages.js';

const ids = (pages) => pages.map((p) => p.id);
const allOn = () => true;
const offFlags = (...flags) => (p) => !p.flag || !flags.includes(p.flag);

test('the default bar opens Directory, Events, Wallet, Marketplace and Members', () => {
    assert.deepEqual(DEFAULT_BOTTOM_NAV, ['directory', 'events', 'wallet', 'marketplace', 'members']);
    assert.deepEqual(ids(visibleTabs(DEFAULT_BOTTOM_NAV, allOn)), DEFAULT_BOTTOM_NAV);
    assert.deepEqual(sanitizeTabs(undefined), DEFAULT_BOTTOM_NAV);
});

test("a member's own bar stays as they set it while its features are on", () => {
    const bar = ['opportunities', 'events', 'members'];
    assert.deepEqual(ids(visibleTabs(bar, allOn)), bar);
});

test('switched-off pages give their slots to the default bar', () => {
    // The old default bar (its Discover is Opportunities now), in the store app (projects, events, media, dashboard off)
    const bar = sanitizeTabs(['feed', 'discover', 'events', 'media', 'dashboard']);
    const shown = ids(visibleTabs(bar, offFlags('projects', 'events', 'media', 'dashboard')));
    assert.deepEqual(shown, ['feed', 'directory', 'wallet', 'marketplace']);
});

test('an unavailable marketplace tab gives its slot to Opportunities', () => {
    assert.deepEqual(ids(visibleTabs(DEFAULT_BOTTOM_NAV, offFlags('marketplace'))), ['directory', 'events', 'wallet', 'members','opportunities']);
});

test('a deliberately short bar is not padded', () => {
    assert.deepEqual(ids(visibleTabs(['farms', 'trusted'], allOn)), ['farms', 'trusted']);
    assert.deepEqual(ids(visibleTabs(['farms', 'events'], offFlags('events'))), ['farms', 'directory']);
});

test('an old saved default bar becomes the new one; one chosen since is kept', () => {
    const old = ['feed', 'members', 'farms', 'trusted', 'profile'];
    assert.deepEqual(restoreTabs(old), DEFAULT_BOTTOM_NAV);
    // Picking those tabs now: kept as they are, then and when read back.
    assert.deepEqual(sanitizeTabs(old), old);
    assert.deepEqual(restoreTabs(savedTabs(old)), old);
    assert.deepEqual(restoreTabs(savedTabs(['hub', 'talent'])), ['hub', 'talent']);
});

test('Profile is a tab members can choose, not in the default bar', () => {
    assert.equal(DEFAULT_BOTTOM_NAV.includes('profile'), false);
    assert.deepEqual(sanitizeTabs(['farms', 'profile', 'feed']), ['farms', 'profile', 'feed']);
    assert.deepEqual(sanitizeTabs(['hub', 'profile']), ['hub', 'profile']);
    assert.equal(NAV_PAGES_BY_ID.profile.path, '/profile');
});

test('a saved Home tab becomes Hub in the same position, including on older devices', () => {
    assert.deepEqual(restoreTabs(['events', 'home', 'hub', 'wallet', 'v2']), ['events', 'hub', 'wallet']);
    assert.deepEqual(hubLayout({pins:['home','members']}).pins, ['members']);
    assert.deepEqual(sanitizeTabs([null, {}, 'constructor', 'events']), ['events']);
});

test('a saved Discover tab is the Opportunities tab now', () => {
    assert.equal(NAV_PAGES_BY_ID.opportunities.path, '/opportunities');
    assert.equal(NAV_PAGES_BY_ID.opportunities.flag, 'projects');
    assert.equal(NAV_PAGES_BY_ID.discover, undefined);
    assert.deepEqual(sanitizeTabs(['feed', 'discover', 'members']), ['feed', 'opportunities', 'members']);
    assert.deepEqual(restoreTabs(savedTabs(['discover', 'talent'])), ['opportunities', 'talent']);
    // Once, not twice, when both are there.
    assert.deepEqual(sanitizeTabs(['discover', 'opportunities', 'feed']), ['opportunities', 'feed']);
});

test('Talents is a tab members can choose, at /talents', () => {
    assert.equal(NAV_PAGES_BY_ID.talent.path, '/talents');
    assert.deepEqual(sanitizeTabs(['talent', 'profile']), ['talent', 'profile']);
});

test('the Hub lists every other available page once and starts with a short sidebar', () => {
    assert.deepEqual(new Set(HUB_APPS), new Set(NAV_PAGES.map(page => page.id).filter(id => id !== 'hub')));
    const { pins, order, view } = hubLayout();
    assert.equal(new Set(order).size, order.length);
    assert.equal(view, 'grid');
    assert.deepEqual(pins, ['members', 'events', 'profile']);
    assert.equal(HUB_APPS.includes('hub'), false);
});

test('saved layouts retain their view, append new pages, and accept an empty sidebar', () => {
    const { order, pins, view } = hubLayout({order:['events', 'gone', 'events'], pins:[], view:'list'});
    assert.equal(order[0], 'events');
    assert.equal(order.length, HUB_APPS.length);
    assert.deepEqual(pins, []);
    assert.equal(view, 'list');
    assert.deepEqual(moveApp(['members','events','feed'], 'members', 'feed'), ['events','feed','members']);
    assert.deepEqual(hubLayout({pins:['admin','feedback','members','settings','members']}).pins, ['members', 'settings']);
    // Settings can be pinned (the design study's "Pin Settings"); Feedback and Staff stay at the menu's foot.
    assert.equal(canPin('settings'), true);
    assert.equal(canPin('feedback'), false);
    assert.equal(canPin('admin'), false);
});

test('the app catalog respects staff roles and feature availability', () => {
    assert.equal(pageEnabled(NAV_PAGES_BY_ID.admin, {}, {}), false);
    assert.equal(pageEnabled(NAV_PAGES_BY_ID.admin, {}, {role:'MOD'}), true);
    assert.equal(pageEnabled(NAV_PAGES_BY_ID.admin, {}, {isAdmin:true}), true);
    assert.equal(pageEnabled(NAV_PAGES_BY_ID.news, {news:false}, {isAdmin:true}), false);
});

test("the side menu leaves out pages whose feature is off", () => {
    const shown = ids(menuPages(MENU_PAGES, offFlags('events', 'media', 'news', 'messages', 'zaps', 'points', 'dashboard', 'courses', 'cowork', 'marketplace', 'bounties')));
    assert.deepEqual(shown, ['profile', 'hub', 'feed', 'members', 'directory', 'trusted', 'dining', 'health', 'farms', 'talent', 'opportunities', 'notifications']);
});
