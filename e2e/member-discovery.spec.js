import { test, expect } from '@playwright/test';

const cafe = {
    id: 'cafe-qa',
    type: 'PROVIDER',
    name: 'Calma Café',
    category: 'cafe',
    location: 'Santa Ana',
    status: 'active',
    isPublished: true,
    ownerId: 'fixture-owner',
};
const farm = { ...cafe, id: 'farm-qa', type: 'FARM', name: 'Finca del Río', category: '' };
const person = { id: 'qa-contact', profile: { name: 'Lucía', avatar: '' } };
const upcoming = Array.from({ length: 12 }, (_, i) => ({
    id: 'c' + String(i).padStart(24, '0'),
    title: 'Community night ' + i,
    category: 'MEETUP',
    location: 'Santa Ana',
    startDate: new Date(Date.UTC(2028, 4, i + 1, 18)).toISOString(),
    rsvpStatus: i === 0 ? 'GOING' : null,
    goingCount: 1,
    going: [person],
    host: { profile: { name: 'BIES' } },
    isPublished: true,
}));
const past = [{ ...upcoming[0], id: 'past-qa', title: 'Past gathering', startDate: '2025-01-01T18:00:00Z' }];

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page, baseURL }) => {
    await page.addInitScript(() => {
        localStorage.setItem(
            'bies_token',
            'test.' + btoa(JSON.stringify({ exp: Date.now() / 1000 + 3600 })) + '.local',
        );
        localStorage.setItem('i18nextLng', 'en');
    });
    const saved = new Set(),
        followed = new Set();
    await page.route('**/*', async (route) => {
        const req = route.request(),
            u = new URL(req.url());
        if (u.origin !== new URL(baseURL).origin) return route.abort();
        if (u.pathname.startsWith('/bies-public-calendar') || u.pathname.endsWith('/satlantis-calendar'))
            return route.fulfill({ json: { satlantis_synced: true, upcoming: [], past: [] } });
        if (!u.pathname.startsWith('/api/')) return route.continue();
        const path = u.pathname.slice(4);
        let json = { data: [], count: 0, flags: {}, notifications: [] };
        if (path === '/flags') json = { hub: true };
        if (path === '/auth/me')
            json = {
                id: 'discovery-qa',
                nostrPubkey: '1'.repeat(64),
                hostedKey: true,
                termsAccepted: true,
                communityAccess: true,
                role: 'BUILDER',
                profile: { name: 'QA Member' },
            };
        if (path === '/directory') json = { data: [cafe, farm] };
        if (path === '/talent')
            json = { data: [{ id: 'talent-qa', title: 'Carpenter', skills: [], location: 'La Libertad' }] };
        if (path === '/projects') json = { data: [{ id: 'job-qa', title: 'Local opportunity', type: 'job' }] };
        if (path === '/directory/' + cafe.id) json = { ...cafe, endorsements: [], team: [], skills: [] };
        if (path === '/events') json = { data: u.searchParams.has('past') ? past : upcoming };
        if (path === '/events/' + upcoming[0].id) json = { ...upcoming[0], hostId: 'qa-contact', going: [person] };
        if (path === '/directory/' + cafe.id + '/save') {
            if (req.method() === 'POST') saved.add(cafe.id);
            else saved.delete(cafe.id);
            json = { saved: saved.has(cafe.id) };
        }
        if (path === '/community/discovery/mark') {
            const { id, on } = req.postDataJSON();
            if (on) followed.add(id);
            else followed.delete(id);
            json = { followed: on };
        }
        if (path === '/community/discovery/state') {
            json = {
                items: Object.fromEntries(
                    req.postDataJSON().items.map(({ kind, id }) => [
                        kind + ':' + id,
                        {
                            saved: saved.has(id),
                            followed: followed.has(id),
                            people: id === cafe.id ? [person] : [],
                            friends:
                                id === cafe.id || id === upcoming[1].id ? [{ id: person.id, name: 'Lucía' }] : [],
                        },
                    ]),
                ),
            };
        }
        return route.fulfill({ json });
    });
});

test('one directory from the Hub, toggle filters, save, search, and return from the full listing', async ({
    page,
}) => {
    await page.goto('/hub');
    await page.getByRole('button', { name: 'Directory', exact: true }).click();
    const view = page.locator('.md-view');
    const browse = view.locator('.luma-category-grid');
    await expect(browse.getByRole('link')).toHaveText([
        'Services', 'Farms', 'Opportunities', 'Talent Pool', 'Marketplace', 'Dining',
    ]);
    const filters = view.getByRole('button', { name: 'Filter and sort' });
    await filters.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('searchbox').fill('Santa Ana');
    await dialog.getByRole('combobox').selectOption('alphabetical');
    await dialog.getByRole('button', { name: 'Show results' }).click();
    await expect(view.getByRole('link', { name: /Carpenter/ })).toHaveCount(0);
    await filters.click();
    await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
    await dialog.getByRole('button', { name: 'Show results' }).click();
    await filters.click();
    await dialog.getByRole('button', { name: 'Network', exact: true }).click();
    await view.getByRole('button', { name: /Recommended by Lucía/ }).click();
    await expect(dialog.getByText('Lucía')).toBeVisible();
    await page.keyboard.press('Escape');
    await filters.click();
    await dialog.getByRole('button', { name: 'Overview', exact: true }).click();
    await view.getByRole('button', { name: 'Save · Calma Café', exact: true }).first().click();
    await filters.click();
    await dialog.getByRole('button', { name: 'Saved', exact: true }).click();
    await dialog.getByRole('button', { name: 'Show results' }).click();
    await expect(view.getByRole('link', { name: /Calma Café/ }).first()).toBeVisible();
    await view.getByRole('searchbox').fill('calma cafe');
    await view.getByRole('link', { name: /Calma Café/ }).first().click();
    await expect(page).toHaveURL(/\/trusted\/cafe-qa$/);
    await expect(page.locator('h1.dir-detail-name')).toHaveText('Calma Café');
    await page.goBack();
    await expect(view.getByRole('searchbox')).toHaveValue('calma cafe');
});
test('event calendar and network preserve app chrome, attending members and full event navigation', async ({
    page,
}) => {
    await page.goto('/events');
    const view = page.locator('.md-view');
    await expect(view.getByRole('heading', { name: 'Your events' })).toBeVisible();
    await expect(view.getByRole('searchbox', { name: 'Search' })).toBeVisible();
    await view.getByRole('button', { name: 'Calendar', exact: true }).click();
    const dates = view.locator('[data-rail="dates"]');
    await expect(dates.locator('button')).toHaveCount(13);
    expect(
        await dates.evaluate(
            (el) =>
                el.scrollWidth > el.clientWidth && new Set([...el.children].map((b) => b.offsetTop)).size === 1,
        ),
    ).toBe(true);
    const last = dates.locator('button').last();
    await last.click();
    await expect(last).toHaveAttribute('aria-pressed', 'true');
    await last.click();
    await expect(dates.locator('button').first()).toHaveAttribute('aria-pressed', 'true');
    await view.getByRole('button', { name: 'Places', exact: true }).click();
    await expect(view.locator('.md-places-grid').getByRole('button', { name: /Santa Ana/ })).toBeVisible();
    await view.getByRole('button', { name: 'Network', exact: true }).click();
    await view.locator('.md-attending').first().click();
    await expect(page.getByRole('dialog').getByText('Lucía')).toBeVisible();
    await page.keyboard.press('Escape');
    await view.getByRole('link', { name: 'Community night 0', exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp('/events/' + upcoming[0].id + '$'));
    await expect(page.getByRole('heading', { name: 'Community night 0' }).first()).toBeVisible();
    await page.goBack();
    await expect(view.getByRole('heading', { name: 'Network', exact: true })).toBeVisible();
    await view.getByRole('button', { name: 'Filter and sort' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Past', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Show results' }).click();
    await expect(view.getByRole('link', { name: 'Past gathering', exact: true }).first()).toBeVisible();
});

test('provider events open the matching Satlantis ticket chooser', async ({ page }) => {
    await page.route(/(?:bies-public-calendar|satlantis-calendar)(?:\?.*)?$/, route => route.fulfill({json: {
        satlantis_synced: true, past: [], upcoming: [{
            provider: 'satlantis', provider_id: 42, title: 'Provider workshop',
            start: upcoming[0].startDate, tickets_url: 'https://www.satlantis.io/events/42/workshop',
        }],
    }}));
    await page.goto('/events/satlantis-42');
    const actions = page.locator('.luma-ticket-actions');
    await expect(actions.getByRole('button', {name: 'Share'})).toBeVisible();
    await actions.getByRole('button', {name: 'Get tickets'}).click();
    await expect(page.locator('iframe.luma-ticket-frame')).toHaveAttribute('src', 'https://www.satlantis.io/embed/events/42/tickets');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('link', {name:'Powered by Satlantis'})).toHaveAttribute('href','https://www.satlantis.io/events/42/workshop');
});

test('a BIES-issued ticket can use the signed-in wallet balance once', async ({ page }) => {
    const event = {...upcoming[0], priceSats: 120, hostId: 'fixture-host'};
    const ticket = {id:'fixture-ticket',eventId:event.id,amountSats:120,bolt11:'fixture-invoice',status:'PENDING',verifySupported:true,
        expiresAt: new Date(Date.now()+600000).toISOString()};
    let sends = 0;
    await page.route('**/api/satlantis-wallet/*/session',route => route.fulfill({json:{balance:500}}));
    await page.route('**/api/events/'+event.id,route => route.fulfill({json:event}));
    await page.route('**/api/events/'+event.id+'/tickets',route => route.fulfill({json:{ticket}}));
    await page.route('**/api/events/'+event.id+'/tickets/'+ticket.id,route => route.fulfill({json:{ticket}}));
    await page.route('**/api/satlantis-wallet/*/pay',route => {
        expect(route.request().postDataJSON()).toEqual({invoice:ticket.bolt11});
        sends++;
        return route.fulfill({json:{paid:true}});
    });
    await page.goto('/events/'+event.id);
    await page.locator('.luma-ticket-actions .ev-buy').click();
    const pay = page.getByTestId('tp-pay-wallet-btn');
    await expect(pay).toContainText('500');
    await pay.click();
    await expect(pay).toBeDisabled();
    await expect.poll(() => sends).toBe(1);
    await expect(pay).toBeDisabled();
});

test('course listing actions follow the information supplied by the instructor', async ({ page }) => {
    const course = {id:'course-actions',title:'Permaculture',authorId:'fixture-owner',author:{id:'fixture-owner',profile:{name:'Ana'}},
        status:'active',isPublished:true,category:'OTHER',level:'BEGINNER',format:'WORKSHOP',tags:[],lessons:[],
        listingDetails:{email:'course@example.test',website:'https://example.test/workshop',photos:['/directory-categories/farms.webp']}};
    await page.route('**/api/courses/course-actions', route=>route.fulfill({json:course}));
    await page.goto('/courses/course-actions');
    const actions=page.locator('.luma-listing-actions');
    await expect(actions.getByRole('link',{name:'Website'})).toHaveAttribute('href',course.listingDetails.website);
    await expect(actions.getByRole('link',{name:'Directions'})).toHaveCount(0);
    await actions.getByRole('button',{name:'Contact'}).click();
    await expect(page.getByRole('dialog').getByRole('link',{name:'Email'})).toHaveAttribute('href','mailto:course%40example.test');
    await page.keyboard.press('Escape');
    await expect(page.locator('.luma-gallery img')).toBeVisible();
    await expect(page.getByRole('link',{name:'Ana'})).toHaveAttribute('href','/builder/fixture-owner');
});
