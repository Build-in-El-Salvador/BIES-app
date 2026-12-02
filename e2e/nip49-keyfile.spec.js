import { test, expect } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { encrypt as nip49Encrypt } from 'nostr-tools/nip49';
import { nip19 } from 'nostr-tools';

/**
 * NIP-49 key backups: signing in with a password-protected .nostrkey file, or
 * a pasted ncryptsec, from the Key File tab of the Nostr sign-in page.
 *
 * Sign-up no longer makes a key file (the encrypt-and-download step and the
 * raw-nsec migration prompt were removed in March 2026), so the tests build
 * the file here, in the format the app writes (services/keyfileService.js).
 */

const TEST_PASSWORD = 'TestPassword123!';

/** A fresh identity and its .nostrkey file. Low scrypt cost (logn 8) keeps the in-browser unlock quick. */
function makeKeyfile() {
    const sk = generateSecretKey();
    const npub = nip19.npubEncode(getPublicKey(sk));
    const ncryptsec = nip49Encrypt(sk, TEST_PASSWORD, 8, 0x02);
    const json = JSON.stringify({
        format: 'nostrkey', version: 1, npub, ncryptsec,
        created_at: new Date().toISOString(), client: 'BIES v1.0',
    }, null, 2);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bies-nip49-'));
    const filePath = path.join(dir, `nostr-${npub.slice(5, 13)}.nostrkey`);
    fs.writeFileSync(filePath, json);
    return { sk, npub, ncryptsec, filePath, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function openKeyFileTab(page) {
    await page.goto('/login/nostr'); // /login starts with email
    await page.click('.mode-tab:has-text("Key File")');
    await expect(page.locator('.mode-tab.active:has-text("Key File")')).toBeVisible();
}

test.describe('NIP-49 key file sign-in', () => {
    let key;
    test.beforeEach(() => { key = makeKeyfile(); });
    test.afterEach(() => key?.cleanup());

    test('the Key File tab takes a .nostrkey file or a pasted ncryptsec, and a password', async ({ page }) => {
        await openKeyFileTab(page);
        await expect(page.getByRole('button', { name: 'Choose a .nostrkey file' })).toBeVisible();
        const acceptAttr = await page.locator('input[type="file"]').getAttribute('accept');
        expect(acceptAttr).toContain('.nostrkey');
        expect(acceptAttr).toContain('.json');
        expect(acceptAttr).toContain('.txt');
        await expect(page.getByLabel('Encrypted backup')).toHaveAttribute('placeholder', 'ncryptsec1…');
        await expect(page.getByLabel('Password of the key file')).toHaveAttribute('type', 'password');
        // Nothing to unlock yet
        await expect(page.getByRole('button', { name: 'Unlock and sign in' })).toBeDisabled();
    });

    test('a chosen file shows its name in place of the paste box', async ({ page }) => {
        await openKeyFileTab(page);
        await page.locator('input[type="file"]').setInputFiles(key.filePath);
        await expect(page.getByRole('button', { name: path.basename(key.filePath) })).toBeVisible();
        await expect(page.getByLabel('Encrypted backup')).toHaveValue('');
        await expect(page.getByRole('button', { name: 'Unlock and sign in' })).toBeEnabled();
    });

    test('a wrong password is refused and nobody is signed in', async ({ page }) => {
        await openKeyFileTab(page);
        await page.locator('input[type="file"]').setInputFiles(key.filePath);
        await page.getByLabel('Password of the key file').fill('WrongPassword999!');
        await page.getByRole('button', { name: 'Unlock and sign in' }).click();
        await expect(page.getByText('Wrong password, or the file is damaged.')).toBeVisible({ timeout: 15_000 });
        expect(await page.evaluate(() => localStorage.getItem('bies_token'))).toBeNull();
    });

    test('something that is not a key backup is refused', async ({ page }) => {
        await openKeyFileTab(page);
        await page.getByLabel('Encrypted backup').fill('invalidstring123');
        await page.getByRole('button', { name: 'Unlock and sign in' }).click();
        await expect(page.getByText("That isn't a key file or an encrypted backup.")).toBeVisible();
    });

    test('round trip: the .nostrkey file and its password sign in, and no nsec is stored', async ({ page }) => {
        await openKeyFileTab(page);
        await page.locator('input[type="file"]').setInputFiles(key.filePath);
        await page.getByLabel('Password of the key file').fill(TEST_PASSWORD);
        await page.getByRole('button', { name: 'Unlock and sign in' }).click();

        // Signed in as the file's identity; sign-in lands on the Directory
        await page.waitForURL(/\/directory$/, { timeout: 30_000 });
        const stored = await page.evaluate(() => ({
            token: localStorage.getItem('bies_token'),
            user: JSON.parse(localStorage.getItem('bies_user') || 'null'),
            local: JSON.stringify({ ...localStorage }),
            session: JSON.stringify({ ...sessionStorage }),
        }));
        expect(stored.token).toBeTruthy();
        expect(stored.user?.nostrPubkey).toBe(nip19.decode(key.npub).data);
        // The secret key is never kept in browser storage as an nsec
        expect(stored.local).not.toContain('nsec1');
        expect(stored.session).not.toContain('nsec1');
        expect(stored.local).not.toContain(Buffer.from(key.sk).toString('hex'));
    });

    test('a pasted ncryptsec and its password sign in', async ({ page }) => {
        await openKeyFileTab(page);
        await page.getByLabel('Encrypted backup').fill(key.ncryptsec);
        await page.getByLabel('Password of the key file').fill(TEST_PASSWORD);
        await page.getByRole('button', { name: 'Unlock and sign in' }).click();
        await page.waitForURL(/\/directory$/, { timeout: 30_000 });
        expect(await page.evaluate(() => JSON.parse(localStorage.getItem('bies_user') || 'null')?.nostrPubkey))
            .toBe(nip19.decode(key.npub).data);
    });
});

test.describe('Nostr sign-in tabs', () => {
    test('login mode tabs switch between nsec, seed phrase, key file and remote signer', async ({ page }) => {
        await page.goto('/login/nostr');

        // Default tab is the nsec key
        await expect(page.locator('.mode-tab.active:has-text("nsec Key")')).toBeVisible();
        await expect(page.locator('input[placeholder="Paste your nsec private key"]')).toBeVisible();

        await page.click('.mode-tab:has-text("Seed Phrase")');
        await expect(page.locator('textarea[placeholder="Your 12 or 24 seed words"]')).toBeVisible();
        await expect(page.locator('input[placeholder="Paste your nsec private key"]')).toHaveCount(0);

        await page.click('.mode-tab:has-text("Key File")');
        await expect(page.getByRole('button', { name: 'Choose a .nostrkey file' })).toBeVisible();

        await page.click('.mode-tab:has-text("Remote")');
        await expect(page.locator('.mode-tab:has-text("Paste bunker URI")')).toBeVisible();

        await page.click('.mode-tab:has-text("nsec Key")');
        await expect(page.locator('input[placeholder="Paste your nsec private key"]')).toBeVisible();
    });
});
