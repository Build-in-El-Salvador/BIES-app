import { test, expect } from '@playwright/test';
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure';

test('linking a new attendee returns a proof to the open form', async ({ page, baseURL }) => {
    const server = new URL(baseURL).origin;
    const app = 'https://app.buildinelsalvador.com';
    const site = 'https://buildinelsalvador.com';
    const id = '944071c2-3b89-4af6-8399-6847320106ef';
    const secret = generateSecretKey();
    const user = { id:'fixture', nostrPubkey:getPublicKey(secret), role:'ATTENDEE', termsAccepted:true, profile:{} };
    const claims = { site, id, purpose:'bies-membership-application-v1', pubkey:user.nostrPubkey, exp:Math.floor(Date.now()/1000)+600 };
    const proof = Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + '0'.repeat(64);
    await page.exposeFunction('fixtureSign', event => finalizeEvent(event,secret));
    await page.addInitScript(({ app, pubkey }) => {
        if (location.origin !== app) return;
        window.__TEST_NIP46_RELAYS = ['wss://relay.example.invalid'];
        window.nostr = { getPublicKey:async () => pubkey, signEvent:e => window.fixtureSign(e) };
    }, { app, pubkey:user.nostrPubkey });
    // Keep the two public browser origins while serving app assets from the local build.
    await page.route(app+'/**', async route => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith('/api/')) return route.fulfill({ json:{} });
        await route.fulfill({ response:await route.fetch({ url:server + url.pathname + url.search }) });
    });
    await page.route(site+'/pair-test', route => route.fulfill({ contentType:'text/html', body:`
        <input id="draft" value="My application">
        <iframe src="${app}/membership-pair.html?site=${encodeURIComponent(site)}&id=${id}"></iframe>
        <script>addEventListener('message',e=>{
            const frame=document.querySelector('iframe');
            if (frame && e.origin===${JSON.stringify(app)} && e.source===frame.contentWindow && e.data.type==='bies-pair-complete') {
                document.body.dataset.proof=e.data.proof;frame.remove();document.querySelector('input').focus();
            }
        });</script>` }));
    await page.route(app+'/api/auth/nostr-challenge?**',route => route.fulfill({json:{challenge:'fixture challenge'}}));
    await page.route(app+'/api/auth/nostr-login',async route => {
        const body=route.request().postDataJSON();
        expect(body.membershipApplicant).toBe(true);
        expect(body.signedEvent.content).toBe('fixture challenge');
        expect(verifyEvent(body.signedEvent)).toBe(true);
        await route.fulfill({json:{user,token:'test.'+Buffer.from(JSON.stringify({exp:claims.exp})).toString('base64url')+'.test'}});
    });
    await page.route(app+'/api/auth/membership-identity',async route => {
        expect(route.request().postDataJSON()).toEqual({ site, id });
        await route.fulfill({json:{proof}});
    });
    await page.routeWebSocket('wss://relay.example.invalid/**', socket => socket.close());
    await page.goto(site+'/pair-test');
    await page.frameLocator('iframe').getByRole('button',{name:'Use browser signer'}).click();
    await expect(page.locator('body')).toHaveAttribute('data-proof',proof);
    await expect(page.locator('#draft')).toBeFocused();
    await expect(page.locator('#draft')).toHaveValue('My application');
});
