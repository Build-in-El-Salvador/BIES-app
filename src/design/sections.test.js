/**
 * The app bar's crumb, back key and "…" defaults (src/design/sections.js).
 *
 * Run: npm run test:unit   (node --test; no network)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { crumbKey, defaultActions, isSectionHome, listingSection, parentPath, resolveCrumb, sectionOf } from './sections.js';

const off = (...flags) => (flag) => !flags.includes(flag);

test('the crumb names the section, not the page', () => {
    assert.equal(sectionOf('/events/abc'), 'events');
    assert.equal(sectionOf('/events/propose/abc'), 'events');
    assert.equal(sectionOf('/trusted/abc/edit'), 'services');
    assert.equal(sectionOf('/farms/new'), 'farms');
    assert.equal(sectionOf('/market/naddr1xyz'), 'marketplace');
    assert.equal(sectionOf('/directory'), 'directory');
});

test('profiles, followers and albums are Profile; the list is Members', () => {
    assert.equal(sectionOf('/members'), 'members');
    assert.equal(sectionOf('/members/u1/followers'), 'profile');
    assert.equal(sectionOf('/members/u1/following'), 'profile');
    assert.equal(sectionOf('/members/u1/network'), 'profile');
    assert.equal(sectionOf('/builder/u1'), 'profile');
    assert.equal(sectionOf('/albums/a1'), 'profile');
});

test('every wallet step is Wallet, including its settings and membership', () => {
    for (const path of ['/wallet', '/settings/wallet', '/settings/wallet/recovery', '/settings/wallet/backup', '/settings/wallet/connected', '/settings/membership', '/membership-connect'])
        assert.equal(sectionOf(path), 'wallet', path);
    assert.equal(sectionOf('/settings/privacy'), 'settings');
});

test('feedback, staff, courses and unknown pages', () => {
    assert.equal(sectionOf('/feedback'), 'settings');
    assert.equal(sectionOf('/admin/users'), 'staff');
    assert.equal(sectionOf('/courses/c1/lesson/l1'), 'courses');
    assert.equal(sectionOf('/dashboard/builder/course/c1'), 'dashboard');
    assert.equal(sectionOf('/no-such-page'), 'settings');
    assert.equal(crumbKey('events'), 'lk.sections.events');
    assert.equal(crumbKey('nope'), 'lk.sections.settings');
    assert.equal(crumbKey('wallet'), 'lk.sections.wallet');
    assert.equal(crumbKey('wallet', { ticketsOnly: true }), 'lk.sections.tickets');
    assert.equal(crumbKey('events', { ticketsOnly: true }), 'lk.sections.events');
    assert.equal(crumbKey('wallet', { ticketsOnly: true, pathname: '/settings/membership' }), 'lk.sections.settings');
    assert.equal(crumbKey('wallet', { pathname: '/settings/membership' }), 'lk.sections.wallet');
});

test('a switched-off feature is never named in the crumb', () => {
    assert.equal(sectionOf('/market', off('marketplace')), 'settings');
    assert.equal(sectionOf('/events/abc', off('events')), 'settings');
    assert.equal(sectionOf('/members/u1/followers', off('members')), 'profile');
});

test('section homes have no back key', () => {
    assert.equal(isSectionHome('/directory'), true);
    assert.equal(isSectionHome('/settings'), true);
    assert.equal(isSectionHome('/events/abc'), false);
    assert.equal(isSectionHome('/settings/privacy'), false);
});

test('back without history goes up a level in Settings, else to the section home', () => {
    assert.equal(parentPath('/settings/wallet/recovery'), '/settings/wallet');
    assert.equal(parentPath('/admin/buildy/jobs'), '/admin/buildy');
    assert.equal(parentPath('/settings/privacy'), '/settings');
    assert.equal(parentPath('/events/abc'), '/events');
    assert.equal(parentPath('/trusted/abc'), '/trusted');
    assert.equal(parentPath('/builder/u1'), '/profile');
});

test('course authoring is in Courses while the dashboard is off', () => {
    assert.equal(sectionOf('/dashboard/courses'), 'dashboard');
    assert.equal(sectionOf('/dashboard/courses', off('dashboard')), 'courses');
    assert.equal(sectionOf('/dashboard/builder/course/c1/lesson/l1', off('dashboard')), 'courses');
    assert.equal(sectionOf('/dashboard/analytics', off('dashboard')), 'settings');
    assert.equal(sectionOf('/dashboard/courses', off('dashboard', 'courses')), 'settings');
    assert.equal(parentPath('/dashboard/courses', off('dashboard')), '/courses');
});

test("back without history from a course's pages goes to the page they belong to", () => {
    assert.equal(parentPath('/dashboard/builder/course/c1/lesson/l1'), '/dashboard/builder/course/c1');
    assert.equal(parentPath('/dashboard/builder/course/c1/lesson/new'), '/dashboard/builder/course/c1');
    assert.equal(parentPath('/dashboard/builder/course/c1/extras'), '/dashboard/builder/course/c1');
    assert.equal(parentPath('/dashboard/builder/course/c1'), '/dashboard/courses');
    assert.equal(parentPath('/dashboard/builder/new-course'), '/dashboard/courses');
    assert.equal(parentPath('/courses/c1/lesson/l1'), '/courses/c1');
    assert.equal(parentPath('/dashboard/analytics'), '/dashboard');
});

test('the "…" defaults: saved, members and a report, each only while its feature is on', () => {
    const ids = (a) => [...a.tiles, ...a.commands].map((x) => x.id);
    assert.deepEqual(ids(defaultActions('directory')), ['savedListings', 'findMembers', 'report']);
    assert.deepEqual(ids(defaultActions('events')), ['savedEvents', 'findMembers', 'report']);
    assert.deepEqual(ids(defaultActions('directory', off('members', 'feedback'))), ['savedListings']);
    assert.deepEqual(ids(defaultActions('settings', off('directory'))), ['findMembers', 'report']);
    assert.equal(defaultActions('directory').titleKey, 'lk.actions.more');
});

test("the crumb: the chrome's own, else the page's, else the section's", () => {
    const section = 'services';
    assert.deepEqual(resolveCrumb({ section }), { key: 'lk.sections.services' });
    assert.deepEqual(resolveCrumb({ section, pageKey: 'lk.sections.dining' }), { key: 'lk.sections.dining' });
    assert.deepEqual(resolveCrumb({ section, pageKey: null }), { key: 'lk.sections.services' });
    assert.deepEqual(resolveCrumb({ section, pageKey: '' }), { key: 'lk.sections.services' });
    // The guest chrome's Account wins over a page's Settings.
    assert.deepEqual(resolveCrumb({ label: 'Account', pageKey: 'lk.sections.settings', section: 'settings' }), { label: 'Account' });
    assert.deepEqual(resolveCrumb({ label: '', section }), { label: '' });
});

test('in a store build the wallet is Tickets, whoever names it', () => {
    assert.deepEqual(resolveCrumb({ section: 'wallet', ticketsOnly: true }), { key: 'lk.sections.tickets' });
    assert.deepEqual(resolveCrumb({ section: 'settings', pageKey: 'lk.sections.wallet', ticketsOnly: true }), { key: 'lk.sections.tickets' });
    assert.deepEqual(resolveCrumb({ section: 'settings', pageKey: 'lk.sections.wallet' }), { key: 'lk.sections.wallet' });
    assert.deepEqual(resolveCrumb({ section: 'wallet', ticketsOnly: true, pathname: '/settings/membership/pending', pageKey: 'lk.sections.settings' }),
        { key: 'lk.sections.settings' });
});

test("a listing's section is what it is, not the path it was opened at", () => {
    assert.equal(listingSection({ type: 'PROVIDER', category: 'cafe' }), 'dining');
    assert.equal(listingSection({ type: 'PROVIDER', category: 'restaurant' }), 'dining');
    assert.equal(listingSection({ type: 'PROVIDER', category: 'tech' }), 'services');
    assert.equal(listingSection({ type: 'FARM' }), 'farms');
    assert.equal(listingSection(null), null);
    assert.equal(listingSection({ type: 'PROVIDER', category: 'bar' }, off('dining')), null);
    // Health & wellness: every health kind, and the "health" places had before.
    assert.equal(listingSection({ type: 'PROVIDER', category: 'dentist' }), 'health');
    assert.equal(listingSection({ type: 'PROVIDER', category: 'health' }), 'health');
    assert.equal(listingSection({ type: 'PROVIDER', category: 'beauty' }), 'services');
    assert.equal(listingSection({ type: 'PROVIDER', category: 'clinic' }, off('health')), null);
});

test('Health is a section of its own, with its own home and switch', () => {
    assert.equal(sectionOf('/health'), 'health');
    assert.equal(sectionOf('/health/new'), 'health');
    assert.equal(sectionOf('/health', off('health')), 'settings');
    assert.equal(parentPath('/health/new'), '/health');
});
