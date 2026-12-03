/**
 * The WhatsApp client talks to Meta directly or through Kapso (a Meta partner
 * that connects numbers still used in the WhatsApp Business app). Same message
 * bodies and webhook payloads; the address, key header and signature differ.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { sendText, validSignature, signatureHeader, readWebhook } from '../whatsappCloud';

const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; vi.unstubAllGlobals(); });

function configure(env: Record<string, string>) {
    Object.assign(process.env, { WHATSAPP_TOKEN: 'key-123', WHATSAPP_PHONE_NUMBER_ID: '42', WHATSAPP_DRY_RUN: '', ...env });
}

describe('WhatsApp client providers', () => {
    it('sends through Meta with a bearer token by default', async () => {
        configure({ WHATSAPP_PROVIDER: '' });
        const fetch = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] })));
        vi.stubGlobal('fetch', fetch);
        expect(await sendText({ phone: '+503 7000 1111' }, 'hello')).toEqual({ id: 'wamid.1', delivery: 'sent' });
        const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('https://graph.facebook.com/v27.0/42/messages');
        expect(init.headers).toMatchObject({ Authorization: 'Bearer key-123' });
        expect(JSON.parse(String(init.body))).toMatchObject({ messaging_product: 'whatsapp', to: '50370001111', type: 'text', text: { body: 'hello' } });
    });

    it('sends through Kapso with its API key header', async () => {
        configure({ WHATSAPP_PROVIDER: 'kapso' });
        const fetch = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.2' }] })));
        vi.stubGlobal('fetch', fetch);
        await sendText({ waId: '50370001111' }, 'hello');
        const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('https://api.kapso.ai/meta/whatsapp/v24.0/42/messages');
        expect(init.headers).toMatchObject({ 'X-API-Key': 'key-123' });
    });

    it('checks each provider’s webhook signature with its own secret', () => {
        const raw = Buffer.from('{"object":"whatsapp_business_account"}');
        configure({ WHATSAPP_PROVIDER: '', WHATSAPP_APP_SECRET: 'meta-secret', WHATSAPP_WEBHOOK_SECRET: 'kapso-secret' });
        expect(signatureHeader()).toBe('X-Hub-Signature-256');
        expect(validSignature(raw, 'sha256=' + createHmac('sha256', 'meta-secret').update(raw).digest('hex'))).toBe(true);
        expect(validSignature(raw, 'sha256=' + createHmac('sha256', 'kapso-secret').update(raw).digest('hex'))).toBe(false);
        process.env.WHATSAPP_PROVIDER = 'kapso';
        expect(signatureHeader()).toBe('X-Webhook-Signature');
        expect(validSignature(raw, createHmac('sha256', 'kapso-secret').update(raw).digest('hex'))).toBe(true);
        expect(validSignature(raw, undefined)).toBe(false);
    });

    it('reads replies the team sends from the WhatsApp Business app', () => {
        configure({ WHATSAPP_PROVIDER: '' });
        const { echoes, messages } = readWebhook({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'smb_message_echoes', value: {
            metadata: { phone_number_id: '42' },
            message_echoes: [{ from: '50370000000', to: '50370001111', to_user_id: 'SV.1', id: 'wamid.e', timestamp: '1700255121', type: 'text', text: { body: 'Hi!' } }],
        } }] }] });
        expect(messages).toEqual([]);
        expect(echoes).toEqual([{ id: 'wamid.e', waId: '50370001111', waUserId: 'SV.1', text: 'Hi!', at: new Date(1700255121000) }]);
    });
});
