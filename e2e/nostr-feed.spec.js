/**
 * Playwright E2E tests for BIES Nostr feed functionality: the authenticated
 * Feed page with Private/Public relay tab switching. (The signed-out landing
 * page and its SocialPulse cards are gone: "/" goes to sign-in.)
 */

import { test, expect } from '@playwright/test';
import { Relay } from 'nostr-tools/relay';
import { finalizeEvent } from 'nostr-tools/pure';
import { createTestUser } from './helpers/testUser.js';

const API = process.env.BIES_E2E_API || 'http://localhost:3001/api';
const BASE = '';

// ── Helpers ──────────────────────────────────────────────────────────

async function registerUser(request, suffix) {
    return createTestUser(request, API, `FeedTest ${suffix}`);
}

async function injectAuth(page, token, user, skHex) {
    if (skHex) {
        await page.addInitScript(({ skHex }) => {
            window.__TEST_NSEC_HEX = skHex;
        }, { skHex });
    }
    await page.goto(`${BASE}/`);
    await page.evaluate(({ token, user }) => {
        localStorage.setItem('bies_token', token);
        localStorage.setItem('bies_user', JSON.stringify(user));
        localStorage.setItem('bies_login_method', 'nsec');
    }, { token, user });
}

/** Put a note on the BIES relay (the app's /relay) as this account, as another member's post would be. */
async function seedPrivateNote(baseURL, skHex, content) {
    const relay = await Relay.connect(baseURL.replace(/^http/, 'ws') + '/relay');
    try {
        const event = finalizeEvent({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content }, Buffer.from(skHex, 'hex'));
        await relay.publish(event);
    } finally {
        relay.close();
    }
}

// ── 1. Feed Page - Tabs & Rendering ─────────────────────────────────

test.describe('Feed Page - Authenticated', () => {
    let token, user, skHex;

    test.beforeAll(async ({ request }) => {
        ({ token, user, skHex } = await registerUser(request, 'feed'));
    });

    test('Feed page loads with Private/Public tabs', async ({ page }) => {
        const jsErrors = [];
        page.on('pageerror', err => jsErrors.push(err.message));

        await injectAuth(page, token, user, skHex);
        await page.goto(`${BASE}/feed`);

        // Private tab should exist and be active by default
        const privateTab = page.locator('[data-testid="tab-private"]');
        await expect(privateTab).toBeVisible({ timeout: 10000 });
        await expect(privateTab).toHaveClass(/active/);

        // Explore tab should exist but not active
        const publicTab = page.locator('[data-testid="tab-explore"]');
        await expect(publicTab).toBeVisible();

        expect(jsErrors, `JS errors on feed: ${jsErrors.join('; ')}`).toHaveLength(0);
    });

    test('Feed page shows compose box with textarea and post button', async ({ page }) => {
        await injectAuth(page, token, user, skHex);
        // Writing a post is its own screen: the Feed's "Write" opens ?compose=1
        await page.goto(`${BASE}/feed`);
        await page.getByRole('link', { name: 'Write a post' }).click();
        await expect(page).toHaveURL(/\/feed\?compose=1$/);

        const composeInput = page.locator('[data-testid="compose-input"]');
        await expect(composeInput).toBeVisible({ timeout: 10000 });

        const postBtn = page.locator('[data-testid="post-btn"]');
        await expect(postBtn).toBeVisible();

        // Post button should be disabled when input is empty
        await expect(postBtn).toBeDisabled();

        // Type something and post button should become enabled
        await composeInput.fill('Test post from Playwright');
        await expect(postBtn).toBeEnabled();
    });

    test('Private tab loads posts from BIES relay', async ({ page, baseURL }) => {
        // A post on the BIES relay to read back
        const content = `Seeded private post ${Date.now()}`;
        await seedPrivateNote(baseURL, skHex, content);

        await injectAuth(page, token, user, skHex);
        await page.goto(`${BASE}/feed`);

        const emptyEl = page.locator('[data-testid="feed-empty"]');
        const listEl = page.locator('[data-testid="feed-list"]');

        // Wait for either the empty state or posts to appear (a skeleton shows while loading)
        await expect(emptyEl.or(listEl)).toBeVisible({ timeout: 10000 });

        // The private relay has events — expect posts
        await expect(listEl).toBeVisible({ timeout: 20000 });

        const notes = listEl.locator('article[data-post-id]');
        expect(await notes.count()).toBeGreaterThan(0);
        await expect(listEl.locator('article[data-post-id]', { hasText: content })).toBeVisible();
    });

    test('Switching to Public tab loads real posts from public relays', async ({ page }) => {
        const jsErrors = [];
        page.on('pageerror', err => jsErrors.push(err.message));

        await injectAuth(page, token, user, skHex);
        await page.goto(`${BASE}/feed`);

        // Wait for tabs
        const publicTab = page.locator('[data-testid="tab-explore"]');
        await expect(publicTab).toBeVisible({ timeout: 10000 });

        // Click Public tab
        await publicTab.click();

        // Public tab should now be active
        await expect(publicTab).toHaveClass(/active/);

        // Private tab should no longer be active
        const privateTab = page.locator('[data-testid="tab-private"]');
        await expect(privateTab).not.toHaveClass(/active/);

        // Should show loading for public relays
        const loadingText = page.locator('text=Connecting to public relays');
        const emptyEl = page.locator('[data-testid="feed-empty"]');
        const listEl = page.locator('[data-testid="feed-list"]');

        // Wait for loading, empty, or posts
        await expect(loadingText.or(emptyEl).or(listEl)).toBeVisible({ timeout: 10000 });

        // Public feed should load real posts from public relays (no #bies filter)
        await expect(listEl).toBeVisible({ timeout: 30000 });

        // Should have actual feed notes
        const notes = page.locator('[data-testid="feed-note"]');
        await expect(notes.first()).toBeVisible({ timeout: 10000 });
        const count = await notes.count();
        expect(count).toBeGreaterThan(0);

        expect(jsErrors, `JS errors on public feed: ${jsErrors.join('; ')}`).toHaveLength(0);
    });

    test('Switching between tabs clears and reloads posts', async ({ page }) => {
        await injectAuth(page, token, user, skHex);
        await page.goto(`${BASE}/feed`);

        const privateTab = page.locator('[data-testid="tab-private"]');
        const publicTab = page.locator('[data-testid="tab-explore"]');
        await expect(privateTab).toBeVisible({ timeout: 10000 });

        // Switch to public
        await publicTab.click();
        await expect(publicTab).toHaveClass(/active/);

        // Switch back to private
        await privateTab.click();
        await expect(privateTab).toHaveClass(/active/);

        // Should show content or the empty state - no crash
        const emptyEl = page.locator('[data-testid="feed-empty"]');
        const listEl = page.locator('[data-testid="feed-list"]');
        await expect(emptyEl.or(listEl)).toBeVisible({ timeout: 10000 });
    });
});

// ── 2. Feed Page - Unauthenticated Redirect ─────────────────────────

test.describe('Feed Page - Unauthenticated', () => {

    test('Redirects to login when not authenticated', async ({ page }) => {
        await page.goto(`${BASE}/feed`);
        await page.waitForLoadState('networkidle');

        const url = page.url();
        expect(url).toContain('/login');
    });
});

// ── 3. Page Stability ────────────────────────────────────────────────

test.describe('Feed Stability - No JS Crashes', () => {
    let token, user, skHex;

    test.beforeAll(async ({ request }) => {
        ({ token, user, skHex } = await registerUser(request, 'stability'));
    });

    test('No uncaught errors on feed page', async ({ page }) => {
        const jsErrors = [];
        page.on('pageerror', err => jsErrors.push(err.message));

        await injectAuth(page, token, user, skHex);
        await page.goto(`${BASE}/feed`);
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(3000);

        expect(jsErrors, `Uncaught JS errors: ${jsErrors.join('; ')}`).toHaveLength(0);
    });

    test('No uncaught errors on the start page (signed out, it goes to sign-in)', async ({ page }) => {
        const jsErrors = [];
        page.on('pageerror', err => jsErrors.push(err.message));

        await page.goto(`${BASE}/`);
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(3000);

        expect(jsErrors, `Uncaught JS errors: ${jsErrors.join('; ')}`).toHaveLength(0);
    });
});
