import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callOver, canToggleStep, currentStep, decisionProfile, detailsChanges, languageLabel, stepState, transcriptMissing } from './explorerSteps.js';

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
                [{ status: 'declined', afterCall: true }, 5],
            ];
            for (const [record, current] of cases) {
                const app = { ...record, ...booking };
                assert.equal(currentStep(app, hasTranscript, NOW), current);
                for (let n = 1; n <= 6; n++) {
                    let expected = n < current ? 'done' : n === current ? 'now' : 'next';
                    if (app.status === 'declined' && n >= current) expected = n === current ? 'declined' : 'off';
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
