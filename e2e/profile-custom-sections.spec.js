import { test, expect } from '@playwright/test';
import { createTestUser } from './helpers/testUser.js';

const API = process.env.BIES_E2E_API || 'http://localhost:3001/api';

async function registerBuilder(request) {
    const { token, user } = await createTestUser(request, API, 'Profile Sections Test');
    return { token, user };
}

async function injectAuth(page, token, user) {
    await page.goto('/');
    await page.evaluate(({ token, user }) => {
        localStorage.setItem('bies_token', token);
        localStorage.setItem('bies_user', JSON.stringify(user));
    }, { token, user });
}

/**
 * Edit profile: "Custom sections" is one of the cards with a switch. Switched
 * on, it lists the member's sections and offers "+ Text" and "+ Photos"
 * (charts can no longer be added).
 */
async function openCustomSections(page) {
    await page.goto('/profile/edit');
    const card = page.locator('.pf-section[data-section="custom"]');
    await card.scrollIntoViewIfNeeded();
    const toggle = card.getByRole('switch', { name: 'Show Custom sections on your profile' });
    await toggle.check();
    await expect(toggle).toBeChecked();
    return card;
}

const addButton = (card, label) => card.locator('button.pf-chip-btn', { hasText: label });

test.describe('Profile Custom Sections', () => {

    test('Add custom sections, drag to reorder, and save profile', async ({ page, request }) => {
        const { token, user } = await registerBuilder(request);
        await injectAuth(page, token, user);

        const card = await openCustomSections(page);
        await page.screenshot({ path: 'e2e/screenshots/profile-edit-initial.png' });

        // Add 3 sections: Text, Photos, Text
        await addButton(card, 'Text').click();
        await addButton(card, 'Photos').click();
        await addButton(card, 'Text').click();

        const sections = card.locator('.pf-custom');
        await expect(sections).toHaveCount(3);
        await page.screenshot({ path: 'e2e/screenshots/profile-sections-added.png' });

        // Fill in section titles
        const titleInputs = sections.locator('input.pf-custom-title');
        await titleInputs.nth(0).fill('About My Work');
        await titleInputs.nth(1).fill('Featured Photo');
        await titleInputs.nth(2).fill('Revenue Growth');

        const getTitles = () => titleInputs.evaluateAll((inputs) => inputs.map((i) => i.value));
        const beforeTitles = await getTitles();
        expect(beforeTitles).toEqual(['About My Work', 'Featured Photo', 'Revenue Growth']);
        await page.screenshot({ path: 'e2e/screenshots/profile-before-drag.png' });

        // Drag section 0 (Text) to section 2 using HTML5 DnD events
        await page.evaluate(() => {
            function fireEvent(el, type, dataTransfer) {
                el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
            }
            const items = document.querySelectorAll('.pf-section[data-section="custom"] .pf-custom');
            const src = items[0];
            const dst = items[2];
            const dt = new DataTransfer();
            dt.setData('text/plain', '0');
            dt.effectAllowed = 'move';
            fireEvent(src, 'dragstart', dt);
            fireEvent(items[1], 'dragover', dt);
            fireEvent(dst, 'dragover', dt);
            fireEvent(dst, 'drop', dt);
            fireEvent(src, 'dragend', dt);
        });

        // The first section moved to the end; the Photos section leads now
        await expect.poll(getTitles).toEqual(['Featured Photo', 'Revenue Growth', 'About My Work']);
        await expect(sections.first().locator('.pf-custom-type')).toHaveText('Photos');
        await page.screenshot({ path: 'e2e/screenshots/profile-after-drag.png' });

        // Save the profile: back on the profile page (save success)
        await page.getByRole('button', { name: 'Save', exact: true }).first().click();
        await expect(page).toHaveURL(/\/profile$/, { timeout: 10_000 });
        await page.screenshot({ path: 'e2e/screenshots/profile-saved.png' });
    });

    test('Delete a custom section', async ({ page, request }) => {
        const { token, user } = await registerBuilder(request);
        await injectAuth(page, token, user);

        const card = await openCustomSections(page);

        // Add 2 sections
        await addButton(card, 'Text').click();
        await addButton(card, 'Photos').click();

        const sections = card.locator('.pf-custom');
        await expect(sections).toHaveCount(2);

        // Delete the first section (an empty one goes without asking)
        await sections.nth(0).getByRole('button', { name: 'Remove this section' }).click();

        // Verify only 1 section remains, and it is the Photos one
        await expect(sections).toHaveCount(1);
        await expect(sections.nth(0).locator('.pf-custom-type')).toHaveText('Photos');

        await page.screenshot({ path: 'e2e/screenshots/profile-section-deleted.png' });
    });
});
