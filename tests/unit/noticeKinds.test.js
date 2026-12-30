/**
 * Which of the app's own notifications this copy of the app shows
 * (src/utils/noticeKinds.js): none about a switched-off, retired or
 * left-out feature.
 *
 * Run: npm run test:unit   (node --test; no network)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { newestNoticeAt, noticeData, noticeFeature, noticeShown, relayNoticeKeys } from '../../src/utils/noticeKinds.js';
import { DEFAULT_FLAGS } from '../../src/config/featureSlugs.js';

test('opening a list acknowledges only the newest row actually displayed', () => {
    const older = '2026-12-21T12:00:00.001Z';
    const newer = '2026-12-21T12:00:00.002Z';
    assert.equal(newestNoticeAt([]), null);
    assert.equal(newestNoticeAt([{ createdAt: older }, { createdAt: newer }]), newer);
});

test('each account keeps its own relay read items and last-seen time', () => {
    const saved = new Map();
    const a = relayNoticeKeys('a'), b = relayNoticeKeys('b');
    saved.set(a.seen, 10);
    saved.set(a.read, ['reaction']);
    assert.equal(saved.get(b.seen), undefined);
    assert.equal(saved.get(b.read), undefined);
    assert.equal(relayNoticeKeys('a').seen, 'bies_notif_seen:a');
});

const on = { ...DEFAULT_FLAGS };
const notice = (type, data = {}) => ({ type, data: JSON.stringify(data) });

test('every kind shows while its feature is on', () => {
    for (const type of ['FOLLOW', 'PROFILE_VIEW', 'NEW_MESSAGE', 'COMMUNITY_MESSAGE', 'POST_LIKE', 'POST_COMMENT',
        'COMMENT_REPLY', 'LEVEL_UP', 'EVENT_RSVP', 'SYSTEM']) {
        assert.equal(noticeShown(notice(type), on), true, type);
    }
});

test('a notice about a switched-off feature is left out', () => {
    const cases = [
        ['NEW_MESSAGE', 'messages'], ['COMMUNITY_MESSAGE', 'community'], ['POST_LIKE', 'feed'], ['COMMENT_LIKE', 'feed'],
        ['POST_COMMENT', 'feed'], ['COMMENT_REPLY', 'feed'], ['LEVEL_UP', 'points'], ['BADGE_EARNED', 'points'],
        ['EVENT_RSVP', 'events'], ['ZAP_RECEIVED', 'zaps'], ['DECK_REQUEST', 'projects'], ['PROJECT_UPDATE', 'projects'],
    ];
    for (const [type, slug] of cases) {
        assert.equal(noticeShown(notice(type), { ...on, [slug]: false }), false, type);
        assert.equal(noticeShown(notice(type), { ...on, [slug === 'feed' ? 'events' : 'feed']: false }), true, type);
    }
});

test('course notices belong to Courses', () => {
    const approved = notice('SYSTEM', { courseId: 'c1' });
    assert.equal(noticeFeature(approved), 'courses');
    assert.equal(noticeShown(approved, on), true);
    assert.equal(noticeShown(approved, { ...on, courses: false }), false);
    assert.equal(noticeFeature(notice('SYSTEM')), null);
});

test('retired bounty and voucher notices never show', () => {
    for (const type of ['BOUNTY_SUBMISSION', 'BOUNTY_AWARDED', 'BOUNTY_PAID', 'BOUNTY_REFUNDED', 'BOUNTY_CANCELLED', 'VOUCHER_REDEEMED']) {
        assert.equal(noticeShown(notice(type), { ...on, bounties: true }), false, type);
    }
});

test('the store app leaves out pitch-deck, investment and zap notices', () => {
    for (const type of ['DECK_REQUEST', 'DECK_APPROVED', 'INVESTMENT_INTEREST', 'WATCHLIST_ADD', 'PROJECT_VIEW', 'ZAP_RECEIVED']) {
        assert.equal(noticeShown(notice(type), on, true), false, type);
        assert.equal(noticeShown(notice(type), on, false), true, type);
    }
});

test("a notice whose page isn't here is left out", () => {
    const farm = notice('SYSTEM', { link: '/farms/f1', listingId: 'f1' });
    assert.equal(noticeShown(farm, on), true);
    assert.equal(noticeShown(farm, { ...on, farms: false }), false);
    assert.equal(noticeShown(notice('SYSTEM', { link: '/admin/reports' }), on), true);
    // Another site's address is never a page here, and decides nothing.
    assert.equal(noticeShown(notice('FOLLOW', { link: 'https://example.com' }), on), true);
});

test('data as a string, an object, or broken', () => {
    assert.deepEqual(noticeData({ data: '{"a":1}' }), { a: 1 });
    assert.deepEqual(noticeData({ data: { a: 1 } }), { a: 1 });
    assert.deepEqual(noticeData({ data: '{' }), {});
    assert.deepEqual(noticeData({ data: 'null' }), {});
    assert.equal(noticeShown(null, on), false);
});
