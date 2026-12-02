import { test, expect } from '@playwright/test';
import { Relay } from 'nostr-tools/relay';

const BASE_URL = process.env.BIES_BASE_URL || 'http://localhost:8082';
const API = `${BASE_URL}/api`;

async function generateKeypair() {
    const { generateSecretKey, getPublicKey } = await import('nostr-tools/pure');
    const { nip19 } = await import('nostr-tools');
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const skHex = Buffer.from(sk).toString('hex');
    return { sk, skHex, pk };
}

async function nostrLogin(request, sk, pk) {
    const challengeRes = await request.get(`${API}/auth/nostr-challenge?pubkey=${pk}`);
    expect(challengeRes.ok(), `Challenge request failed: ${challengeRes.status()}`).toBeTruthy();
    const { challenge } = await challengeRes.json();

    const { finalizeEvent } = await import('nostr-tools/pure');
    const signed = finalizeEvent({
        kind: 27235,
        pubkey: pk,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['u', new URL(`${API}/auth/nostr-login`).href], ['method', 'POST']],
        content: challenge,
    }, sk);

    const loginRes = await request.post(`${API}/auth/nostr-login`, {
        data: { pubkey: pk, signedEvent: signed },
    });
    expect(loginRes.ok(), `Nostr login failed: ${loginRes.status()}`).toBeTruthy();
    const body = await loginRes.json();
    return { token: body.token, user: body.user };
}

/** Another member's post on the BIES relay (the app's /relay), so the feed has one to like. */
async function seedPost(content) {
    const { finalizeEvent, generateSecretKey } = await import('nostr-tools/pure');
    const relay = await Relay.connect(BASE_URL.replace(/^http/, 'ws') + '/relay');
    try {
        await relay.publish(finalizeEvent({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content }, generateSecretKey()));
    } finally {
        relay.close();
    }
}

test.describe('Like Button - Production Docker', () => {
    let sk, skHex, pk, token, user;

    test.beforeAll(async ({ request }) => {
        const keys = await generateKeypair();
        sk = keys.sk; skHex = keys.skHex; pk = keys.pk;
        const auth = await nostrLogin(request, sk, pk);
        token = auth.token; user = auth.user;

        // A new account accepts the terms and has a name first (the app's
        // terms and profile gates cover the page until then).
        const headers = { Authorization: `Bearer ${token}` };
        const terms = await request.post(`${API}/account/terms`, { headers, data: { version: user.termsVersion } });
        expect(terms.ok(), `Accepting the terms failed: ${terms.status()}`).toBeTruthy();
        const named = await request.put(`${API}/profiles/me`, { headers, data: { name: 'Like Tester' } });
        expect(named.ok(), `Naming the profile failed: ${named.status()}`).toBeTruthy();
        user = { ...user, termsAccepted: true, profile: { ...(user.profile || {}), name: 'Like Tester' } };

        await seedPost(`A post to like ${Date.now()}`);
    });

    async function setupPage(page) {
        await page.addInitScript(({ nsecHex }) => { window.__TEST_NSEC_HEX = nsecHex; }, { nsecHex: skHex });
        await page.goto(BASE_URL);
        await page.evaluate(({ token, user }) => {
            localStorage.setItem('bies_token', token);
            localStorage.setItem('bies_user', JSON.stringify(user));
            localStorage.setItem('bies_login_method', 'nsec');
        }, { token, user });
    }

    async function waitForFeed(page) {
        await page.goto(`${BASE_URL}/feed`);
        const privateTab = page.locator('[data-testid="tab-private"]');
        await expect(privateTab).toBeVisible({ timeout: 15000 });
        if (!(await privateTab.getAttribute('class'))?.includes('active')) await privateTab.click();
        const emptyEl = page.locator('[data-testid="feed-empty"]');
        const listEl = page.locator('[data-testid="feed-list"]');
        await expect(emptyEl.or(listEl)).toBeVisible({ timeout: 20000 });
        return { emptyEl, listEl };
    }

    // A post is an <article data-post-id>; its like button shows the liked state with aria-pressed.
    const firstLikeButton = (listEl) => listEl.locator('article[data-post-id]').first().locator('button[data-act="like"]');

    test('like button turns active after click', async ({ page }) => {
        page.on('pageerror', err => console.error('[Page error]', err.message));
        page.on('console', msg => {
            if (msg.type() === 'error' || msg.text().includes('[Nostr]')) console.log(`[Browser] ${msg.text()}`);
        });
        await setupPage(page);
        const { emptyEl, listEl } = await waitForFeed(page);
        if (await emptyEl.isVisible()) { test.skip(true, 'No posts in relay'); return; }
        const likeBtn = firstLikeButton(listEl);
        await expect(likeBtn).toBeVisible({ timeout: 10000 });
        await expect(likeBtn).toHaveAttribute('aria-pressed', 'false');
        await likeBtn.click();
        await expect(likeBtn).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });
    });

    test('liked state persists after page reload', async ({ page }) => {
        page.on('pageerror', err => console.error('[Page error]', err.message));
        await setupPage(page);
        const { emptyEl, listEl } = await waitForFeed(page);
        if (await emptyEl.isVisible()) { test.skip(true, 'No posts in relay'); return; }
        const likeBtn = firstLikeButton(listEl);
        await expect(likeBtn).toBeVisible({ timeout: 10000 });
        if ((await likeBtn.getAttribute('aria-pressed')) !== 'true') {
            await likeBtn.click();
            await expect(likeBtn).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });
        }
        await page.reload();
        await expect(page.locator('[data-testid="tab-private"]')).toBeVisible({ timeout: 15000 });
        await expect(listEl).toBeVisible({ timeout: 20000 });
        const likedBtn = firstLikeButton(listEl);
        await expect(likedBtn).toHaveAttribute('aria-pressed', 'true', { timeout: 15000 });
    });

    test('like count persists after page reload', async ({ page }) => {
        page.on('pageerror', err => console.error('[Page error]', err.message));
        await setupPage(page);
        const { emptyEl, listEl } = await waitForFeed(page);
        if (await emptyEl.isVisible()) { test.skip(true, 'No posts in relay'); return; }

        const likeBtn = firstLikeButton(listEl);
        await expect(likeBtn).toBeVisible({ timeout: 10000 });

        // Like the post if not already liked
        if ((await likeBtn.getAttribute('aria-pressed')) !== 'true') {
            await likeBtn.click();
            await expect(likeBtn).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });
        }

        // Get the like count text after liking
        const countAfterLike = await likeBtn.locator('.lkco-post-count').textContent();
        const likeCount = parseInt(countAfterLike) || 0;
        expect(likeCount).toBeGreaterThanOrEqual(1);

        // Reload and verify count persists (is not 0)
        await page.reload();
        await expect(page.locator('[data-testid="tab-private"]')).toBeVisible({ timeout: 15000 });
        await expect(listEl).toBeVisible({ timeout: 20000 });

        const reloadedLikeBtn = firstLikeButton(listEl);
        await expect(reloadedLikeBtn).toHaveAttribute('aria-pressed', 'true', { timeout: 15000 });

        // Wait for stats to load from relay, then check count is >= 1
        await expect(async () => {
            const countText = await reloadedLikeBtn.locator('.lkco-post-count').textContent();
            const count = parseInt(countText) || 0;
            expect(count).toBeGreaterThanOrEqual(1);
        }).toPass({ timeout: 15000 });
    });
});
