import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryTone, channelName, dayLabel, hiddenContact, matchesAll, moveTarget } from './chatFormat.js';

test('day chips are relative for today and yesterday, US order otherwise', () => {
    const now = new Date(2026, 11, 1, 15, 0).getTime();
    assert.equal(dayLabel(new Date(2026, 11, 1, 8, 0), now), 'Today');
    assert.equal(dayLabel(new Date(2026, 10, 30, 23, 0), now), 'Yesterday');
    assert.equal(dayLabel(new Date(2026, 10, 28, 9, 0), now), 'Sat, Nov 28');
    assert.equal(dayLabel(new Date(2025, 10, 28, 9, 0), now), 'Fri, Nov 28, 2025');
    assert.equal(dayLabel(new Date(2026, 11, 1), now, { today: 'Hoy' }), 'Hoy');
});

test('slug-like channel names read as words; typed names stay as typed', () => {
    assert.equal(channelName('building-projects'), 'Building projects');
    assert.equal(channelName('introductions'), 'Introductions');
    assert.equal(channelName('Welcome & guide'), 'Welcome & guide');
    assert.equal(channelName('AI Chat'), 'AI Chat');
});

test('categories get the study tones, others cycle', () => {
    assert.equal(categoryTone({ id: 'start' }), 'gold');
    assert.equal(categoryTone({ id: 'clubs' }), 'leaf');
    assert.equal(categoryTone({ id: 'new-one' }, 7), 'sky');
});

test('search matches every word across fields, ignoring accents', () => {
    assert.ok(matchesAll('lucia cafe', 'Lucía Flores', 'Shall we meet at the café?'));
    assert.ok(!matchesAll('mara', 'Lucía Flores', 'Hello'));
    assert.ok(matchesAll('', 'anything'));
});

test('moving one place up or down gives the item to land before', () => {
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    assert.deepEqual(moveTarget(list, 'b', -1), { beforeId: 'a' });
    assert.deepEqual(moveTarget(list, 'b', 1), { beforeId: 'd' });
    assert.deepEqual(moveTarget(list, 'c', 1), { beforeId: null });
    assert.equal(moveTarget(list, 'a', -1), null);
    assert.equal(moveTarget(list, 'd', 1), null);
});

test("someone hidden from Members isn't offered in Messages unless they're connected to me", () => {
    assert.equal(hiddenContact({ id: 'a', name: 'Ana', unlisted: true }), true);
    assert.equal(hiddenContact({ id: 'a', name: 'Ana', unlisted: true, userId: 'u1', following: true }), false);
    assert.equal(hiddenContact({ id: 'b', name: 'Ben', userId: 'u2' }), false);
    assert.equal(hiddenContact({ id: 'g-1', name: 'Group', group: true }), false);
});
