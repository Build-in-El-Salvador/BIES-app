import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvedDirectly, callOver, canToggleStep, currentStep, decisionMessage, decisionProfile, detailsChanges, languageLabel, statusChoices, statusKey, stepState, transcriptMissing } from './explorerSteps.js';

test('the final decision uses the same score as the application header, including zero', () => {
    const app = { profile: { score: 86 }, crm: { score: { score: 0 } } };
    assert.equal(decisionProfile(app).score, 0);
    assert.equal(decisionProfile({ ...app, crm: null }).score, 86);
});

const NOW = Date.parse('2026-12-21T18:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600e3).toISOString();
const states = (app, transcript) => [1, 2, 3, 4, 5, 6].map((n) => stepState(app, n, transcript, NOW));

test('a call is over at its Calendly end, else half an hour after it starts, and never once canceled', () => {
    assert.equal(callOver({ callStartAt: hoursAgo(1) }, NOW), true);
    assert.equal(callOver({ callStartAt: hoursAgo(0.25) }, NOW), false);
    assert.equal(callOver({ callStartAt: hoursAgo(2), callEndAt: hoursAgo(-1) }, NOW), false);
    assert.equal(callOver({ callStartAt: hoursAgo(2), callCanceledAt: hoursAgo(3) }, NOW), false);
    assert.equal(callOver({}, NOW), false);
});

test('the steps follow the application from the screening to the welcome', () => {
    assert.deepEqual(states({ status: 'interview' }), ['now', 'next', 'next', 'next', 'next', 'next']);
    assert.deepEqual(states({ status: 'awaiting' }), ['now', 'next', 'next', 'next', 'next', 'next']);
    assert.deepEqual(states({ status: 'review' }), ['done', 'now', 'next', 'next', 'next', 'next']);
    // Staff took the interview over: the team decides.
    assert.equal(currentStep({ status: 'interview', withStaff: true }, false, NOW), 2);
    const booked = { status: 'scheduled', callStartAt: hoursAgo(-24) };
    assert.deepEqual(states(booked), ['done', 'done', 'now', 'next', 'next', 'next']);
    const called = { status: 'scheduled', callStartAt: hoursAgo(2) };
    assert.deepEqual(states(called), ['done', 'done', 'done', 'now', 'next', 'next']);
    assert.deepEqual(states(called, true), ['done', 'done', 'done', 'done', 'now', 'next']);
    assert.deepEqual(states({ ...called, status: 'approved' }, true), ['done', 'done', 'done', 'done', 'done', 'now']);
    assert.equal(currentStep({ ...called, status: 'approved', introducedAt: hoursAgo(1) }, true, NOW), 7);
});

test('a missing transcript stays loud after the decision; without a booked call it is only skipped', () => {
    const approved = { status: 'approved', callStartAt: hoursAgo(30) };
    assert.equal(stepState(approved, 4, false, NOW), 'now');
    assert.equal(transcriptMissing(approved, false, NOW), true);
    assert.equal(transcriptMissing(approved, true, NOW), false);
    // Had the call another way (no Calendly booking): nothing says it's missing.
    assert.equal(stepState({ status: 'approved' }, 4, false, NOW), 'skipped');
    assert.equal(transcriptMissing({ status: 'approved' }, false, NOW), false);
    // The list says afterCall, an application afterCallAt.
    assert.equal(transcriptMissing({ status: 'declined', afterCall: true, callStartAt: hoursAgo(5) }, false, NOW), true);
    assert.equal(transcriptMissing({ status: 'declined', callStartAt: hoursAgo(5) }, false, NOW), false);
});

test('a contact correction contains only the fields edited in that sheet', () => {
    assert.deepEqual(['', 'en', 'es'].map(languageLabel), ['unknown', 'en', 'es']);
    const original = { name: 'Ana', email: 'ana@example.test', language: '' };
    assert.deepEqual(detailsChanges(original, { ...original, name: 'Ana M.' }), { name: 'Ana M.' });
    assert.deepEqual(detailsChanges(original, { ...original, email: 'ANA@example.test', language: 'en' }), { language: 'en' });
});

test('booking and transcript combinations keep actions in the appropriate steps', () => {
    const bookings = [{}, { callStartAt: hoursAgo(-1) }, { callStartAt: hoursAgo(1) },
        { callStartAt: hoursAgo(1), callCanceledAt: hoursAgo(2) }];
    for (const booking of bookings) {
        for (const hasTranscript of [false, true]) {
            const over = booking === bookings[2];
            const scheduledStep = hasTranscript ? 5 : over ? 4 : 3;
            const cases = [
                [{ status: 'awaiting' }, 1], [{ status: 'interview' }, 1], [{ status: 'interview', withStaff: true }, 2],
                [{ status: 'review' }, 2], [{ status: 'scheduled' }, scheduledStep], [{ status: 'approved' }, 6],
                [{ status: 'approved', introducedAt: hoursAgo(1) }, 7], [{ status: 'declined' }, 2],
                [{ status: 'declined', afterCall: true }, 5], [{ status: 'not_yet' }, 2], [{ status: 'not_yet', afterCallAt: hoursAgo(1) }, 5],
            ];
            for (const [record, current] of cases) {
                const app = { ...record, ...booking };
                assert.equal(currentStep(app, hasTranscript, NOW), current);
                for (let n = 1; n <= 6; n++) {
                    let expected = n < current ? 'done' : n === current ? 'now' : 'next';
                    if (['declined', 'not_yet'].includes(app.status) && n >= current) expected = n > current ? 'off' : app.status === 'declined' ? 'declined' : 'notyet';
                    if (n === 4 && current > 4 && !hasTranscript) expected = over ? 'now' : 'skipped';
                    assert.equal(stepState(app, n, hasTranscript, NOW), expected);
                    const allowed = ['done', 'skipped'].includes(expected) || (n === 5 && app.status === 'scheduled' && n > current);
                    assert.equal(canToggleStep(app, n, expected), allowed);
                    assert.equal(canToggleStep({ ...app, introduction: 'Draft' }, n, expected), allowed || (expected === 'next' && n === 6));
                }
            }
        }
    }
});

test('a decline ends the steps where it was made', () => {
    assert.deepEqual(states({ status: 'declined' }), ['done', 'declined', 'off', 'off', 'off', 'off']);
    const afterCall = { status: 'declined', afterCallAt: hoursAgo(1), callStartAt: hoursAgo(3) };
    assert.deepEqual(states(afterCall, true), ['done', 'done', 'done', 'done', 'declined', 'off']);
    assert.deepEqual(states(afterCall, false), ['done', 'done', 'done', 'now', 'declined', 'off']);
});

test('"Not yet" stops the steps where it was decided, with its own mark', () => {
    assert.deepEqual(states({ status: 'not_yet' }), ['done', 'notyet', 'off', 'off', 'off', 'off']);
    const afterCall = { status: 'not_yet', afterCallAt: hoursAgo(1), callStartAt: hoursAgo(3) };
    assert.deepEqual(states(afterCall, true), ['done', 'done', 'done', 'done', 'notyet', 'off']);
    assert.deepEqual(states(afterCall, false), ['done', 'done', 'done', 'now', 'notyet', 'off']);
});

test('a status says when staff have the interview, and when the call link hasn’t reached them', () => {
    assert.equal(statusKey('interview'), 'interview');
    assert.equal(statusKey('interview', true), 'withStaff');
    assert.deepEqual(['', 'held', 'failed', undefined].map((link) => statusKey('scheduled', false, link)), ['scheduled', 'linkHeld', 'linkFailed', 'scheduled']);
    assert.equal(statusKey('approved', false, 'held'), 'approved');
});

test('only someone declined or "Not yet" can have their status changed, to anything but what it is', () => {
    assert.deepEqual(statusChoices('declined'), ['notyet', 'approve', 'invite']);
    assert.deepEqual(statusChoices('not_yet'), ['approve', 'invite', 'decline']);
    for (const status of ['awaiting', 'interview', 'review', 'scheduled', 'approved']) assert.deepEqual(statusChoices(status), []);
});

test('a decision shows its own message, never the one an earlier or later decision sent', () => {
    const at = (m) => new Date(NOW + m * 60e3).toISOString();
    const link = { id: 'link', decision: true, createdAt: at(0) }, reply = { id: 'reply', decision: false, createdAt: at(1) }, notYet = { id: 'notYet', decision: true, createdAt: at(2) };
    const app = { messages: [link, reply, notYet] };
    assert.equal(decisionMessage(app, at(0), at(2)), link);
    assert.equal(decisionMessage(app, at(2)), notYet);
    // Declined quietly a minute after "Not yet": nothing went.
    assert.equal(decisionMessage(app, at(3)), undefined);
    // The call link marked as sent by hand, then a message after the call.
    assert.equal(decisionMessage({ messages: [notYet] }, at(0), at(2)), undefined);
    assert.equal(decisionMessage({}, null), undefined);
});

test('someone approved straight from Declined at review had no call link', () => {
    assert.equal(approvedDirectly({ status: 'approved', decidedAt: hoursAgo(1), afterCallAt: hoursAgo(1) }), true);
    assert.equal(approvedDirectly({ status: 'approved', decidedAt: hoursAgo(9), afterCallAt: hoursAgo(1) }), false);
    assert.equal(approvedDirectly({ status: 'scheduled', decidedAt: hoursAgo(1), afterCallAt: null }), false);
});
