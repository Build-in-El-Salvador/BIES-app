import { expect, test } from '@playwright/test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QRCodeSVG } from 'qrcode.react';
import { BunkerSigner, createNostrConnectURI } from 'nostr-tools/nip46';
import { SimplePool } from 'nostr-tools/pool';
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { startMockRelay, mockRelayPort } from './helpers/mockRelay.js';

let relay;
test.beforeAll(() => { relay = startMockRelay(mockRelayPort(18862)); });
test.afterAll(async () => { await relay?.close(); });

for (const scenario of [
    { title: 'scan a QR and approve one HTTP sign-in', useCamera: true, approve: true },
    { title: 'paste a link and decline a Satlantis login', useCamera: false, approve: false },
    { title: 'confirm a hosted Satlantis login with an email code', useCamera: false, approve: true, hosted: true },
]) {
    const { title, useCamera, approve, hosted = false } = scenario;
    test(title, async ({ page }) => {
        const key = generateSecretKey();
        const clientKey = generateSecretKey();
        const pubkey = getPublicKey(key);
        const details = { clientPubkey: getPublicKey(clientKey), secret: crypto.randomUUID(), name: 'QR test client' };
        const remoteRelay = 'wss://qr-relay.example/';
        const scanLink = createNostrConnectURI({ ...details, relays: [remoteRelay] });
        const clientLink = createNostrConnectURI({ ...details, relays: [relay.url] });
        const svg = renderToStaticMarkup(createElement(QRCodeSVG, { value: scanLink, size: 600, marginSize: 4, xmlns: "http://www.w3.org/2000/svg" }));
        const cameraImage = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
        await page.addInitScript(({ hex, localRelay, remoteRelay, cameraImage, useCamera, hosted }) => {
            const now = Math.floor(Date.now() / 1000);
            localStorage.setItem('bies_token', 'demo.' + btoa(JSON.stringify({ exp: now + 3600, iat: now })) + '.local');
            localStorage.setItem('bies_login_method', hosted ? 'hosted' : 'nsec');
            localStorage.setItem('i18nextLng', 'en');
            if (!hosted) sessionStorage.setItem('bies_sk_session', hex);
            window.WebSocket = class extends WebSocket {
                constructor(url, protocols) {
                    super(String(url) === remoteRelay ? localRelay : url, protocols);
                }
            };
            navigator.mediaDevices.getUserMedia = async () => {
                if (!useCamera) throw new DOMException('No camera in this fixture', 'NotAllowedError');
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 600;
                const qr = new Image();
                qr.src = cameraImage;
                await qr.decode();
                const context = canvas.getContext('2d');
                const draw = () => context.drawImage(qr, 0, 0);
                draw();
                const stream = canvas.captureStream(10);
                const timer = setInterval(() => {
                    if (stream.active) draw(); else clearInterval(timer);
                }, 100);
                return stream;
            };
        }, { hex: Buffer.from(key).toString('hex'), localRelay: process.env.BIES_E2E_BROWSER_RELAY || relay.url, remoteRelay, cameraImage, useCamera, hosted });
        await page.route('**/api/**', async route => {
            const path = new URL(route.request().url()).pathname;
            if (path === '/api/account/remote-login/start') return route.fulfill({ json: { email: 'member@example.test' } });
            if (path === '/api/account/remote-login/sign') {
                const { event, code } = route.request().postDataJSON();
                expect(code).toBe('123456');
                return route.fulfill({ json: { event: finalizeEvent(event, key) } });
            }
            const user = { id: 'qr-member', nostrPubkey: pubkey, role: 'BUILDER', termsAccepted: true,
                communityAccess: true, hostedKey: hosted, profile: { name: 'QR member' } };
            const data = path === '/api/auth/me' ? user : path === '/api/settings/nostr'
                ? { parts: [], on: false, hosted: false } : { flags: {}, data: [], count: 0, notifications: [] };
            await route.fulfill({ json: data });
        });
        // Settings → Nostr → Nostr identity has the "scan a sign-in QR" row
        await page.goto('/settings/nostr/identity');
        await page.getByTestId('nostr-scan-login').click();
        if (!useCamera) {
            await page.getByRole('button', { name: 'Enter manually' }).click();
            await page.getByLabel('Nostr Connect link').fill('not a sign-in QR');
            await page.getByRole('button', { name: 'Review connection' }).click();
            await expect(page.getByRole('alert')).toBeVisible();
            await page.getByLabel('Nostr Connect link').fill(scanLink);
            await page.getByRole('button', { name: 'Review connection' }).click();
        }
        await expect(page.getByText(details.name, { exact: true })).toBeVisible();
        const pool = new SimplePool();
        let client;
        try {
            const pairing = BunkerSigner.fromURI(clientKey, clientLink, { pool }, 12000);
            pairing.catch(() => {});
            await page.getByRole('button', { name: 'Connect', exact: true }).click();
            client = await pairing;
            expect(await client.getPublicKey()).toBe(pubkey);
            const created_at = Math.floor(Date.now() / 1000);
            await expect(client.signEvent({ kind: 1, content: 'post', tags: [], created_at })).rejects.toEqual('Only current sign-in requests are supported');
            await expect(page.getByRole('alert')).toContainText('does not recognize');
            const event = useCamera
                ? { kind: 27235, content: 'challenge', tags: [['u','https://client.example/api/auth/nostr-login'],['method','POST']], created_at }
                : { kind: 27236, content: '{"name":"QR member"}', tags: [['auth','satlantis']], created_at };
            const proof = client.signEvent(event);
            proof.catch(() => {});
            await expect(page.getByText(useCamera ? 'POST https://client.example/api/auth/nostr-login' : 'Satlantis', { exact: true })).toBeVisible();
            if (hosted) {
                await expect(page.getByRole('button', { name: 'Approve sign-in' })).toBeDisabled();
                await page.getByRole('button', {name:'Email me a code'}).click();
                await page.getByLabel('Code from your BIES email').fill('123456');
            }
            if (approve) {
                await page.getByRole('button', { name: 'Approve sign-in' }).click();
                const signed = await proof;
                expect(signed).toMatchObject({ ...event, pubkey });
                expect(verifyEvent(signed)).toBe(true);
                await expect(page.getByRole('status')).toContainText('Sign-in proof sent');
                await expect(client.signEvent(event)).rejects.toEqual('Scan a new QR for another sign-in');
            } else {
                await page.getByText('Profile data included in this sign-in').click();
                await expect(page.getByText(event.content, { exact: true })).toBeVisible();
                await page.getByRole('button', { name: 'Decline' }).click();
                await expect(proof).rejects.toEqual('User declined');
            }
        } finally {
            await client?.close();
            pool.destroy();
        }
    });
}
