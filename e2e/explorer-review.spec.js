import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const root = '/admin/buildy/explorer';
const received = '2026-12-01T10:00:00.123Z';

async function openFixture(page, baseURL) {
    const user = { id: 'review-staff', role: 'BUILDER', nostrPubkey: '1'.repeat(64), hostedKey: true,
        isAdmin: true, termsAccepted: true, communityAccess: true, profile: { name: 'Test Staff' } };
    const app = { id: 'sample', code: 'EXP-SAMPLE', status: 'scheduled', name: 'Test Applicant', email: 'applicant@example.test',
        createdAt: received, callStartAt: received, language: '', messages: [], alerts: [], learned: {},
        profile: { score: 86, fit: 'strong', signals: [] }, crm: { id: 'crm', calls: 1, transcriptAt: received, score: { score: 60, fit: 'good', parts: [] } } };
    const state = { app, score: 86, seen: [], edits: [], notices: [] };
    await page.addInitScript(() => {
        localStorage.setItem('bies_token', 'test.' + btoa(JSON.stringify({ exp: Date.now() / 1000 + 3600 })) + '.local');
        localStorage.setItem('i18nextLng', 'en');
    });
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(baseURL).origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) return route.continue();
        let json = { data: [], count: 0 };
        switch (url.pathname.slice(4)) {
            case '/auth/me': json = user; break;
            case '/flags': json = { notifications: true, feed: false }; break;
            case '/admin/explorer': json = { applications: [{ ...app, score: state.score }], counts: { all: 1, scheduled: 1 } }; break;
            case '/admin/explorer/sample': json = app; break;
            case '/admin/explorer/team': json = { team: [] }; break;
            case '/admin/explorer/sample/details': state.edits.push(route.request().postDataJSON()); break;
            case '/notifications/seen': state.seen.push(route.request().postDataJSON()); break;
            case '/notifications': json = { data: state.notices, seenAt: state.seen.at(-1)?.upTo ?? null, unreadCount: 0, pagination: { totalPages: 1 } }; break;
        }
        return route.fulfill({ json });
    });
    return state;
}

test('the staff queue and decision sheet follow the call score while a contact edit keeps its own fields', async ({ page, baseURL }) => {
    const state = await openFixture(page, baseURL);
    await page.goto(root + '?show=scheduled');
    const score = page.locator('.lks-row-line .lks-pill');
    await expect(score).toHaveText('86');
    state.score = 60;
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('bies:buildy-chat', { detail: { kind: 'person', id: 'crm' } })));
    await expect(score).toHaveText('60');
    await page.getByText(state.app.name, { exact: true }).first().click();
    await page.locator('#lks-step-5').getByRole('button', { name: 'Decline for now' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/keeps Buildy.s score/)).toContainText('60/100');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await dialog.getByRole('textbox').first().fill('Renamed Applicant');
    state.app.language = 'es';
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('bies:buildy-chat', { detail: { kind: 'application', id: 'sample' } })));
    await expect(page.locator('.lks-esp')).toHaveText('ESP');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => state.edits).toEqual([{ name: 'Renamed Applicant' }]);
});

test('the notification list and dropdown acknowledge the rows they display', async ({ page, baseURL }) => {
    const state = await openFixture(page, baseURL);
    await page.goto('/notifications');
    await expect(page.getByText('New activity will appear here.')).toBeVisible();
    await page.goto(root);
    await page.locator('.nostr-notif-btn:visible').first().click();
    state.notices = [{ id: 'new', type: 'SYSTEM', title: 'Test notice', body: '', createdAt: received, isRead: false, data: {} }];
    await page.evaluate(() => window.dispatchEvent(new Event('bies:notifications-changed')));
    await expect.poll(() => state.seen).toEqual([{ upTo: received }]);
    await expect(page.locator('.nostr-notif-item.unread').getByText('Test notice')).toBeVisible();
});
