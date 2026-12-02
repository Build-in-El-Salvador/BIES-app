import { test, expect } from '@playwright/test';
import { createTestUser } from './helpers/testUser.js';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test('a Hub long press gives one light impact only when its menu opens', async ({ page, request }) => {
    const { user, token } = await createTestUser(request, process.env.BIES_E2E_API || 'http://localhost:3001/api', 'Hub tester');
    await page.addInitScript(({ user, token }) => {
        localStorage.setItem('bies_user', JSON.stringify(user));
        localStorage.setItem('bies_token', token);
        localStorage.setItem('bies_language', 'en');
        window.testImpacts = [];
        Object.defineProperty(navigator, 'vibrate', { value: pattern => {
            window.testImpacts.push(pattern);
            return true;
        } });
    }, { user, token });
    await page.goto('/hub');
    const tile = page.locator('.hub-surface [data-page-id="members"]');
    const dialog = page.getByRole('dialog', { name: 'Members', exact: true });
    const impacts = () => page.evaluate(() => window.testImpacts.length);
    await tile.press('Shift+F10');
    await expect(dialog).toBeVisible();
    expect(await impacts()).toBe(0);
    await dialog.getByRole('button', { name: 'Close' }).click();

    await tile.scrollIntoViewIfNeeded();
    const box = await tile.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y);
    await page.waitForTimeout(600);
    await page.mouse.move(1, 1);
    await page.mouse.up();
    await expect(dialog).toHaveCount(0);
    expect(await impacts()).toBe(0);

    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
        await expect(dialog).toBeVisible();
        // Some WebViews also deliver contextmenu for the same held pointer.
        await tile.dispatchEvent('contextmenu', { pointerType: 'touch' });
    } finally {
        await page.mouse.up();
    }
    await expect.poll(impacts).toBe(1);
});
