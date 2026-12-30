import test from 'node:test';
import assert from 'node:assert/strict';
import { callEnded, canDecide, chatUrl, leadCanDo, leadChoices, leadStep, leadStepState, leadTag, monthChoices, monthYear, shortUrl, shownNumber, socialUrl } from './mediaLeadFormat.js';

test('a lead’s tag says where it is', () => {
    assert.deepEqual(leadTag({ status: 'awaiting' }), ['form', undefined]);
    assert.deepEqual(leadTag({ status: 'screening', withStaff: false }), ['buildy', 'ongoing']);
    assert.deepEqual(leadTag({ status: 'screening', withStaff: true }), ['withStaff', 'warm']);
    assert.equal(leadTag({ status: 'scheduled' })[0], 'linkSent');
    assert.deepEqual(leadTag({ status: 'scheduled', linkPending: 'held' }), ['linkHeld', 'warm']);
    assert.deepEqual(leadTag({ status: 'scheduled', linkPending: 'failed' }), ['linkFailed', 'declined']);
    assert.equal(leadTag({ status: 'scheduled', callStartAt: '2027-01-05T15:00:00Z' })[0], 'booked');
    assert.equal(leadTag({ status: 'scheduled', callStartAt: '2027-01-05T15:00:00Z', callCanceledAt: '2027-01-04T15:00:00Z' })[0], 'linkSent');
    assert.deepEqual(leadTag({ status: 'won' }), ['won', 'good']);
});

test('a call is over when it ends, unless it was canceled', () => {
    const lead = { callStartAt: '2027-01-05T15:00:00Z', callEndAt: '2027-01-05T15:30:00Z' };
    assert.equal(callEnded(lead, Date.parse('2027-01-05T15:10:00Z')), false);
    assert.equal(callEnded(lead, Date.parse('2027-01-05T15:31:00Z')), true);
    assert.equal(callEnded({ ...lead, callCanceledAt: 'x' }, Date.parse('2027-01-06T00:00:00Z')), false);
    assert.equal(callEnded({}), false);
});

test('their Instagram or link opens safely, or stays text', () => {
    assert.equal(socialUrl('@test.clinic'), 'https://www.instagram.com/test.clinic/');
    assert.equal(socialUrl('instagram.com/testclinic'), 'https://instagram.com/testclinic');
    assert.equal(socialUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
    for (const text of ['javascript:alert(1)', 'testclinic', 'we have none', 'https://user@evil.example', 'http://localhost/x', '']) assert.equal(socialUrl(text), '', text);
});

test('a page Buildy opened is named briefly', () => {
    assert.equal(shortUrl('https://www.instagram.com/testclinic/'), 'instagram.com/testclinic');
    assert.equal(shortUrl('https://testclinic.com/'), 'testclinic.com');
    assert.equal(shortUrl('not a url'), 'not a url');
});

test('numbers and months read naturally', () => {
    assert.equal(shownNumber('+50370001111'), '+503 7000 1111');
    assert.equal(shownNumber('+15550001111'), '+15550001111');
    assert.equal(chatUrl('+503 7000 1111'), 'https://wa.me/50370001111');
    assert.equal(monthYear('2027-02', 'en'), 'February 2027');
    assert.equal(monthYear('', 'en'), '');
});

test('the start month is picked from this month on, and keeps the one chosen', () => {
    const now = new Date(2026, 11, 30);
    assert.deepEqual(monthChoices('2027-02', now).slice(0, 3), ['2026-12', '2027-01', '2027-02']);
    assert.equal(monthChoices('2027-02', now).length, 18);
    assert.equal(monthChoices('2025-01', now)[0], '2025-01');
});

const NOW = Date.parse('2027-01-05T12:00:00Z');
const steps = (lead) => [1, 2, 3, 4].map((n) => leadStepState(lead, n, NOW)).join(' ');
const before = { callStartAt: '2027-01-06T15:00:00Z', callEndAt: '2027-01-06T15:30:00Z' }, after = { callStartAt: '2027-01-04T15:00:00Z', callEndAt: '2027-01-04T15:30:00Z' };

test('the four steps follow the lead', () => {
    assert.equal(steps({ status: 'awaiting' }), 'now next next next');
    assert.equal(steps({ status: 'screening', withStaff: false }), 'now next next next');
    assert.equal(steps({ status: 'screening', withStaff: true }), 'done now next next');
    assert.equal(steps({ status: 'review' }), 'done now next next');
    assert.equal(steps({ status: 'scheduled' }), 'done done now next');
    assert.equal(steps({ status: 'scheduled', ...before }), 'done done now next');
    assert.equal(steps({ status: 'scheduled', ...after }), 'done done done now');
    // A canceled call can still be booked again.
    assert.equal(steps({ status: 'scheduled', ...after, callCanceledAt: '2027-01-03T15:00:00Z' }), 'done done now next');
    assert.equal(steps({ status: 'won' }), 'done done done done');
    assert.equal(leadStep({ status: 'won' }), 5);
});

test('a closed lead stops where it was decided', () => {
    assert.equal(steps({ status: 'declined' }), 'done declined off off');
    assert.equal(steps({ status: 'not_yet', closedAt: null }), 'done notyet off off');
    assert.equal(steps({ status: 'not_yet', closedAt: '2027-01-04T16:00:00Z' }), 'done done done notyet');
    assert.equal(steps({ status: 'lost' }), 'done done done declined');
});

test('the team can change its mind about a closed lead, and only that', () => {
    assert.deepEqual(leadChoices({ status: 'not_yet', closedAt: null }), ['approve', 'decline', 'review']);
    assert.deepEqual(leadChoices({ status: 'not_yet', closedAt: 'x' }), ['won', 'lost', 'approve', 'review']);
    for (const status of ['awaiting', 'screening', 'review', 'scheduled']) assert.deepEqual(leadChoices({ status }), []);
    for (const status of ['won', 'lost', 'declined']) assert.ok(!leadChoices({ status }).includes(status) && leadChoices({ status }).includes('review'));
});

test('a link to a sheet opens it only when there is something to do', () => {
    assert.equal(canDecide({ status: 'screening', withStaff: false }), false);
    assert.equal(leadCanDo({ status: 'screening', withStaff: false }, 'approve'), false);
    assert.equal(leadCanDo({ status: 'review' }, 'decline'), true);
    assert.equal(leadCanDo({ status: 'scheduled' }, 'notyet'), true);
    assert.equal(leadCanDo({ status: 'scheduled' }, 'approve'), false);
    assert.equal(leadCanDo({ status: 'declined' }, 'approve'), true);
    assert.equal(leadCanDo({ status: 'won' }, 'approve'), false);
    assert.equal(leadCanDo({ status: 'review' }, 'remindcall'), false);
    assert.equal(leadCanDo({ status: 'scheduled', canRemindCall: true }, 'remindcall'), true);
    assert.equal(leadCanDo({ status: 'review' }, 'delete'), false);
});
