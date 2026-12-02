import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewOwnerStatus } from './previewOwner.js';

test("a shared business's owner badge shows only when the preview says", () => {
    assert.equal(previewOwnerStatus({ section: 'trusted', memberVerified: true }), 'verified');
    assert.equal(previewOwnerStatus({ section: 'trusted', memberVerified: false }), 'unverified');
    // Signed out, the preview doesn't say: no badge, rather than a wrong "unverified".
    assert.equal(previewOwnerStatus({ section: 'trusted' }), null);
    assert.equal(previewOwnerStatus({ section: 'farms', memberVerified: false }), null);
    assert.equal(previewOwnerStatus(null), null);
});
