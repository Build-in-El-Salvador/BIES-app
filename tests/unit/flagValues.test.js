import test from 'node:test';
import assert from 'node:assert/strict';
import { CLOSED_FLAGS, cleanFlags, flagsFrom } from '../../src/config/flagValues.js';
import { FEATURE_SLUGS, RETIRED_SLUGS } from '../../src/config/featureSlugs.js';

test('only known switches with true/false values are kept', () => {
    assert.deepEqual(cleanFlags({ directory: false, feed: true, wallet: 'no', madeUp: true, hub: 1 }), { directory: false, feed: true });
});

test('an answer with no known switches is ignored', () => {
    for (const answer of [null, undefined, '', '<html>Bad gateway</html>', [], {}, { madeUp: true }, { directory: 'false' }]) {
        assert.equal(cleanFlags(answer), null, JSON.stringify(answer));
    }
});

test('nothing known: every feature is off', () => {
    assert.equal(flagsFrom(null), CLOSED_FLAGS);
    for (const slug of FEATURE_SLUGS) assert.equal(CLOSED_FLAGS[slug], false, slug);
});

test('a known answer fills the rest from the defaults, and retired features stay off', () => {
    const flags = flagsFrom({ directory: false, media: true, bounties: true });
    assert.equal(flags.directory, false);
    assert.equal(flags.feed, true);  // missing from the answer: on
    assert.equal(flags.hub, false);  // Hub is off unless switched on
    for (const slug of RETIRED_SLUGS) assert.equal(flags[slug], false, slug);
});
