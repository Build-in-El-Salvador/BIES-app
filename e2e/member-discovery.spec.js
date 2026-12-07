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
        if (u.pathname.endsWith('/api/satlantis-calendar'))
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
        // The full event, as the API sends it (canEdit and all), not the list's card
        if (path === '/events/' + upcoming[0].id) json = { ...upcoming[0], hostId: 'qa-contact', going: [person], canEdit: false };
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

test('a guest opens Wallet, Account and the private sign-in option', async ({page}) => {
    await page.route('**/api/auth/me', route => route.fulfill({ status: 401, json: { error: 'Signed out' } }));
    await page.goto('/events');
    await page.getByRole('link', {name: 'Wallet', exact:true}).last().click();
    await expect(page).toHaveURL(/\/wallet$/);
    await page.getByRole('link', {name: /Account|Sign in|Log in/i}).last().click();
    await expect(page).toHaveURL(/\/account$/);
    await page.getByRole('link', {name: 'Sign in', exact: true}).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.getByRole('button', {name:/Use a BIES key/}).click();
    await expect(page).toHaveURL(/\/login\/private$/);
});

test('an administrator changes a feature and the server value survives a reload', async ({page}) => {
    let hub = true;
    await page.route('**/api/auth/me', route => route.fulfill({json:{
        id:'fixture-admin',role:'ADMIN',isAdmin:true,communityAccess:true,termsAccepted:true,
        nostrPubkey:'2'.repeat(64),profile:{name:'Review administrator'},
    }}));
    await page.route('**/api/flags', route => route.fulfill({json:{hub}}));
    await page.route('**/api/admin/flags', async route => {
        expect(route.request().method()).toBe('PUT');
        hub = route.request().postDataJSON().hub;
        await route.fulfill({json:{hub}});
    });
    await page.goto('/admin/features');
    const toggle = page.getByTestId('feature-toggle-hub');
    await expect(toggle).toBeChecked();
    // The row is the switch's label
    await page.getByTestId('feature-row-hub').click();
    await expect.poll(() => hub).toBe(false);
    await page.reload();
    await expect(toggle).not.toBeChecked();
});

test('Members searches the directory as the query changes', async ({page}) => {
    await page.setViewportSize({width:1280,height:800});
    await page.goto('/members');
    const query = page.getByRole('searchbox', {name:'Search names, skills or cities'});
    await Promise.all([
        page.waitForRequest(r => new URL(r.url()).pathname === '/api/profiles' &&
            new URL(r.url()).searchParams.get('search') === 'fixture member'),
        query.fill('fixture member'),
    ]);
    await expect(query).toHaveValue('fixture member');
});

test('one directory from the Hub, toggle filters, save, search, and return from the full listing', async ({
    page,
}) => {
    await page.goto('/hub');
    await page.getByRole('button', { name: 'Directory', exact: true }).click();
    await expect(page).toHaveURL(/\/directory$/);
    const view = page.locator('.md-view');
    // Browse by category: one tile per directory
    await expect(view.locator('.lk-directory-categories').getByRole('link')).toHaveText([
        'Services', 'Farms', 'Opportunities', 'Talent Pool', 'Marketplace', 'Dining', 'Health',
    ]);

    // Filter and sort: a place and an order show the matching listings
    const filters = view.getByRole('button', { name: 'Filter and sort' });
    await filters.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('searchbox').fill('Santa Ana');
    await dialog.getByRole('combobox').selectOption('alphabetical');
    await dialog.getByRole('button', { name: 'Show results' }).click();
    const results = view.locator('.lk-list').getByRole('link');
    await expect(results).toHaveCount(2);
    await expect(results.first()).toContainText('Calma Café');
    await expect(view.getByRole('link', { name: /Carpenter/ })).toHaveCount(0);
    await filters.click();
    await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
    await dialog.getByRole('button', { name: 'Show results' }).click();
    await expect(view.locator('.lk-directory-categories')).toBeVisible();

    // Network picks: who recommends what
    await view.getByRole('link', { name: 'See all' }).click();
    await expect(page).toHaveURL(/\/directory\/network$/);
    await expect(view.getByRole('heading', { name: /Recommended by Lucía/ })).toBeVisible();
    await expect(view.getByRole('link', { name: /Calma Café/ }).first()).toBeVisible();
    await page.goBack();

    // Save a listing from its page; it shows in Saved listings
    await view.getByRole('searchbox').fill('calma cafe');
    await view.getByRole('link', { name: /Calma Café/ }).first().click();
    await expect(page).toHaveURL(/\/trusted\/cafe-qa$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Calma Café' })).toBeVisible();
    const save = page.getByRole('button', { name: 'Save', exact: true }).first();
    await save.click();
    await expect(page.getByRole('button', { name: 'Saved', exact: true }).first()).toBeVisible();

    // Back to the directory: the search is as it was
    await page.goBack();
    await expect(view.getByRole('searchbox')).toHaveValue('calma cafe');
    await page.goto('/directory/saved');
    await expect(view.getByRole('link', { name: /Calma Café/ }).first()).toBeVisible();
});
test('event places and network preserve app chrome, attending members and full event navigation', async ({
    page,
}) => {
    // The phone app's chrome: an app bar with a back key for the page's own views
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/events');
    const view = page.locator('.md-view');
    const chrome = page.locator('header.lk-appbar-wrap');
    await expect(view.getByRole('button', { name: 'Upcoming', exact:true })).toHaveAttribute('aria-pressed', 'true');
    await expect(view.getByRole('searchbox', { name: 'Search' })).toBeVisible();

    // Explore → Browse by location: the places, with the app's chrome kept
    await view.getByRole('button', { name: 'Browse by location', exact: true }).click();
    await expect(view.locator('.md-places-grid').getByRole('button', { name: /Santa Ana/ })).toBeVisible();
    await expect(chrome).toBeVisible();
    // The app bar's back key returns to the overview
    await page.locator('[data-lk-key="back"]').click();

    // Explore → Network picks: events members are going to, with who
    await view.getByRole('button', { name: 'Network picks', exact: true }).click();
    const pick = view.getByRole('link', { name: /Community night 0/ }).first();
    await expect(pick).toContainText('Recommended by Lucía');
    await expect(chrome).toBeVisible();

    // The full event page, then back to the same view
    await pick.click();
    await expect(page).toHaveURL(new RegExp('/events/' + upcoming[0].id + '$'));
    await expect(page.getByRole('heading', { name: 'Community night 0' }).first()).toBeVisible();
    // Who's going: Lucía's face, and the attendee list behind it
    const going = page.locator('main').getByRole('link', { name: '1 member is going' });
    await expect(going).toBeVisible();
    await expect(going).toHaveAttribute('href', '/events/' + upcoming[0].id + '/attendees');
    await page.goBack();
    await expect(view.getByRole('link', { name: /Community night 0/ }).first()).toContainText('Recommended by Lucía');

    // Past events are their own tab
    await page.goto('/events');
    await view.getByRole('button', { name: 'Past', exact: true }).click();
    await expect(view.getByRole('link', { name: /Past gathering/ }).first()).toBeVisible();
});

test('long-press reporting identifies a channel post and keeps private message text out of sender reports', async ({page}) => {
    const author = '2'.repeat(64), postId = '3'.repeat(64);
    const person = {id:author, userId:'friend', name:'Ana', following:true, followsYou:true};
    const channel = {id:'general-chat', name:'General chat', categoryId:'social'};
    const directory = {rooms:[channel], people:[person], groups:[], categories:[{id:'social',name:'Social'}], permissions:{}};
    await page.route('**/api/community/rooms*', route => route.fulfill({json:directory}));
    await page.route('**/api/community/history*', route => {
        const direct = new URL(route.request().url()).searchParams.get('view') === 'direct';
        return route.fulfill({json:{directory,messages:[{id:postId,room:direct ? author : channel.id,
            author,name:'Ana',time:Date.now(),content:direct ? 'Private test message' : 'Public test message'}]}});
    });
    const reports = [];
    await page.route('**/api/reports', route => {
        reports.push(route.request().postDataJSON());
        return route.fulfill({status:201,json:{ok:true}});
    });
    for (const direct of [false, true]) {
        await page.goto(direct ? '/messages?contact=friend' : '/community?channel=general-chat');
        const text = direct ? 'Private test message' : 'Public test message';
        // The open conversation is a region named after it
        const conversation = page.getByRole('region', {name: direct ? 'Ana' : 'General chat'});
        await conversation.getByText(text, {exact:true}).click({button:'right'});
        const menu = page.getByRole('dialog',{name:'Message actions'});
        await expect(menu.getByRole('button',{name:'Block Ana'})).toBeVisible();
        await menu.getByRole('button',{name:direct ? 'Report sender' : 'Report message'}).click();
        const form = page.getByRole('dialog');
        await form.getByRole('radio').first().check();
        await form.locator('button[type=submit]').click();
        await expect.poll(() => reports.length).toBe(direct ? 2 : 1);
    }
    expect(reports[0]).toMatchObject({targetType:'channel_message',targetId:postId});
    expect(reports[1]).toEqual({targetType:'user',targetId:author,reason:expect.any(String)});
});

test('provider events open the matching Satlantis ticket chooser', async ({ page }) => {
    await page.route('**/api/satlantis-calendar', route => route.fulfill({json: {
        satlantis_synced: true, past: [], upcoming: [{
            provider: 'satlantis', provider_id: 42, title: 'Provider workshop',
            start: upcoming[0].startDate, tickets_url: 'https://www.satlantis.io/events/42/workshop',
        }],
    }}));
    await page.route('https://www.satlantis.io/embed/events/42/tickets', route =>
        route.fulfill({contentType:'text/html',body:'<h1>Choose a fixture ticket</h1>'}));
    // The phone app: the event's report option is in the app bar's "…" sheet
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/events/satlantis-42');
    await page.locator('[data-lk-key="more"]').click();
    await page.getByRole('dialog').getByRole('button', {name: /report/i}).click();
    await page.getByRole('dialog').getByRole('button', {name:'Cancel'}).click();
    const actions = page.getByRole('group', {name: 'Event actions'});
    await expect(actions.getByRole('button', {name: 'Share event'})).toBeVisible();
    await expect(page.getByRole('link', {name:'Powered by Satlantis'})).toHaveAttribute('href','https://www.satlantis.io/events/42/workshop');
    // Get tickets opens the event's Tickets page; the Satlantis chooser loads when asked for
    await actions.getByRole('button', {name: 'Get tickets'}).click();
    await expect(page).toHaveURL(/\/events\/satlantis-42\/tickets$/);
    await page.getByRole('button', {name: 'Load live ticket options'}).click();
    await expect(page.locator('iframe.lke-frame')).toHaveAttribute('src', 'https://www.satlantis.io/embed/events/42/tickets');
    await expect(page.frameLocator('iframe.lke-frame').getByRole('heading', { name: 'Choose a fixture ticket' })).toBeVisible();
    await expect(page.getByRole('link', {name:'Open on Satlantis'})).toHaveAttribute('href','https://www.satlantis.io/events/42/workshop');
});

test('a BIES-issued ticket can use the signed-in wallet balance once', async ({ page }) => {
    const event = {...upcoming[0], priceSats: 120, hostId: 'fixture-host'};
    const ticket = {id:'fixture-ticket',eventId:event.id,amountSats:120,bolt11:'fixture-invoice',status:'PENDING',verifySupported:true,
        expiresAt: new Date(Date.now()+600000).toISOString()};
    let sends = 0;
    let sessions = 0;
    await page.route('**/api/satlantis-wallet/*/session', route => {
        sessions++;
        return route.fulfill({json:{balance:500}});
    });
    await page.route('**/api/events/'+event.id,route => route.fulfill({json:event}));
    await page.route('**/api/events/'+event.id+'/tickets',route => route.fulfill({json:{ticket}}));
    await page.route('**/api/events/'+event.id+'/tickets/'+ticket.id,route => route.fulfill({json:{ticket}}));
    await page.route('**/api/satlantis-wallet/*/pay',route => {
        expect(route.request().postDataJSON()).toEqual({invoice:ticket.bolt11});
        sends++;
        return route.fulfill({json:{paid:true}});
    });
    await page.goto('/events/'+event.id);
    const buy = page.getByRole('group', {name: 'Event actions'}).getByRole('button', {name: 'Buy ticket · 120 sats'});
    await expect(buy).toBeVisible();
    expect(sessions).toBe(0);
    await buy.click();
    const pay = page.getByTestId('tp-pay-wallet-btn');
    await expect(pay).toContainText('500');
    expect(sessions).toBeGreaterThan(0);
    await pay.click();
    await expect(pay).toBeDisabled();
    await expect.poll(() => sends).toBe(1);
    await expect(pay).toBeDisabled();
});

test('course listing actions follow the information supplied by the instructor', async ({ page }) => {
    const course = {id:'course-actions',title:'Permaculture',authorId:'fixture-owner',author:{id:'fixture-owner',profile:{name:'Ana'}},
        status:'active',isPublished:true,category:'OTHER',level:'BEGINNER',format:'WORKSHOP',tags:[],lessons:[],
        listingDetails:{email:'course@example.test',website:'https://example.test/workshop',photos:['/images/projects/volcano_energy.png']}};
    await page.route('**/api/courses/course-actions', route=>route.fulfill({json:course}));
    // Opening the website: recorded here instead of leaving for another site
    await page.addInitScript(() => { window.openedUrls = []; window.open = (url) => { window.openedUrls.push(String(url)); return null; }; });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/courses/course-actions');

    // The course's actions are in the app bar's "…" sheet: Website and Contact, and no Location (none given)
    const openActions = () => page.getByRole('button', {name:'Course actions'}).click();
    await openActions();
    const sheet = page.getByRole('dialog', {name:'Course actions'});
    await expect(sheet.getByRole('button', {name:'Contact'})).toBeVisible();
    await expect(sheet.getByRole('button', {name:/^Location/})).toHaveCount(0);
    await sheet.getByRole('button', {name:'Website'}).click();
    await expect.poll(() => page.evaluate(() => window.openedUrls)).toEqual([course.listingDetails.website]);

    // Contact → Email: the address, and a mailto link to it
    await openActions();
    await sheet.getByRole('button', {name:'Contact'}).click();
    await page.getByRole('dialog', {name:'Contact'}).getByRole('button', {name:/Email/}).click();
    await expect(page.getByRole('dialog', {name:'Email'}).getByRole('link', {name:'Open in email app'})).toHaveAttribute('href','mailto:course@example.test');
    await page.keyboard.press('Escape');

    // The instructor's photos, and the instructor's profile
    await expect(page.getByRole('button', {name:'Open Permaculture, photo 1 of 1'})).toBeVisible();
    await expect(page.getByRole('link', {name:/Ana/}).first()).toHaveAttribute('href','/builder/fixture-owner');
});
