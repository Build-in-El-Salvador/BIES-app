// node --test noteFilter.test.mjs: the word filter the proxy applies to what
// members write (noteFilter.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REFUSED, refusal } from './noteFilter.js';

const ID = 'a'.repeat(64);
const event = (kind, content, tags = []) => ['EVENT', { id: ID, kind, content, tags }];

test('a Feed post with words the rules forbid is refused; a clean one passes', () => {
    assert.deepEqual(refusal(event(1, 'kill yourself')), ['OK', ID, false, REFUSED]);
    assert.equal(refusal(event(1, 'Good morning')), null);
});

test('a marketplace listing is screened in its description and its title, summary, place and topics', () => {
    const clean = [['d', 'bike'], ['title', 'Bike for sale'], ['summary', 'Barely used'], ['location', 'San Salvador'], ['t', 'bikes']];
    assert.equal(refusal(event(30402, 'Red, 21 gears.', clean)), null);
    assert.deepEqual(refusal(event(30402, 'Hijo de puta.', clean)), ['OK', ID, false, REFUSED]);
    for (const name of ['title', 'summary', 'location', 't']) {
        const tags = clean.map((tag) => (tag[0] === name ? [name, 'faggots'] : tag));
        assert.deepEqual(refusal(event(30402, 'Red, 21 gears.', tags)), ['OK', ID, false, REFUSED], name);
    }
    // Other tags aren't text members read (an image link, its id).
    assert.equal(refusal(event(30402, 'Red.', [['d', 'faggots'], ['image', 'https://example.test/faggots.jpg']])), null);
});

test('other kinds and other messages pass', () => {
    assert.equal(refusal(event(7, 'kill yourself')), null);
    assert.equal(refusal(['REQ', 'sub', { kinds: [1] }]), null);
    assert.equal(refusal(['EVENT', null]), null);
});
