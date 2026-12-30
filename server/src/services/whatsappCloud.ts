// WhatsApp Cloud API (Meta's hosted WhatsApp Business Platform): sending
// messages from the BIES business number and reading its webhooks.
//
// BIES's general number stays in the WhatsApp Business app on the team's
// phone while Buildy uses the API ("coexistence"). Meta only connects such
// numbers through a partner, so the client can talk to Meta directly or
// through Kapso, whose API and webhooks keep Meta's format.
//
// Configured by environment (see server/.env.example):
//   WHATSAPP_PROVIDER         "meta" (default) or "kapso"
//   WHATSAPP_TOKEN            Meta: a System User token. Kapso: the project API key
//   WHATSAPP_PHONE_NUMBER_ID  the business number's id
//   WHATSAPP_APP_SECRET       Meta: App settings → Basic; signs every webhook
//   WHATSAPP_WEBHOOK_SECRET   Kapso: the secret set on the webhook
//   WHATSAPP_VERIFY_TOKEN     Meta: any long random string, also typed into the webhook settings
//   WHATSAPP_BUSINESS_NUMBER  the number applicants message, for wa.me links
//   WHATSAPP_API_BASE         optional override of the provider's API base URL
//   WHATSAPP_DRY_RUN=1        record messages without sending them
// Without a token and number id nothing is sent: messages are stored as
// "not_sent" so the admin screen shows what Buildy would have said.

import { createHmac, timingSafeEqual } from 'node:crypto';

const GRAPH = 'https://graph.facebook.com/';

interface Provider { name: 'kapso' | 'meta'; base: string; auth: (token: string) => Record<string, string>; signatureHeader: string; secret: string | undefined }

function provider(): Provider {
    if ((process.env.WHATSAPP_PROVIDER || '').toLowerCase() === 'kapso') return {
        name: 'kapso',
        base: process.env.WHATSAPP_API_BASE || 'https://api.kapso.ai/meta/whatsapp/v24.0',
        auth: (token) => ({ 'X-API-Key': token }),
        signatureHeader: 'X-Webhook-Signature',
        secret: process.env.WHATSAPP_WEBHOOK_SECRET,
    };
    return {
        name: 'meta',
        base: process.env.WHATSAPP_API_BASE || GRAPH + (process.env.WHATSAPP_API_VERSION || 'v27.0'),
        auth: (token) => ({ Authorization: 'Bearer ' + token }),
        signatureHeader: 'X-Hub-Signature-256',
        secret: process.env.WHATSAPP_APP_SECRET,
    };
}

/** The header that carries the webhook signature for the configured provider. */
export const signatureHeader = () => provider().signatureHeader;

export interface Recipient { waUserId?: string | null; waId?: string | null; phone?: string | null }
export interface SendResult { id?: string; delivery: 'sent' | 'not_sent' | 'failed'; error?: string }

/** WhatsApp didn't take the message to them: as far as they know, nothing was said. */
export const undelivered = (message: { delivery: string } | null | undefined) => message?.delivery === 'failed' || message?.delivery === 'not_sent';

// WhatsApp can report a message as failed before the app has stored it: kept
// here for ten minutes, for whoever stores it (buildyInbox.service.ts, stored).
const failedFirst = new Map<string, { error: string; at: number }>();
export function noteFailure(id: string, error: string) {
    for (const [key, f] of failedFirst) if (Date.now() - f.at > 600_000) failedFirst.delete(key);
    failedFirst.set(id, { error, at: Date.now() });
}
export function takeFailure(id: string | null | undefined) {
    const found = id ? failedFirst.get(id) : undefined;
    if (found) failedFirst.delete(id!);
    return found ?? null;
}

export function whatsappReady(): boolean {
    return Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) && process.env.WHATSAPP_DRY_RUN !== '1';
}

export function whatsappStatus() {
    return {
        sending: whatsappReady(),
        dryRun: process.env.WHATSAPP_DRY_RUN === '1',
        provider: provider().name,
        webhook: Boolean(provider().secret),
        number: businessNumber(),
    };
}

/** The business number as digits, for wa.me links ("50370000000"). */
export function businessNumber(): string {
    return (process.env.WHATSAPP_BUSINESS_NUMBER || '').replace(/\D/g, '');
}

/** A click-to-chat link that opens WhatsApp with the message already typed. */
export function chatLink(text: string): string {
    const number = businessNumber();
    return number ? 'https://wa.me/' + number + '?text=' + encodeURIComponent(text) : '';
}

/** Address a message: phone-based id first, then WhatsApp's user id. */
function address(to: Recipient): Record<string, string> | null {
    const digits = (to.waId || to.phone || '').replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) return { to: digits };
    if (to.waUserId) return { recipient: to.waUserId };
    return null;
}

// ─── "Typing…" ───────────────────────────────────────────────────────────────
// While Buildy works on a reply, the person sees their message read and
// "typing…". WhatsApp drops the indicator after about 25 seconds, or when
// the next message reaches them, so it's renewed every 20 seconds (for at
// most 90) until something is sent to them. A message going out first waits
// for any renewal in flight, so "typing…" never shows after the reply.

const TYPING_EVERY_MS = 20_000, TYPING_FOR_MS = 90_000;
const typing = new Map<string, { timer: ReturnType<typeof setInterval>; inFlight: Promise<unknown> }>();
const typingKey = (target: Record<string, string>) => target.to ? 'to:' + target.to : target.recipient ? 'user:' + target.recipient : '';

/** Mark their message read and show "typing…" until the next message to them goes out. */
export function startTyping(to: Recipient, messageId: string) {
    const target = address(to);
    if (!whatsappReady() || !target || !messageId) return;
    const key = typingKey(target);
    void stopTypingFor(key);
    const { base, auth } = provider();
    const url = base + '/' + process.env.WHATSAPP_PHONE_NUMBER_ID + '/messages';
    const show = () => fetch(url, {
        method: 'POST',
        headers: { ...auth(process.env.WHATSAPP_TOKEN!), 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: messageId, typing_indicator: { type: 'text' } }),
        signal: AbortSignal.timeout(5_000),
    }).catch(() => { /* only a courtesy */ });
    const started = Date.now();
    const entry = { inFlight: show(), timer: setInterval(() => {
        if (Date.now() - started + TYPING_EVERY_MS > TYPING_FOR_MS) { clearInterval(entry.timer); typing.delete(key); return; }
        entry.inFlight = show();
    }, TYPING_EVERY_MS) };
    entry.timer.unref?.();
    typing.set(key, entry);
}

/** Stop renewing "typing…" for them, once any renewal in flight has landed (at most 2 seconds). */
export function stopTyping(to: Recipient) {
    const target = address(to);
    return target ? stopTypingFor(typingKey(target)) : Promise.resolve();
}

async function stopTypingFor(key: string) {
    const entry = key ? typing.get(key) : undefined;
    if (!entry) return;
    clearInterval(entry.timer);
    typing.delete(key);
    await Promise.race([entry.inFlight, new Promise((resolve) => setTimeout(resolve, 2_000).unref?.())]);
}

async function post(body: Record<string, unknown>): Promise<SendResult> {
    if (!whatsappReady()) return { delivery: 'not_sent', error: 'WhatsApp is not connected' };
    await stopTypingFor(typingKey({ to: String(body.to || ''), recipient: String(body.recipient || '') }));
    const { base, auth } = provider();
    const url = base + '/' + process.env.WHATSAPP_PHONE_NUMBER_ID + '/messages';
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { ...auth(process.env.WHATSAPP_TOKEN!), 'Content-Type': 'application/json' },
            body: JSON.stringify({ messaging_product: 'whatsapp', ...body }),
            signal: AbortSignal.timeout(15_000),
        });
        const data = await res.json().catch(() => ({})) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } };
        if (!res.ok || !data.messages?.[0]?.id) {
            const error = data.error ? (data.error.code ? data.error.code + ': ' : '') + (data.error.message || 'error') : 'HTTP ' + res.status;
            return { delivery: 'failed', error: error.slice(0, 300) };
        }
        return { id: data.messages[0].id, delivery: 'sent' };
    } catch (err) {
        return { delivery: 'failed', error: String((err as Error)?.message || err).slice(0, 300) };
    }
}

/** A free-form text. Only delivered inside the 24-hour customer service window. */
export async function sendText(to: Recipient, body: string): Promise<SendResult> {
    const target = address(to);
    if (!target) return { delivery: 'failed', error: 'No WhatsApp address for this applicant' };
    return post({ ...target, type: 'text', text: { body: body.slice(0, 4096), preview_url: /https?:\/\//.test(body) } });
}

export interface MenuRow { id: string; title: string; description?: string }

/**
 * A message with WhatsApp's list button: tapping it opens the rows to choose
 * from (up to 10; titles up to 24 characters, descriptions 72). Like any
 * free-form message, only inside the 24-hour window.
 */
export async function sendMenu(to: Recipient, body: string, button: string, section: string, rows: MenuRow[]): Promise<SendResult> {
    const target = address(to);
    if (!target) return { delivery: 'failed', error: 'No WhatsApp address for this contact' };
    return post({
        ...target, type: 'interactive',
        interactive: { type: 'list', body: { text: body.slice(0, 1024) }, action: {
            button: button.slice(0, 20),
            sections: [{ title: section.slice(0, 24), rows: rows.slice(0, 10).map(r => ({ id: r.id, title: r.title.slice(0, 24), ...(r.description ? { description: r.description.slice(0, 72) } : {}) })) }],
        } },
    });
}

/** A message with up to three reply buttons (titles up to 20 characters). */
export async function sendButtons(to: Recipient, body: string, buttons: { id: string; title: string }[]): Promise<SendResult> {
    const target = address(to);
    if (!target) return { delivery: 'failed', error: 'No WhatsApp address for this contact' };
    return post({
        ...target, type: 'interactive',
        interactive: { type: 'button', body: { text: body.slice(0, 1024) }, action: {
            buttons: buttons.slice(0, 3).map(b => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })),
        } },
    });
}

/** An approved template, for messages outside the 24-hour window. */
export async function sendTemplate(to: Recipient, name: string, language: string, params: string[]): Promise<SendResult> {
    const target = address(to);
    if (!target) return { delivery: 'failed', error: 'No WhatsApp address for this applicant' };
    return post({
        ...target, type: 'template',
        template: { name, language: { code: language }, components: params.length ? [{ type: 'body', parameters: params.map(text => ({ type: 'text', text: text.slice(0, 1000) })) }] : [] },
    });
}

/** How long to wait before each look for a voice note's transcript (ms). */
const transcriptWaits = () => (process.env.WHATSAPP_TRANSCRIPT_WAITS_MS || '2000,3000,5000,5000,10000,15000')
    .split(',').map(Number).filter(n => Number.isFinite(n) && n >= 0);

/**
 * The transcript of a voice note. Meta doesn't transcribe audio; Kapso does,
 * on its side, a few seconds after the message arrives, so this looks a few
 * times (about 40 seconds in all). '' when there is none: talking to Meta
 * directly, no speech, or the transcription failed.
 */
export async function voiceTranscript(messageId: string): Promise<string> {
    const { name, base, auth } = provider();
    if (name !== 'kapso' || !whatsappReady()) return '';
    const url = base + '/' + process.env.WHATSAPP_PHONE_NUMBER_ID + '/messages/' + encodeURIComponent(messageId) + '?fields=' + encodeURIComponent('kapso(default)');
    for (const wait of transcriptWaits()) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        try {
            const res = await fetch(url, { headers: auth(process.env.WHATSAPP_TOKEN!), signal: AbortSignal.timeout(10_000) });
            if (res.status === 404) continue; // Kapso hasn't stored it yet
            if (!res.ok) return '';
            const kapso = ((await res.json().catch(() => ({}))) as { kapso?: Record<string, any> }).kapso || {};
            // Kapso's message events carry kapso.transcript.text; its content
            // field ends with "Transcript: …" too.
            const text = typeof kapso.transcript === 'string' ? kapso.transcript
                : typeof kapso.transcript?.text === 'string' ? kapso.transcript.text
                : /(?:^|\n)Transcript:\s*([\s\S]+)$/.exec(String(kapso.content || ''))?.[1] || '';
            if (text.trim()) return text.trim().slice(0, 4000);
            if (kapso.processing_status === 'failed') return '';
        } catch { /* try again after the next wait */ }
    }
    return '';
}

/**
 * HMAC-SHA256 of the raw body: Meta's X-Hub-Signature-256 ("sha256=<hex>",
 * keyed with the app secret) or Kapso's X-Webhook-Signature (hex, keyed with
 * the webhook secret).
 */
export function validSignature(raw: Buffer, header: string | undefined): boolean {
    const secret = provider().secret;
    const match = /^(?:sha256=)?([a-f0-9]{64})$/.exec(header || '');
    if (!secret || !match) return false;
    const expected = createHmac('sha256', secret).update(raw).digest();
    return timingSafeEqual(expected, Buffer.from(match[1]!, 'hex'));
}

/** A message to our number. `choice`: the id of the menu row or button they tapped. */
export interface Inbound { id: string; waUserId: string | null; waId: string | null; name: string; text: string; type: string; at: Date; choice?: string }
export interface StatusUpdate { id: string; status: string; error: string }
/** A message the team sent from the WhatsApp Business app (coexistence). */
export interface Echo { id: string; waId: string | null; waUserId: string | null; text: string; at: Date }

/** Pull messages and delivery updates for our number out of a webhook body. */
export function readWebhook(payload: unknown): { messages: Inbound[]; statuses: StatusUpdate[]; echoes: Echo[] } {
    const messages: Inbound[] = [], statuses: StatusUpdate[] = [], echoes: Echo[] = [];
    const ours = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const entries = (payload as { object?: string; entry?: unknown[] })?.entry;
    if ((payload as { object?: string })?.object !== 'whatsapp_business_account' || !Array.isArray(entries)) return { messages, statuses, echoes };
    for (const entry of entries) {
        for (const change of (entry as { changes?: unknown[] })?.changes || []) {
            const { field, value } = change as { field?: string; value?: Record<string, any> };
            if (!value || (ours && value.metadata?.phone_number_id && value.metadata.phone_number_id !== ours)) continue;
            if (field === 'smb_message_echoes') {
                for (const e of Array.isArray(value.message_echoes) ? value.message_echoes : []) {
                    if (typeof e?.id !== 'string') continue;
                    echoes.push({
                        id: e.id, text: String(e.text?.body || (e.type ? '[' + e.type + ']' : '')).slice(0, 4000),
                        waId: typeof e.to === 'string' ? e.to : null, waUserId: typeof e.to_user_id === 'string' ? e.to_user_id : null,
                        at: new Date((Number(e.timestamp) || Date.now() / 1000) * 1000),
                    });
                }
                continue;
            }
            if (field !== 'messages') continue;
            const contacts: any[] = Array.isArray(value.contacts) ? value.contacts : [];
            for (const m of Array.isArray(value.messages) ? value.messages : []) {
                if (typeof m?.id !== 'string') continue;
                const contact = contacts.find(c => (m.from && c.wa_id === m.from) || (m.from_user_id && c.user_id === m.from_user_id)) || contacts[0] || {};
                const text = m.type === 'text' ? String(m.text?.body || '')
                    : m.type === 'button' ? String(m.button?.text || '')
                    : m.type === 'interactive' ? String(m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '') : '';
                const reply = m.type === 'interactive' ? (m.interactive?.list_reply || m.interactive?.button_reply) : null;
                messages.push({
                    id: m.id, type: String(m.type || ''), text: text.slice(0, 4000),
                    ...(typeof reply?.id === 'string' ? { choice: reply.id.slice(0, 100) } : {}),
                    waId: typeof m.from === 'string' ? m.from : (typeof contact.wa_id === 'string' ? contact.wa_id : null),
                    waUserId: typeof m.from_user_id === 'string' ? m.from_user_id : (typeof contact.user_id === 'string' ? contact.user_id : null),
                    name: String(contact.profile?.name || '').slice(0, 120),
                    at: new Date((Number(m.timestamp) || Date.now() / 1000) * 1000),
                });
            }
            for (const s of Array.isArray(value.statuses) ? value.statuses : []) {
                if (typeof s?.id !== 'string' || typeof s.status !== 'string') continue;
                const error = Array.isArray(s.errors) && s.errors[0] ? String(s.errors[0].code || '') + ' ' + String(s.errors[0].title || s.errors[0].message || '') : '';
                statuses.push({ id: s.id, status: s.status, error: error.trim().slice(0, 300) });
            }
        }
    }
    return { messages, statuses, echoes };
}
