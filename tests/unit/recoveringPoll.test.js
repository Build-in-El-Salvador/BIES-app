import test from 'node:test';
import assert from 'node:assert/strict';
import { createPoll, retryAfterMs, temporaryFailure } from '../../src/utils/recoveringPoll.js';

test('coalesces overlapping signals, respects Retry-After and stops on teardown', async t => {
    t.mock.timers.enable({apis:['Date','setTimeout']});
    const { promise, reject } = Promise.withResolvers();
    let reads = 0;
    const poll = createPoll(async () => {
        if (++reads === 1) await promise;
        return 18_000;
    });
    poll.wake();
    t.mock.timers.tick(0);
    for (let i = 0; i < 8; i++) poll.wake();
    assert.equal(reads, 1);
    reject(Object.assign(Error(), { status:429, retryAfterMs:15_000 }));
    await new Promise(resolve => setImmediate(resolve));
    poll.wake();
    t.mock.timers.tick(14_999);
    assert.equal(reads, 1);
    t.mock.timers.tick(1);
    assert.equal(reads, 2);
    poll.close();
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(60_000);
    assert.equal(reads, 2);
});

test('a background signal can wake a sleeping poll, while a denied request waits for an explicit retry', async t => {
    t.mock.timers.enable({apis:['Date','setTimeout']});
    let reads = 0;
    const poll = createPoll(async () => {
        if (++reads === 2) throw Object.assign(Error(), {status:403});
        return null;
    });
    poll.wake();
    t.mock.timers.tick(0);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(50_000);
    assert.equal(reads, 1);
    poll.wake();
    t.mock.timers.tick(0);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(50_000);
    assert.equal(reads, 2);
    poll.close();
});

test('distinguishes transport failures from access decisions and reads both HTTP delay formats', () => {
    assert.equal(temporaryFailure({status:401}),false);
    assert.equal(temporaryFailure({status:403}),false);
    for (const status of [undefined,408,429,503]) assert.equal(temporaryFailure({status}),true);
    assert.equal(retryAfterMs('120'),120_000);
    assert.equal(retryAfterMs('Wed, 21 Oct 2015 07:28:00 GMT', Date.UTC(2015,9,21,7,27)),60_000);
    assert.equal(retryAfterMs('invalid'),0);
});
