/**
 * Secrets the phone app keeps between launches, in the iOS Keychain or the
 * Android Keystore: the session's refresh token, a pasted Nostr key, the
 * remote signer's (NIP-46) client key and bunker, a wallet (NWC) link, and
 * the tokens of a sign-out made offline.
 *
 * The rest of the app reads them synchronously, so the Keychain is read into
 * memory once before the app renders (loadSecureStore, from main.jsx), and
 * every change is written through to it. Items stay on this device: no iCloud
 * sync, and not in a backup restored to another phone.
 *
 * Outside the native secure store (a browser or the unit tests) each item stays where it always was: the refresh token in
 * localStorage and a pasted key in sessionStorage, which ends with the tab;
 * the remote signer and wallet in localStorage.
 */

import { LIVE_MEMBERS, MEMBER_TEST } from '../config/featureFlags.js';
import { isNativePlatform } from '../utils/platform.js';

const FALLBACK = {
    refresh: { storage: () => localStorage, key: 'bies_refresh' },
    nsec: { storage: () => sessionStorage, key: 'bies_sk_session' },
    nip46Sk: { storage: () => localStorage, key: 'bies_nip46_client_sk' },
    nip46Bunker: { storage: () => localStorage, key: 'bies_nip46_bunker' },
    ticketLinks: { storage: () => sessionStorage, key: 'bies_ticket_links' },
    nwc: { storage: () => localStorage, key: 'bies_nwc_uri' },
    // Sign-outs the server hasn't heard about yet: they hold the session's
    // tokens until it has (session.js).
    logoutPending: { storage: () => localStorage, key: 'bies_logout_pending' },
};

// iOS keeps Keychain items after the app is deleted. Marked in localStorage,
// which is deleted with the app, so a fresh install starts signed out.
const INSTALL_MARK = 'bies_installed';
const LOAD_TIMEOUT_MS = 3000;

let keychain = null;
let opening = null;
let flushing = null;
let retryTimer = null;
let started = false;
const pending = new Map();
const cache = new Map();

function fallback(name) {
    const { storage, key } = FALLBACK[name];
    try {
        return { store: storage(), key };
    } catch {
        return null;
    }
}

async function openKeychain() {
    const { SecureStorage, KeychainAccess } = await import('@aparajita/capacitor-secure-storage');
    await SecureStorage.setKeyPrefix(MEMBER_TEST && !LIVE_MEMBERS ? 'bies_member_test_' : 'bies_');
    await SecureStorage.setSynchronize(false);
    await SecureStorage.setDefaultKeychainAccess(KeychainAccess.afterFirstUnlockThisDeviceOnly);
    if (!localStorage.getItem(INSTALL_MARK)) {
        if (MEMBER_TEST) {
            for (const name of Object.keys(FALLBACK)) await SecureStorage.removeItem(name);
        } else {
            await SecureStorage.clear();
        }
    }
    // iOS can return null for reads while protected data is inaccessible.
    // A known, non-secret item distinguishes that from a genuinely absent key.
    const probe = 'readCheck';
    if (await SecureStorage.getItem(probe) !== '1') {
        await SecureStorage.setItem(probe, '1');
        if (await SecureStorage.getItem(probe) !== '1') throw new Error('Keychain is locked');
    }
    const values = {};
    for (const name of Object.keys(FALLBACK)) {
        values[name] = await SecureStorage.getItem(name);
    }
    if (await SecureStorage.getItem(probe) !== '1') throw new Error('Keychain is locked');
    localStorage.setItem(INSTALL_MARK, '1');
    return { SecureStorage, values };
}

function retryLater() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
        retryTimer = null;
        if (keychain) flushSecureWrites();
        else loadSecureStore();
    }, 5000);
    retryTimer?.unref?.();
}

function removeLegacy(name) {
    const old = fallback(name);
    try { old?.store.removeItem(old.key); } catch { /* unavailable */ }
}

// Serialize writes so a slow older write cannot replace a rotated token or
// resurrect a key removed during logout. Failed writes stay queued.
export function flushSecureWrites() {
    if (!keychain || !pending.size) return Promise.resolve(!pending.size);
    if (!flushing) {
        flushing = (async () => {
            while (pending.size) {
                const [name, value] = pending.entries().next().value;
                if (value === null) await keychain.removeItem(name);
                else await keychain.setItem(name, value);
                if (pending.get(name) === value) {
                    pending.delete(name);
                    removeLegacy(name);
                }
            }
            return true;
        })().catch(() => { retryLater(); return false; }).finally(() => {
            flushing = null;
            if (pending.size && !retryTimer) flushSecureWrites();
        });
    }
    return flushing;
}

async function hydrate() {
    const {SecureStorage, values} = await openKeychain();
    for (const [name, value] of Object.entries(values)) {
        if (pending.has(name)) continue;
        if (value) {
            cache.set(name, value);
            removeLegacy(name);
        } else {
            const old = fallback(name);
            const legacy = old?.store.getItem(old.key);
            if (legacy) {
                cache.set(name, legacy);
                pending.set(name, legacy);
            }
        }
    }
    keychain = SecureStorage;
    flushSecureWrites();
}

// Bound the launch wait, while allowing a late Keychain read to finish.
export async function loadSecureStore() {
    if (!isNativePlatform() || keychain) return true;
    started = true;
    if (!opening) {
        opening = hydrate().then(() => true).catch(() => {
            retryLater();
            return false;
        }).finally(() => { opening = null; });
    }
    let timer;
    try {
        return await Promise.race([opening, new Promise(resolve => {
            timer = setTimeout(() => resolve(false), LOAD_TIMEOUT_MS);
        })]);
    } finally { clearTimeout(timer); }
}

function usesKeychain() {
    return isNativePlatform() && (started || MEMBER_TEST);
}

export async function secureRead(name) {
    if (usesKeychain() && !keychain && !pending.has(name)) {
        if (!(await loadSecureStore())) throw new Error('Device secure storage is temporarily unavailable');
    }
    return secureGet(name);
}

export function secureGet(name) {
    if (usesKeychain()) return cache.get(name) ?? null;
    const old = fallback(name);
    return old ? old.store.getItem(old.key) : null;
}

function queueWrite(name, value) {
    pending.set(name, value);
    if (keychain) flushSecureWrites();
    else loadSecureStore();
}

export function secureSet(name, value) {
    if (usesKeychain()) {
        cache.set(name, value);
        queueWrite(name, value);
        return;
    }
    const old = fallback(name);
    try { old?.store.setItem(old.key, value); } catch { /* storage full or unavailable */ }
}

export function secureRemove(name) {
    cache.delete(name);
    if (usesKeychain()) queueWrite(name, null);
    removeLegacy(name);
}
