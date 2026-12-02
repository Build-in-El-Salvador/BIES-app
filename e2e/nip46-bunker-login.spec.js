import { test, expect } from '@playwright/test';
import { startMockRelay, mockRelayPort } from './helpers/mockRelay.js';
import { startMockBunker } from './helpers/mockBunker.js';

/**
 * NIP-46 bunker:// paste login + session persistence.
 *
 * A mock relay (in-process, no whitelist) carries the kind-24133 traffic and
 * a mock bunker plays Amber/nsecBunker. The persistence test proves the
 * hardening work: the NIP-46 session now lives in localStorage, so a brand
 * new browser context restored from storageState can still reach the signer
 * (the AuthContext warm-up pings the bunker through reconnect()).
 */

let relay;
let bunker;

test.beforeAll(async () => {
    relay = startMockRelay(mockRelayPort(7799));
    bunker = await startMockBunker(relay.url);
});

test.afterAll(async () => {
    await bunker?.close();
    await relay?.close();
});

test.describe('NIP-46 bunker login', () => {
    test('paste bunker:// URI → login → session survives a fresh context', async ({ page, browser }) => {
        test.setTimeout(120_000);

        await page.goto('/login/nostr'); // /login starts with email
        await page.click('.mode-tab:has-text("Remote")');
        // Desktop defaults to the paste view; make sure it's active
        await page.click('.mode-tab:has-text("Paste bunker URI")');

        await page.fill('input[placeholder="bunker://… or name@domain.com"]', bunker.bunkerUri());
        await page.click('button:has-text("Login with Remote Signer")');

        // Backend challenge is signed by the mock bunker → JWT → app
        await page.waitForURL(/\/directory$/, { timeout: 60_000 }); // sign-in lands on the Directory

        // The bunker served connect + get_public_key + sign_event(27235)
        const methods = bunker.requests.map(r => r.method);
        expect(methods).toContain('connect');
        expect(methods).toContain('get_public_key');
        expect(methods).toContain('sign_event');

        // Session persisted to localStorage (the hardening under test)
        const stored = await page.evaluate(() => ({
            clientSk: localStorage.getItem('bies_nip46_client_sk'),
            bunkerPointer: localStorage.getItem('bies_nip46_bunker'),
            method: localStorage.getItem('bies_login_method'),
        }));
        expect(stored.clientSk).toBeTruthy();
        expect(stored.bunkerPointer).toContain(bunker.pubkey);
        expect(stored.method).toBe('bunker');

        // ── Fresh context from storageState (simulates browser restart) ──
        const state = await page.context().storageState();
        const requestCountBefore = bunker.requests.length;

        const context2 = await browser.newContext({ storageState: state });
        const page2 = await context2.newPage();
        await page2.goto('/feed');

        // Still authenticated (JWT) …
        await expect(page2).toHaveURL(/\/feed/);
        // …and the AuthContext bunker warm-up reconnects: the mock bunker
        // receives a ping (or connect fallback) from the NEW context.
        await expect
            .poll(() => bunker.requests.slice(requestCountBefore).map(r => r.method), { timeout: 45_000 })
            .toContain('ping');

        // No terminal-disconnect toast
        await expect(page2.locator('text=Remote signer disconnected')).not.toBeVisible();

        await context2.close();
    });

    test('signer refuses the login kind → clear message → allow + retry with the same URI', async ({ page }) => {
        test.setTimeout(120_000);
        bunker.denyKinds([27235]);
        const requestCountBefore = bunker.requests.length;

        await page.goto('/login/nostr'); // /login starts with email
        await page.click('.mode-tab:has-text("Remote")');
        await page.click('.mode-tab:has-text("Paste bunker URI")');

        const uri = bunker.bunkerUri('e2e-deny-secret');
        await page.fill('input[placeholder="bunker://… or name@domain.com"]', uri);
        await page.click('button:has-text("Login with Remote Signer")');

        // The signer's refusal is explained, not "Login failed".
        await expect(page.locator('text=event kind 27235')).toBeVisible({ timeout: 60_000 });
        await expect(page.locator('text=Login failed. Please try again.')).not.toBeVisible();

        // User allows the kind in the signer and presses login again with the
        // same (already spent) URI: the existing pairing is reused.
        bunker.denyKinds([]);
        await page.click('button:has-text("Login with Remote Signer")');
        await page.waitForURL(/\/directory$/, { timeout: 60_000 }); // sign-in lands on the Directory

        const methods = bunker.requests.slice(requestCountBefore).map(r => r.method);
        expect(methods.filter(m => m === 'connect')).toHaveLength(1);
        expect(methods.filter(m => m === 'sign_event').length).toBeGreaterThanOrEqual(2);
    });
});
