import test from 'node:test';
import assert from 'node:assert/strict';

// The app supports iOS 15.0; these arrived in 15.4–16. Remove them, load the polyfills, check they behave.
test('iOS 15 polyfills: at, findLast, findLastIndex, Object.hasOwn, AbortSignal.timeout', async () => {
    const saved = { at: Array.prototype.at, sat: String.prototype.at, fl: Array.prototype.findLast, fli: Array.prototype.findLastIndex, ho: Object.hasOwn, to: AbortSignal.timeout };
    delete Array.prototype.at; delete String.prototype.at; delete Array.prototype.findLast; delete Array.prototype.findLastIndex; delete Object.hasOwn; delete AbortSignal.timeout;
    try {
        await import('../../src/polyfills.js?fresh=' + Date.now());
        assert.equal([1, 2, 3].at(-1), 3);
        assert.equal([1, 2, 3].at(5), undefined);
        assert.equal('abc'.at(-1), 'c');
        assert.equal([1, 2, 3, 4].findLast((n) => n % 2 === 1), 3);
        assert.equal([1, 2, 3, 4].findLastIndex((n) => n > 9), -1);
        assert.equal(Object.hasOwn({ a: 1 }, 'a'), true);
        const signal = AbortSignal.timeout(5);
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(signal.aborted, true);
    } finally {
        Object.defineProperty(Array.prototype, 'at', { value: saved.at, writable: true, configurable: true });
        Object.defineProperty(String.prototype, 'at', { value: saved.sat, writable: true, configurable: true });
        Object.defineProperty(Array.prototype, 'findLast', { value: saved.fl, writable: true, configurable: true });
        Object.defineProperty(Array.prototype, 'findLastIndex', { value: saved.fli, writable: true, configurable: true });
        Object.defineProperty(Object, 'hasOwn', { value: saved.ho, writable: true, configurable: true });
        Object.defineProperty(AbortSignal, 'timeout', { value: saved.to, writable: true, configurable: true });
    }
});
