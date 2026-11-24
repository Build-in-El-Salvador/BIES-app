import test from 'node:test';
import assert from 'node:assert/strict';
import { bech32 } from '@scure/base';
import { scannedPayment } from '../../src/utils/scannedPayment.js';

const invoice = bech32.encode('lnbc10n', Array(111).fill(4), 8000);
const lnurl = url => bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(url)), 2000);
test('a camera payment normalizes supported Lightning QR formats', () => {
    assert.equal(scannedPayment('LIGHTNING:' + invoice), invoice);
    assert.equal(scannedPayment('bitcoin:bc1qexample?amount=0.01&lightning=' + invoice), invoice);
    assert.equal(scannedPayment('alice@example.com'), 'alice@example.com');
    const url = lnurl('https://example.com/lnurl-pay');
    assert.equal(scannedPayment(url.toUpperCase()), url.toUpperCase());
});
test('unrelated or malformed QR payloads cannot become a payment', () => {
    for (const value of [invoice.slice(0, -1), 'bitcoin:bc1qexample', 'https://example.com', 'nsec1example',
        'nostr+walletconnect://test', lnurl('file:///private'), 'bitcoin:?lightning=' + invoice + '&lightning=' + invoice]) {
        assert.equal(scannedPayment(value), null);
    }
});
