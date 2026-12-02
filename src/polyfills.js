import { Buffer } from 'buffer';

// Polyfill Buffer
if (typeof window !== 'undefined') {
    window.Buffer = Buffer;

    // Polyfill global
    if (typeof window.global === 'undefined') {
        window.global = window;
    }
}

// crypto.randomUUID arrived in Safari 15.4; the app supports iOS 15.0.
if (typeof crypto !== 'undefined' && typeof crypto.randomUUID !== 'function' && typeof crypto.getRandomValues === 'function') {
    crypto.randomUUID = () => {
        const b = crypto.getRandomValues(new Uint8Array(16));
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    };
}

// More of what arrived after iOS 15.0 (the app's minimum), used by the app or
// its libraries (marked uses .at()): without them those pages crash there.
// Array/String/TypedArray .at() and Array findLast/findLastIndex and
// Object.hasOwn arrived in Safari 15.4; AbortSignal.timeout in Safari 16.
const define = (target, name, value) => {
    if (target && typeof target[name] !== 'function') {
        Object.defineProperty(target, name, { value, writable: true, configurable: true });
    }
};
function at(index) {
    const n = Math.trunc(index) || 0;
    const i = n < 0 ? this.length + n : n;
    return i < 0 || i >= this.length ? undefined : this[i];
}
const TypedArray = typeof Int8Array !== 'undefined' ? Object.getPrototypeOf(Int8Array.prototype) : null;
for (const proto of [Array.prototype, String.prototype, TypedArray]) define(proto, 'at', at);
define(Array.prototype, 'findLast', function findLast(fn, thisArg) {
    for (let i = this.length - 1; i >= 0; i -= 1) if (fn.call(thisArg, this[i], i, this)) return this[i];
    return undefined;
});
define(Array.prototype, 'findLastIndex', function findLastIndex(fn, thisArg) {
    for (let i = this.length - 1; i >= 0; i -= 1) if (fn.call(thisArg, this[i], i, this)) return i;
    return -1;
});
define(Object, 'hasOwn', (object, key) => Object.prototype.hasOwnProperty.call(object, key));
if (typeof AbortSignal !== 'undefined' && typeof AbortController !== 'undefined') {
    define(AbortSignal, 'timeout', (ms) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), ms);
        return controller.signal;
    });
}
