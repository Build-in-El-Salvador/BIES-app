import test from 'node:test';
import assert from 'node:assert/strict';
import { mayReload } from '../../src/utils/lazyPage.js';

const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

test('a failed page reloads the app once, then not again within 30 seconds', () => {
    const s = store();
    assert.equal(mayReload(s, 1_000_000), true);
    assert.equal(mayReload(s, 1_010_000), false); // still failing after the reload, other pages notwithstanding
    assert.equal(mayReload(s, 1_031_000), true);  // a later deploy reloads again
});

test('without storage it never reloads', () => {
    const broken = { getItem() { throw new Error('off'); }, setItem() { throw new Error('off'); } };
    assert.equal(mayReload(broken, 5), false);
});
