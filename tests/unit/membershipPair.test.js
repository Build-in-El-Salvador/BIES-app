import test from 'node:test';
import assert from 'node:assert/strict';
import { membershipPairRequest } from '../../src/utils/membershipPair.js';

test('website pairing survives the Android callback and stays scoped to its application', () => {
    const id = 'cb6f25cb-935a-46a8-8b85-46834144b84b';
    const site = 'https://buildinelsalvador.com';
    const current = new URL('https://app.buildinelsalvador.com/membership-pair.html');
    current.search = new URLSearchParams({ id, site, op:'signer-operation', result:'signed-response' });
    assert.deepEqual(membershipPairRequest(current), { site, id });
    current.pathname = '/events';
    assert.equal(membershipPairRequest(current), null);
    current.pathname = '/membership-pair.html';
    current.searchParams.set('site', 'https://example.invalid');
    assert.equal(membershipPairRequest(current), null);
    current.searchParams.set('site', site);
    current.searchParams.set('id', '');
    assert.equal(membershipPairRequest(current), null);
});
