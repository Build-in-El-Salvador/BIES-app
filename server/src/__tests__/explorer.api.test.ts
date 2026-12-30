/**
 * Explorer applications end to end: the website's signed application, Meta's
 * signed webhooks, Buildy's interview and an admin's decision, against a real
 * SQLite database built from the repo's migrations. WhatsApp's send API is a
 * stand-in that records what Buildy would have sent.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-explorer-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.BIES_MEMBERSHIP_BRIDGE_KEY = 'k'.repeat(40);
    process.env.WHATSAPP_TOKEN = 'test-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '1234567890';
    process.env.WHATSAPP_APP_SECRET = 'app-secret';
    process.env.WHATSAPP_VERIFY_TOKEN = 'verify-me-please';
    process.env.WHATSAPP_BUSINESS_NUMBER = '+503 7000 0000';
    process.env.WHATSAPP_TEMPLATE_UPDATE = 'explorer_update';
    process.env.EXPLORER_INVITE_LINK = 'https://chat.whatsapp.com/TestInvite123';
    process.env.EXPLORER_ECHO_SETTLE_MS = '20';
    process.env.BUILDY_SITE_URL = 'https://site.test';
    return { dir };
});

import { execSync } from 'child_process';
import { createHmac } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import http from 'http';
import express from 'express';
import prisma from '../lib/prisma';
import explorerRoutes from '../routes/explorer.routes';
import explorerAdmin from '../routes/explorerAdmin';
import buildyBotRoutes from '../routes/buildyBot.routes';
import { deleteOldExplorerApplications, sendDueFollowUps, webhooksHandled } from '../services/explorer.service';
import { deleteOldBuildyChats, inTurn } from '../services/buildyInbox.service';
import { resetClaudeLimits, forgetKnowledge } from '../services/buildyClaude';
import { svDay, syncExplorer as syncCrm } from '../services/crm.service';
import { notFromHiddenMembers } from '../services/notification.service';

// What Buildy sent through the Cloud API.
// Menus and buttons: `interactive` is list | button, `options` their ids.
const sent: { to?: string; type: string; body?: string; template?: string; params?: string[]; interactive?: string; options?: string[] }[] = [];
// Kapso's answers when Buildy asks for a voice note's transcript, in order (the last one repeats).
const kapsoMessages = new Map<string, Record<string, unknown>[]>();
// Messages Buildy marked read with "typing…", and where that came among the messages sent.
const typingShown: { id: string; after: number }[] = [];
const KAPSO = 'https://api.kapso.ai/meta/whatsapp/v24.0/1234567890/messages';
const realFetch = globalThis.fetch;
// Claude: the answers it gives, in order (none left: the API refuses the request), and what it was asked.
const claudeAnswers: unknown[] = [];
const claudeAsked: { body: Record<string, any>; beta: string }[] = [];
const SITE_TEXT = '# Build in El Salvador (BIES): test profile\nBIES is a network for builders in El Salvador. We do not rent office space.';
let outCount = 0;
// WhatsApp refuses what's sent while this is on.
let refuseSends = false;
// What happens while Claude is thinking, or before WhatsApp has answered a send (each runs once).
let whileThinking: (() => Promise<unknown>) | null = null;
let whileSending: ((id: string) => Promise<unknown>) | null = null;
const once = async <T extends unknown[]>(task: ((...args: T) => Promise<unknown>) | null, forget: () => void, ...args: T) => { forget(); await task?.(...args); };
let base = '';
let server: http.Server;
let adminId = '';

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
    adminId = (await prisma.user.create({ data: { nostrPubkey: 'f'.repeat(64), isAdmin: true } })).id;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
        if (String(url).startsWith(KAPSO + '/')) {
            const id = decodeURIComponent(String(url).slice(KAPSO.length + 1).split('?')[0]!);
            const answers = kapsoMessages.get(id);
            if (!answers) return new Response('{}', { status: 404 });
            return new Response(JSON.stringify({ id, type: 'audio', kapso: answers.length > 1 ? answers.shift() : answers[0] }), { status: 200 });
        }
        if (String(url) === 'https://site.test/llms-full.txt') return new Response(SITE_TEXT, { status: 200 });
        if (String(url) === 'https://site.test/api/events') return new Response(JSON.stringify({ upcoming: [
            { title: 'Test Mixer', start: '2026-12-17T00:00:00Z', timezone: 'America/El_Salvador', location: 'Test Plaza', tickets_url: 'https://tickets.buildinelsalvador.com/bies/test-mixer/', price_from: 25, currency: 'USD' },
        ] }), { status: 200 });
        if (String(url).startsWith('https://api.anthropic.com/v1/messages')) {
            const headers = new Headers(init?.headers);
            claudeAsked.push({ body: JSON.parse(String(init?.body)), beta: headers.get('anthropic-beta') || '' });
            await once(whileThinking, () => { whileThinking = null; });
            const json = { 'Content-Type': 'application/json' };
            if (!claudeAnswers.length) return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'no answer queued' } }), { status: 400, headers: json });
            return new Response(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
                content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: JSON.stringify(claudeAnswers.shift()) }],
                usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }), { status: 200, headers: json });
        }
        if (String(url).startsWith('https://graph.facebook.com/') || String(url) === KAPSO) {
            const body = JSON.parse(String(init?.body));
            if (body.status === 'read') {
                typingShown.push({ id: body.message_id, after: sent.length, ...(body.typing_indicator?.type === 'text' ? {} : { plain: true }) });
                return new Response(JSON.stringify({ success: true }), { status: 200 });
            }
            if (refuseSends) return new Response(JSON.stringify({ error: { message: 'Message undeliverable' } }), { status: 400 });
            const options = body.interactive && (body.interactive.action.sections?.[0]?.rows ?? body.interactive.action.buttons.map((b: { reply: unknown }) => b.reply));
            sent.push({ to: body.to, type: body.type, body: body.text?.body ?? body.interactive?.body?.text, template: body.template?.name,
                ...(body.template?.components?.[0]?.parameters.length > 1 ? { params: body.template.components[0].parameters.map((p: { text: string }) => p.text) } : {}),
                ...(options ? { interactive: body.interactive.type, options: options.map((o: { id: string }) => o.id) } : {}) });
            const id = 'wamid.out' + (++outCount);
            await once(whileSending, () => { whileSending = null; }, id);
            return new Response(JSON.stringify({ messages: [{ id }] }), { status: 200 });
        }
        return realFetch(url, init);
    }) as typeof fetch;
    const app = express();
    app.use('/api/explorer', explorerRoutes);
    app.use(express.json());
    app.use('/api/admin/explorer', (req, _res, next) => { req.user = { id: adminId } as typeof req.user; next(); }, explorerAdmin);
    app.use('/api/buildy-bot', buildyBotRoutes);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
    globalThis.fetch = realFetch;
    if (server) await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
    fs.rmSync(env.dir, { recursive: true, force: true });
});

/** Auto-approval is off by default: the team decides and Buildy is scored. */
const autoApprove = (on: boolean) => prisma.explorerSettings.upsert({ where: { id: 'explorer' }, create: { id: 'explorer', autoApprove: on }, update: { autoApprove: on } });

beforeEach(async () => {
    sent.length = 0; typingShown.length = 0; refuseSends = false; whileThinking = null; whileSending = null;
    await autoApprove(false);
    // Buildy's enquiry menu is off unless a test switches it on.
    await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { enquiryMenu: false, partnerCallLink: '', partnerCallWith: '', deskAI: false, interviewAI: false, buildyNotes: '', autoIntroductions: false } });
    // Claude is off unless a test gives it a key.
    delete process.env.ANTHROPIC_API_KEY;
    claudeAnswers.length = 0; claudeAsked.length = 0;
    resetClaudeLimits(); forgetKnowledge();
});
/** Claude on, with these answers queued. */
function claude(...answers: unknown[]) { process.env.ANTHROPIC_API_KEY = 'test-anthropic-key'; claudeAnswers.push(...answers); }
const deskAnswer = (fields: Record<string, unknown>) => ({ reply: '', language: 'en', action: 'answer', topic: 'none', company: '', idea: '', team_reason: '', ...fields });
const noFacts = { location: 'unknown', place: '', when: '', work: '', building: '', offer: '', goal: '', experience: '' };
const interviewAnswer = (fields: Record<string, unknown>) => ({ reply: '', language: 'en', status: 'continue', team_reason: '', facts: noFacts, paid_interest: '', ...fields });
const enquiryMenu = (partnerCallLink = 'https://calendly.com/example/partners') =>
    prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { enquiryMenu: true, partnerCallLink } });

async function apply(fields: Record<string, unknown>, key = process.env.BIES_MEMBERSHIP_BRIDGE_KEY!) {
    const body = JSON.stringify({ purpose: 'bies-explorer-v1', ...fields, consent: true, issued: Math.floor(Date.now() / 1000) });
    return realFetch(base + '/api/explorer/applications', {
        method: 'POST', body,
        headers: { 'Content-Type': 'application/json', 'X-BIES-Provision-Signature': createHmac('sha256', key).update(body).digest('hex') },
    });
}

/** Signed as the configured provider signs: Meta's header, or Kapso's (WHATSAPP_PROVIDER=kapso). */
function signature(body: string, secret?: string): Record<string, string> {
    if (!secret && process.env.WHATSAPP_PROVIDER === 'kapso') return { 'X-Webhook-Signature': createHmac('sha256', process.env.WHATSAPP_WEBHOOK_SECRET!).update(body).digest('hex') };
    return { 'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret || 'app-secret').update(body).digest('hex') };
}

let messageCount = 0;
/** An applicant's message: text, or a voice note when `message` is { audio: true }. Waits for Buildy unless `wait` is 0. */
// The webhook answers before it works: each helper waits for that work to end
// (webhooksHandled), not for a guess of how long it takes, which slow runners missed.
async function whatsapp(text: string, from = '50370001111', secret?: string, wait = 300, id = 'wamid.in' + (++messageCount), at = new Date()) {
    const message = text === '<voice>' ? { type: 'audio', audio: { id: 'media.' + id, mime_type: 'audio/ogg; codecs=opus', voice: true } } : { type: 'text', text: { body: text } };
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: '1234567890' },
        contacts: [{ wa_id: from, user_id: 'SV.' + from, profile: { name: 'Applicant' } }],
        messages: [{ id, from, from_user_id: 'SV.' + from, timestamp: String(Math.floor(at.getTime() / 1000)), ...message }],
    } }] }] });
    const res = await realFetch(base + '/api/explorer/whatsapp', {
        method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signature(body, secret) },
    });
    if (wait) await webhooksHandled();
    return res;
}

/** A tap on one of Buildy's menu rows or buttons. */
async function tap(choice: string, title: string, from: string, kind: 'list_reply' | 'button_reply' = 'list_reply') {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: '1234567890' },
        contacts: [{ wa_id: from, user_id: 'SV.' + from, profile: { name: 'Applicant' } }],
        messages: [{ id: 'wamid.in' + (++messageCount), from, from_user_id: 'SV.' + from, timestamp: String(Math.floor(Date.now() / 1000)),
            type: 'interactive', interactive: { type: kind, [kind]: { id: choice, title } } }],
    } }] }] });
    await realFetch(base + '/api/explorer/whatsapp', { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signature(body) } });
    await webhooksHandled();
}

/** Delivery updates for messages Buildy sent. */
async function statuses(...updates: [string, string][]) {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: '1234567890' },
        statuses: updates.map(([id, status]) => ({ id, status, timestamp: String(Math.floor(Date.now() / 1000)) })),
    } }] }] });
    await realFetch(base + '/api/explorer/whatsapp', { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signature(body) } });
    await webhooksHandled();
}

/** A message sent from the WhatsApp Business app on the team's phone, `after` seconds from now. */
async function echo(id: string, to: string, text: string, after = 0) {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'smb_message_echoes', value: {
        metadata: { phone_number_id: '1234567890' },
        message_echoes: [{ from: '50370000000', to, id, timestamp: String(Math.floor(Date.now() / 1000) + after), type: 'text', text: { body: text } }],
    } }] }] });
    await realFetch(base + '/api/explorer/whatsapp', { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signature(body) } });
    await webhooksHandled();
}

const admin = (route: string, init?: RequestInit, client = 'luma health notyet') => realFetch(base + '/api/admin/explorer' + route, { ...init, headers: { 'Content-Type': 'application/json', 'X-BIES-Client': client } });
const handBackAnswer = (fields: Record<string, unknown>) => ({ open: 'nothing', about: '', question: '', reply: '', language: 'en', ...fields });

describe('Explorer applications', () => {
    it('answers Meta’s webhook handshake only with the verify token', async () => {
        const ok = await realFetch(base + '/api/explorer/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me-please&hub.challenge=42');
        expect(ok.status).toBe(200);
        expect(await ok.text()).toBe('42');
        expect((await realFetch(base + '/api/explorer/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42')).status).toBe(403);
        // Same length in characters, not in bytes: still a plain refusal.
        expect((await realFetch(base + '/api/explorer/whatsapp?hub.mode=subscribe&hub.verify_token=' + encodeURIComponent('verify-me-pleasé') + '&hub.challenge=42')).status).toBe(403);
    });

    it('accepts applications only with the website’s signature', async () => {
        expect((await apply({ name: 'Ana Rivera', email: 'ana@example.test', phone: '+503 7000 1111' }, 'x'.repeat(40))).status).toBe(401);
        const res = await apply({ name: 'Ana Rivera', email: 'ana@example.test', phone: '+503 7000 1111' });
        expect(res.status).toBe(201);
        const { code, whatsappUrl } = await res.json();
        expect(code).toMatch(/^EXP-[0-9A-F]{6}$/);
        expect(whatsappUrl).toBe('https://wa.me/50370000000?text=' + encodeURIComponent('Hi BIES! I’d like to start my Explorer interview. My application code is ' + code + '.'));
        // Applying again while the first is open returns the same code, with the new details.
        expect((await (await apply({ name: 'Ana Rivera Paz', email: 'ana@example.test', phone: '+503 7000 1111', eventEmails: true })).json()).code).toBe(code);
        expect(await prisma.explorerApplication.findUnique({ where: { code } })).toMatchObject({ name: 'Ana Rivera Paz', eventEmails: true });
        // Someone with only the email (or only the number) gets an application of their own.
        const other = (await (await apply({ name: 'Someone Else', email: 'ana@example.test', phone: '+503 7999 1111' })).json()).code;
        expect(other).not.toBe(code);
        expect((await (await apply({ name: 'Someone Else', email: 'else@example.test', phone: '+503 7000 1111' })).json()).code).not.toBe(code);
        expect(await prisma.explorerApplication.findUnique({ where: { code } })).toMatchObject({ name: 'Ana Rivera Paz', phone: '+50370001111' });
    });

    it('rejects webhooks that Meta didn’t sign', async () => {
        expect((await whatsapp('hello', '50370001111', 'not-the-secret')).status).toBe(401);
        expect(sent).toEqual([]);
    });

    it('interviews on WhatsApp, schedules a call for a clear application, and approves into the group after the call', async () => {
        await autoApprove(true);
        const { code } = await (await apply({ name: 'Carlos Mena', email: 'carlos@example.test', phone: '+503 7000 2222' })).json();
        await whatsapp('Hi BIES! My application code is ' + code + '.', '50370002222');
        expect(sent[0]).toMatchObject({ to: '50370002222', type: 'text' });
        expect(sent[0]!.body).toMatch(/^Hi Carlos! 👋 I’m Buildy/);
        await whatsapp("I've lived in Suchitoto for 2 years, I run a pottery workshop and teach classes to tourists. I'd love to meet hotel owners who want local crafts", '50370002222');
        expect(sent.map(m => m.body)).toEqual([
            expect.stringMatching(/^Hi Carlos! 👋 I’m Buildy.*book a short call with a member of the BIES core team\./s),
            'A pottery workshop — nice. Thanks, Carlos — that’s everything I need!',
            expect.stringMatching(/^Hi Carlos, Thanks for applying! .*a short call with a member of the Build in El Salvador core team\. Pick a time that works for you\.\nhttps:\/\/calendly\.com\/buildinelsalvador\/bies-membership-interview\?name=Carlos\+Mena&email=carlos%40example\.test&utm_source=buildy&utm_content=EXP-[0-9A-F]{6}\n/s),
        ]);
        expect(sent.map(m => m.body).join(' ')).not.toMatch(/chat\.whatsapp\.com/);
        const row = await prisma.explorerApplication.findUnique({ where: { code } });
        expect(row).toMatchObject({ status: 'scheduled', decidedBy: 'buildy', waId: '50370002222', waUserId: 'SV.50370002222', groupInvitedAt: null });
        expect((await (await admin('?filter=scheduled')).json()).applications.map((a: { code: string }) => a.code)).toContain(code);
        const detail = await (await admin('/' + row!.id)).json();
        // Buildy's score and notes for the call, kept from the end of the interview.
        expect(detail.profile).toMatchObject({ score: 95, fit: 'strong', talkingPoints: expect.arrayContaining([{ key: 'introduce', value: expect.stringMatching(/hotel owners/) }]) });
        expect(detail).not.toHaveProperty('buildyProfile');
        // After the call: approved, with the group invitation, once.
        sent.length = 0;
        const invited = await admin('/' + row!.id + '/invite', { method: 'POST' });
        expect(await invited.json()).toEqual({ delivery: 'sent', error: '' });
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).toMatchObject({ status: 'approved', afterCallById: adminId, afterCallAt: expect.any(Date), invitedQuietly: false });
        expect((await (await admin('/' + row!.id)).json()).afterCallBy).toBeTypeOf('string');
        expect(sent[0]!.body).toMatch(/^Welcome to Explorer, Carlos! .*\nhttps:\/\/chat\.whatsapp\.com\/TestInvite123\n/s);
        expect((await admin('/' + row!.id + '/invite', { method: 'POST' })).status).toBe(409);
        expect(await prisma.auditLog.count({ where: { action: 'EXPLORER_GROUP_INVITE', resource: 'explorer:' + code } })).toBe(1);
        expect((await (await admin('?filter=decided')).json()).applications.find((a: { code: string }) => a.code === code)).toMatchObject({ score: 95, groupInvited: true });
        expect(detail.introduction).toBe('Hey everyone! 👋🇸🇻\n\nMeet @Carlos, our newest Explorer member.\n\nThey’ve lived in Suchitoto for 2 years, they run a pottery workshop and teach classes to tourists.\n\nThey’d love to meet hotel owners who want local crafts.\n\nWelcome to BIES, Carlos! 🤝🇸🇻');
        // A retried webhook (same message id) isn't processed twice.
        expect(await prisma.explorerMessage.count({ where: { applicationId: row!.id, direction: 'in' } })).toBe(2);
    });

    it('hands unclear applications to the team, who decide in the app', async () => {
        const { code } = await (await apply({ name: 'Lena Ortiz', email: 'lena@example.test', phone: '+503 7000 3333' })).json();
        await whatsapp(code, '50370003333');
        await whatsapp("No I'm in Canada", '50370003333');
        await whatsapp('not really, maybe someday', '50370003333');
        const list = await (await admin('?filter=review')).json();
        const item = list.applications.find((a: { code: string }) => a.code === code);
        expect(item).toMatchObject({ name: 'Lena Ortiz', status: 'review', summary: 'Lives abroad' });
        expect(list.counts.review).toBeGreaterThanOrEqual(1);

        // Buildy's reasons, score and call are in front of the team from the start.
        const detail = await (await admin('/' + item.id)).json();
        expect(detail.reviewReason).toMatch(/abroad/);
        expect(detail.buildy).toEqual({ call: 'decline', reason: expect.stringMatching(/abroad/), agreed: null, note: '' });
        expect(detail.profile).toMatchObject({ fit: 'weak', signals: expect.arrayContaining([{ key: 'noPlans', points: -10 }]) });
        expect(item.score).toBe(detail.profile.score);
        const told = await prisma.notification.findFirst({ where: { userId: adminId, title: 'Explorer application to review' }, orderBy: { createdAt: 'desc' } });
        expect(told!.body).toBe('Lena Ortiz finished the WhatsApp interview. Buildy’s compatibility score: ' + detail.profile.score + '/100.');
        expect(detail.messages.map((m: { author: string }) => m.author)).toEqual(['applicant', 'buildy', 'applicant', 'buildy', 'applicant', 'buildy']);
        expect(detail).not.toHaveProperty('interview');

        sent.length = 0;
        expect((await admin('/' + item.id + '/decline', { method: 'POST', body: JSON.stringify({ reason: 'x' }) })).status).toBe(400);
        const res = await admin('/' + item.id + '/decline', { method: 'POST', body: JSON.stringify({ reason: 'Explorer is for people living in or moving to El Salvador.' }) });
        expect(await res.json()).toEqual({ delivery: 'sent', error: '' });
        expect(sent[0]!.body).toMatch(/^Hi Lena, thanks for telling us about yourself\./);
        expect((await admin('/' + item.id + '/decline', { method: 'POST', body: JSON.stringify({ reason: 'again' }) })).status).toBe(409);
        expect(await prisma.auditLog.count({ where: { action: 'EXPLORER_DECLINE', userId: adminId } })).toBe(1);
        const after = await (await admin('/' + item.id)).json();
        expect(after.buildy).toEqual({ call: 'decline', reason: expect.stringMatching(/abroad/), agreed: true, note: '' });
    });

    it('shows Buildy’s reason up front once auto-approval is on', async () => {
        await autoApprove(true);
        const { code } = await (await apply({ name: 'Tom Reyes', email: 'tom@example.test', phone: '+503 7000 7777' })).json();
        await whatsapp(code, '50370007777');
        await whatsapp("No I'm in Canada", '50370007777');
        await whatsapp('not really, maybe someday', '50370007777');
        const row = await prisma.explorerApplication.findUnique({ where: { code } });
        const detail = await (await admin('/' + row!.id)).json();
        expect(detail.reviewReason).toMatch(/abroad/);
        expect(detail.buildy).toMatchObject({ call: 'decline', agreed: null });
    });

    it('holds a late decision for the applicant’s next message and nudges them with the template', async () => {
        const { code } = await (await apply({ name: 'Rosa Paz', email: 'rosa@gmail.com', phone: '+503 7000 4444' })).json();
        await whatsapp(code, '50370004444');
        await whatsapp('idk', '50370004444');
        await whatsapp('stuff', '50370004444');
        const row = await prisma.explorerApplication.findUnique({ where: { code } });
        expect(row!.status).toBe('review');
        await prisma.explorerApplication.update({ where: { code }, data: { lastInboundAt: new Date(Date.now() - 2 * 864e5) } });
        sent.length = 0;
        const res = await admin('/' + row!.id + '/approve', { method: 'POST' });
        expect((await res.json()).delivery).toBe('held');
        expect(sent).toEqual([{ to: '50370004444', type: 'template', template: 'explorer_update', body: undefined }]);
        sent.length = 0;
        await whatsapp('Hi, I got your message', '50370004444');
        expect(sent[0]!.body).toMatch(/^Hi Rosa, Thanks for applying!/);
        expect(await prisma.explorerMessage.count({ where: { applicationId: row!.id, delivery: 'held' } })).toBe(0);
    });

    it('steps back when someone on the team replies from the phone', async () => {
        const { code } = await (await apply({ name: 'Nora Diaz', email: 'nora@example.test', phone: '+503 7000 5555' })).json();
        await whatsapp(code, '50370005555');
        await echo('wamid.echo1', '50370005555', 'Hi Nora, Ana from BIES here!', 60);
        const row = await prisma.explorerApplication.findUnique({ where: { code }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
        expect(row).toMatchObject({ status: 'review', reviewReason: expect.stringMatching(/team member replied/) });
        expect(row!.messages.at(-1)).toMatchObject({ author: 'team', body: 'Hi Nora, Ana from BIES here!' });
        sent.length = 0;
        await whatsapp('Oh hi Ana!', '50370005555');
        expect(sent).toEqual([]);
    });

    it('keeps interviewing through the app’s automatic greeting and its own echoed messages', async () => {
        const greetingText = 'Gracias por comunicarte con BIES. ¿Cómo te podemos ayudar?';
        const { code } = await (await apply({ name: 'Lia Mendez', email: 'lia@example.test', phone: '+503 7000 6666' })).json();
        await whatsapp(code, '50370006666');
        const buildysGreeting = 'wamid.out' + outCount;
        await echo('wamid.auto1', '50370006666', greetingText, 1); // the app's greeting, a second later
        await echo(buildysGreeting, '50370006666', sent.at(-1)!.body!, 90); // Buildy's own message, echoed back
        const row = await prisma.explorerApplication.findUnique({ where: { code }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
        expect(row!.status).toBe('interview');
        expect(row!.messages.filter(m => m.waMessageId === buildysGreeting)).toMatchObject([{ author: 'buildy' }]);
        expect(row!.messages.at(-1)).toMatchObject({ author: 'auto', body: greetingText });
        sent.length = 0;
        await whatsapp('I run a small coffee roastery in Santa Ana', '50370006666');
        expect(sent.length).toBeGreaterThan(0);
        // Once the greeting has answered a second person within seconds, it's
        // known as the app's: even sent much later (the phone was offline).
        await whatsapp('Hola, ¿a qué hora es el próximo evento?', '50379991234');
        await echo('wamid.auto2', '50379991234', greetingText, 1);
        await echo('wamid.auto3', '50370006666', greetingText, 600);
        expect((await prisma.explorerApplication.findUnique({ where: { code } }))!.status).toBe('interview');
    });

    it('never mistakes a quick human reply for the app answering by itself', async () => {
        const { code } = await (await apply({ name: 'Eva Soto', email: 'eva@example.test', phone: '+503 7000 6767' })).json();
        await whatsapp(code, '50370006767');
        // The team answers two general enquiries within seconds, with the same short phrase.
        for (const from of ['50379992001', '50379992002']) {
            await whatsapp('hola?', from);
            await echo('wamid.quick' + from, from, 'Hola! Un momento', 3);
        }
        // Later, the same phrase to the applicant is a person: Buildy steps back.
        await echo('wamid.quick-eva', '50370006767', 'Hola! Un momento', 60);
        expect((await prisma.explorerApplication.findUnique({ where: { code } }))!.status).toBe('review');
    });

    it('answers two quick messages from one applicant in order, keeping both', async () => {
        await autoApprove(true);
        const { code } = await (await apply({ name: 'Iris Cano', email: 'iris@example.test', phone: '+503 7000 8181' })).json();
        await whatsapp(code, '50370008181');
        sent.length = 0;
        await Promise.all([
            whatsapp("I've lived in Suchitoto for 2 years", '50370008181', undefined, 0),
            whatsapp("I run a pottery workshop and teach classes to tourists. I'd love to meet hotel owners who want local crafts", '50370008181', undefined, 0),
        ]);
        await webhooksHandled();
        const row = await prisma.explorerApplication.findUnique({ where: { code } });
        const learned = JSON.stringify((await (await admin('/' + row!.id)).json()).learned);
        expect(learned).toMatch(/Suchitoto/);
        expect(learned).toMatch(/pottery/i);
    });

    it('reads voice notes through Kapso’s transcript', async () => {
        const kapso = { WHATSAPP_PROVIDER: 'kapso', WHATSAPP_WEBHOOK_SECRET: 'kapso-secret', WHATSAPP_TRANSCRIPT_WAITS_MS: '5,5,5' };
        Object.assign(process.env, kapso);
        try {
            await autoApprove(true);
            const { code } = await (await apply({ name: 'Omar Lara', email: 'omar@example.test', phone: '+503 7000 9191' })).json();
            await whatsapp('Hi BIES! My application code is ' + code + '.', '50370009191');
            expect(sent.at(-1)!.body).toMatch(/^Hi Omar! 👋 I’m Buildy/);
            sent.length = 0;
            // Kapso is still transcribing at first, then has it.
            kapsoMessages.set('wamid.voice1', [
                { processing_status: 'pending', content: '[Audio attached] (voice.ogg)' },
                { processing_status: 'completed', content: '[Audio attached] (voice.ogg)', transcript: { text: "I've lived in Suchitoto for 2 years, I run a pottery workshop and teach classes to tourists. I'd love to meet hotel owners who want local crafts" } },
            ]);
            await whatsapp('<voice>', '50370009191', undefined, 300, 'wamid.voice1');
            expect(sent.map(m => m.body)).toEqual([
                'A pottery workshop — nice. Thanks, Omar — that’s everything I need!',
                expect.stringContaining('https://calendly.com/'),
            ]);
            const row = await prisma.explorerApplication.findUnique({ where: { code }, include: { messages: { where: { direction: 'in' }, orderBy: { createdAt: 'asc' } } } });
            expect(row!.status).toBe('scheduled');
            expect(row!.messages.at(-1)!.body).toMatch(/^🎤 I've lived in Suchitoto/);

            // No transcript (Kapso's content line is the fallback reader): Buildy asks them to type.
            const next = await (await apply({ name: 'Pia Rojas', email: 'pia@example.test', phone: '+503 7000 9292' })).json();
            await whatsapp(next.code, '50370009292');
            sent.length = 0;
            kapsoMessages.set('wamid.voice2', [{ processing_status: 'failed', content: '[Audio attached] (voice.ogg)' }]);
            await whatsapp('<voice>', '50370009292', undefined, 200, 'wamid.voice2');
            expect(sent.map(m => m.body)).toEqual(['Sorry, I couldn’t make out that voice note. Could you type your answer, or record it again?']);
            kapsoMessages.set('wamid.voice3', [{ processing_status: 'completed', content: '[Audio attached] (voice.ogg) URL: https://api.kapso.ai/media/x\nTranscript: I live in San Salvador' }]);
            sent.length = 0;
            await whatsapp('<voice>', '50370009292', undefined, 200, 'wamid.voice3');
            expect(sent.length).toBeGreaterThan(0);
            expect(sent.map(m => m.body).join(' ')).not.toMatch(/voice note/);
        } finally {
            for (const key of Object.keys(kapso)) delete process.env[key];
        }
    });

    it('scores Buildy against the team’s decisions and tells admins when it reaches 95%', async () => {
        await prisma.explorerApplication.deleteMany({});
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { scoreReadyAt: null } });
        let n = 0;
        const waiting = (call: string) => prisma.explorerApplication.create({ data: {
            code: 'EXP-SC' + String(++n).padStart(4, '0'), name: 'Applicant ' + n, email: n + '@example.test', phone: '+50370100' + String(n).padStart(3, '0'),
            consentAt: new Date(), status: 'review', buildyCall: call, buildyReason: call === 'approve' ? 'Enough to approve.' : 'Lives abroad.',
        } });
        const ready = () => prisma.notification.count({ where: { userId: adminId, title: 'Buildy is ready to approve on its own' } });

        for (let i = 0; i < 19; i++) await admin('/' + (await waiting('approve')).id + '/approve', { method: 'POST' });
        let score = await (await admin('/score')).json();
        expect(score).toMatchObject({ decisions: 19, agreed: 19, percent: 100, ready: false, minimum: 20, target: 0.95 });

        // The 20th: Buildy would have approved, the team declines. 19 of 20 is 95%.
        const missed = await waiting('approve');
        await admin('/' + missed.id + '/decline', { method: 'POST', body: JSON.stringify({ reason: 'Selling, not building.' }) });
        score = await (await admin('/score')).json();
        expect(score).toMatchObject({ decisions: 20, agreed: 19, percent: 95, ready: true, wouldApprove: 1, wouldDecline: 0 });
        expect(score.differences).toEqual([expect.objectContaining({ id: missed.id, call: 'approve', decision: 'declined', note: '' })]);
        // The score after each decision, oldest first, for the report's chart.
        expect(score.history).toHaveLength(20);
        expect(score.history[0]).toMatchObject({ n: 1, percent: 100, counted: 1, agreed: true });
        expect(score.history.at(-1)).toMatchObject({ n: 20, id: missed.id, percent: 95, counted: 20, agreed: false, call: 'approve', decision: 'declined' });
        expect(await ready()).toBe(1);

        // The team says what Buildy missed; only once decided.
        const undecided = await waiting('decline');
        expect((await admin('/' + undecided.id + '/note', { method: 'PUT', body: JSON.stringify({ note: 'x' }) })).status).toBe(409);
        expect((await admin('/' + missed.id + '/note', { method: 'PUT', body: JSON.stringify({ note: 'They only wanted to sell to members.' }) })).status).toBe(200);
        expect((await (await admin('/' + missed.id)).json()).buildy).toEqual({ call: 'approve', reason: 'Enough to approve.', agreed: false, note: 'They only wanted to sell to members.' });

        // Another miss drops it below 95%; getting back there notifies again.
        await admin('/' + undecided.id + '/approve', { method: 'POST' });
        expect(await (await admin('/score')).json()).toMatchObject({ decisions: 21, agreed: 19, percent: 90, ready: false, wouldDecline: 1 });
        for (let i = 0; i < 20; i++) await admin('/' + (await waiting('approve')).id + '/approve', { method: 'POST' });
        expect(await (await admin('/score')).json()).toMatchObject({ decisions: 41, agreed: 39, ready: true });
        expect(await ready()).toBe(2);
    });

    it('takes a decision out of Buildy’s score, and puts it back', async () => {
        const row = await prisma.explorerApplication.create({ data: {
            code: 'EXP-RM0001', name: 'Test Person', email: 'test-person@example.test', phone: '+50370109999', consentAt: new Date(),
            status: 'scheduled', buildyCall: 'approve', decidedBy: adminId, decidedAt: new Date(),
        } });
        const put = (body: unknown) => admin('/' + row.id + '/score-removed', { method: 'PUT', body: JSON.stringify(body) });
        const inLog = (score: { history: { id: string }[] }) => score.history.some(h => h.id === row.id);
        expect(inLog(await (await admin('/score')).json())).toBe(true);

        expect(await (await put({ removed: true })).json()).toEqual({ removed: true });
        const after = await (await admin('/score')).json();
        expect(inLog(after)).toBe(false);
        expect(after.removed).toEqual([expect.objectContaining({ id: row.id, name: 'Test Person', call: 'approve', decision: 'scheduled', removedAt: expect.any(String) })]);
        // The application itself is as it was.
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'scheduled', buildyCall: 'approve', scoreRemovedById: adminId });
        expect(await prisma.auditLog.count({ where: { action: 'EXPLORER_SCORE_REMOVE', resource: 'explorer:EXP-RM0001' } })).toBe(1);
        // Twice is still once.
        expect((await put({ removed: true })).status).toBe(200);
        expect(await prisma.auditLog.count({ where: { action: 'EXPLORER_SCORE_REMOVE', resource: 'explorer:EXP-RM0001' } })).toBe(1);

        expect((await put({ removed: false })).status).toBe(200);
        const back = await (await admin('/score')).json();
        expect(inLog(back)).toBe(true);
        expect(back.removed).toEqual([]);
        expect((await put({ removed: 'yes' })).status).toBe(400);
        expect((await admin('/nope/score-removed', { method: 'PUT', body: JSON.stringify({ removed: true }) })).status).toBe(404);
    });

    it('keeps general enquiries in the inbox for the team, and leaves them alone while the menu is off', async () => {
        await whatsapp('hello? what time is the next event?', '50379990000');
        expect(sent).toEqual([]);
        await whatsapp('My code is EXP-000000', '50379990000');
        await whatsapp('My code is EXP-000000', '50379990000');
        expect(sent).toHaveLength(1);
        expect(sent[0]!.body).toMatch(/^I couldn’t match that application code/);
        expect(await prisma.explorerApplication.count({ where: { waId: '50379990000' } })).toBe(0);
        // One chat with everything in it, waiting for a reply.
        const inbox = await (await admin('/inbox')).json();
        const row = inbox.chats.find((c: { kind: string; name: string }) => c.kind === 'enquiry' && c.name === 'Applicant');
        expect(row).toMatchObject({ needsReply: true, unread: true, windowOpen: true, withStaff: true });
        const chat = await (await admin('/chats/' + row.id)).json();
        expect(chat.messages.map((m: { author: string; body: string }) => m.author + ': ' + m.body.slice(0, 20))).toEqual([
            'contact: hello? what time is ', 'contact: My code is EXP-00000', 'buildy: I couldn’t match tha', 'contact: My code is EXP-00000',
        ]);
        expect(chat).toMatchObject({ number: '+50379990000', windowOpen: true });
        expect(chat).not.toHaveProperty('waUserId');
        // Admins hear about it once an hour per chat, without the message itself.
        const told = await prisma.notification.findMany({ where: { userId: adminId, title: 'New WhatsApp message', data: { contains: row.id } } });
        expect(told).toHaveLength(1);
        expect(told[0]!.body).toBe('Applicant wrote to the BIES WhatsApp number.');
        // Opening it marks it read.
        expect((await (await admin('/inbox?filter=enquiries')).json()).chats.find((c: { id: string }) => c.id === row.id).unread).toBe(false);
    });

    it('lets staff answer an enquiry from the app within WhatsApp’s 24 hours, and keeps the phone’s replies too', async () => {
        await whatsapp('Do you have office space for rent?', '50379990001');
        const id = (await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379990001' } })).id;
        expect((await (await admin('/inbox')).json()).chats.find((c: { id: string }) => c.id === id)).toMatchObject({ needsReply: true });
        expect((await admin('/chats/' + id + '/reply', { method: 'POST', body: JSON.stringify({ text: '  ' }) })).status).toBe(400);
        sent.length = 0;
        const res = await admin('/chats/' + id + '/reply', { method: 'POST', body: JSON.stringify({ text: 'Hi! Not yet, but we’ll let you know.' }) });
        expect(await res.json()).toEqual({ delivery: 'sent', error: '' });
        expect(sent).toEqual([expect.objectContaining({ to: '50379990001', type: 'text', body: 'Hi! Not yet, but we’ll let you know.' })]);
        expect(await prisma.auditLog.count({ where: { action: 'BUILDY_CHAT_REPLY', resource: 'buildy-chat:' + id } })).toBe(1);
        // Someone on the phone answers too: it joins the same chat.
        await echo('wamid.echo-enq1', '50379990001', 'Michael here, call me tomorrow', 600);
        const chat = await (await admin('/chats/' + id)).json();
        expect(chat.messages.slice(1).map((m: { author: string; sentBy: string }) => m.author)).toEqual(['team', 'team']);
        expect((await (await admin('/inbox?filter=all')).json()).chats.find((c: { id: string }) => c.id === id)).toMatchObject({ needsReply: false });
        // After 24 hours, replies go from the phone.
        await prisma.buildyChat.update({ where: { id }, data: { lastInboundAt: new Date(Date.now() - 2 * 864e5) } });
        sent.length = 0;
        const late = await admin('/chats/' + id + '/reply', { method: 'POST', body: JSON.stringify({ text: 'Following up' }) });
        expect(late.status).toBe(409);
        expect(await late.json()).toEqual({ error: 'window_closed' });
        expect(sent).toEqual([]);
        expect((await admin('/chats/nope')).status).toBe(404);
    });

    it('answers a new enquiry with Buildy’s menu once it’s on, and books sponsors a call with the team', async () => {
        const bad = await admin('/settings', { method: 'PUT', body: JSON.stringify({ partnerCallLink: 'http://calendly.com/x' }) });
        expect(bad.status).toBe(400);
        const saved = await (await admin('/settings', { method: 'PUT', body: JSON.stringify({ enquiryMenu: true, partnerCallLink: 'https://calendly.com/example/partners', partnerCallWith: 'Dana Ortega' }) })).json();
        expect(saved).toMatchObject({ enquiryMenu: true, partnerCallLink: 'https://calendly.com/example/partners', partnerCallWith: 'Dana Ortega' });

        await whatsapp('Hola, buenas tardes', '50379990100');
        expect(sent).toEqual([expect.objectContaining({ to: '50379990100', type: 'interactive', interactive: 'list',
            body: '¡Hola, Applicant! 👋 Soy Buildy, el asistente de IA de BIES. ¿En qué le podemos ayudar? Toque Menú, o escriba su pregunta. También puede enviarme un mensaje de voz.' })]);
        expect(sent[0]!.options).toEqual(['desk.join', 'desk.ask', 'desk.lang']);
        const id = (await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379990100' } })).id;
        expect((await (await admin('/inbox?filter=buildy')).json()).chats.find((c: { id: string }) => c.id === id)).toMatchObject({ withStaff: false, needsReply: false, live: true });

        sent.length = 0;
        // Sponsors aren't in the menu any more, but a tap from an older one still works.
        await tap('desk.sponsor', 'Patrocinar un evento', '50379990100');
        expect(sent.map(s => s.body)).toEqual(['¡Excelente, gracias por pensar en BIES! Dos preguntas rápidas para que el equipo esté listo. ¿Cómo se llama su empresa o marca?']);
        await whatsapp('Cervecería Ejemplo', '50379990100');
        await whatsapp('La noche de networking de enero', '50379990100');
        expect(sent.at(-1)!.body).toBe('¡Gracias, Applicant! El siguiente paso es una llamada corta con Dana Ortega. Elija el horario que le quede mejor:\nhttps://calendly.com/example/partners\n\nSi prefiere seguir por aquí, alguien del equipo le responderá.');

        // The lead is the team's now, with what Buildy found out.
        const chat = await (await admin('/chats/' + id)).json();
        expect(chat).toMatchObject({ withStaff: true, canHandBack: true, topic: 'sponsor',
            lead: { topic: 'sponsor', company: 'Cervecería Ejemplo', idea: 'La noche de networking de enero', linkSent: true } });
        expect(chat).not.toHaveProperty('desk');
        expect(chat.messages.map((m: { author: string }) => m.author)).toEqual(['contact', 'buildy', 'contact', 'buildy', 'contact', 'buildy', 'contact', 'buildy']);
        expect(chat.messages[1].body).toMatch(/\n\n☰ Menú: Unirse a BIES · Hacer una pregunta · English$/);
        expect(chat.messages[2].body).toBe('Patrocinar un evento');
        const told = await prisma.notification.findMany({ where: { userId: adminId, data: { contains: id } } });
        expect(told.map(n => n.title + ': ' + n.body)).toEqual(['Sponsorship enquiry: Applicant (Cervecería Ejemplo) wants to sponsor an event. Buildy sent them the link to book a call.']);

        // Buildy has stepped back: their next message waits for the team.
        sent.length = 0;
        await whatsapp('¿Cuánto cuesta?', '50379990100');
        expect(sent).toEqual([]);
        expect((await (await admin('/inbox')).json()).chats.find((c: { id: string }) => c.id === id)).toMatchObject({ needsReply: true, topic: 'sponsor' });
    });

    it('answers from the menu and passes what it can’t place to the team', async () => {
        await enquiryMenu();
        await whatsapp('When is your next event?', '50379990102');
        // The answer carries the menu itself: one tap opens every topic.
        expect(sent).toEqual([expect.objectContaining({ interactive: 'list', options: ['desk.join', 'desk.ask', 'desk.lang'] })]);
        expect(sent[0]!.body).toMatch(/^Hi Applicant! 👋 I’m Buildy, BIES’s AI assistant\. We host networking nights/);
        sent.length = 0;
        // A Menu button from before this change still brings the menu.
        await tap('desk.menu', 'Menu', '50379990102', 'button_reply');
        expect(sent).toEqual([expect.objectContaining({ interactive: 'list', body: 'What else can I help with? Tap Menu to pick a topic.' })]);
        await whatsapp('Do you know a good accountant?', '50379990102');
        await whatsapp('For my company taxes', '50379990102');
        expect(sent.at(-1)!.body).toBe('Thanks! I’ve passed your message to the team, and someone will reply here soon.');
        const id = (await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379990102' } })).id;
        const told = await prisma.notification.findMany({ where: { userId: adminId, data: { contains: id } } });
        expect(told.map(n => n.title + ': ' + n.body)).toEqual(['WhatsApp enquiry for the team: Applicant asked something Buildy couldn’t answer.']);
    });

    it('asks what it’s about before passing someone to the team, and tells the team at once', async () => {
        await enquiryMenu();
        await whatsapp('Hi', '50379990110');
        sent.length = 0;
        await tap('desk.team', 'Talk to the team', '50379990110');
        expect(sent).toEqual([expect.objectContaining({ interactive: 'list', body: 'Sure! What would you like to talk to the team about? Tap Choose a topic.',
            options: ['desk.team.membership', 'desk.team.events', 'desk.team.sponsor', 'desk.team.media', 'desk.team.other'] })]);
        await tap('desk.team.events', 'Events', '50379990110');
        expect(sent.at(-1)!.body).toBe('Got it. Please write your question, or a few details about what you need, and I’ll pass it to the team.');
        const id = (await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379990110' } })).id;
        expect(await prisma.notification.count({ where: { userId: adminId, title: 'WhatsApp enquiry for the team', data: { contains: id } } })).toBe(0);

        await whatsapp('Can I change the name on my ticket for Friday?', '50379990110');
        expect(sent.at(-1)!.body).toBe('Thanks, Applicant! I’ve passed this to the team, and someone will reply here soon.');
        expect(await (await admin('/chats/' + id)).json()).toMatchObject({ withStaff: true, lead: null,
            request: { topic: 'events', details: 'Can I change the name on my ticket for Friday?' } });
        const told = await prisma.notification.findMany({ where: { userId: adminId, data: { contains: id } } });
        expect(told.map(n => n.title + ': ' + n.body)).toEqual(['WhatsApp enquiry for the team: Applicant wants to talk to the team about events.']);
        // It waits under Needs reply, though Buildy's message is the last one.
        expect((await (await admin('/inbox')).json()).chats.find((c: { id: string }) => c.id === id)).toMatchObject({ needsReply: true, teamTopic: 'events' });
        // Once the team answers, it doesn't.
        await admin('/chats/' + id + '/reply', { method: 'POST', body: JSON.stringify({ text: 'Yes, send us the new name here.' }) });
        expect((await (await admin('/inbox?filter=all')).json()).chats.find((c: { id: string }) => c.id === id)).toMatchObject({ needsReply: false });
    });

    it('signs someone up for Explorer in the chat, and the interview starts there', async () => {
        await enquiryMenu();
        await whatsapp('Hello', '50379990120');
        await tap('desk.join', 'Join BIES', '50379990120');
        expect(sent.at(-1)).toMatchObject({ type: 'text', body: 'Let’s get you signed up! What’s your full name?' });
        await whatsapp('Marta Quintanilla', '50379990120');
        // The email is the last question (the number is the one they write from).
        expect(sent.at(-1)!.body).toBe('Thanks, Marta! And what’s your email address?');
        await whatsapp('Marta@Gmail.com', '50379990120');
        // Then the terms, with I agree and Not now: no application until they agree.
        expect(sent.at(-1)).toMatchObject({ type: 'interactive', interactive: 'button', options: ['desk.agree.yes', 'desk.agree.no'],
            body: expect.stringMatching(/^Last step before I send your application\.\n\nPlease read the BIES Membership Terms:\nhttps:\/\/buildinelsalvador\.com\/membership-terms\n/) });
        expect(await prisma.explorerApplication.count({ where: { email: 'marta@gmail.com' } })).toBe(0);
        sent.length = 0;
        const before = Date.now();
        await tap('desk.agree.yes', 'I agree', '50379990120', 'button_reply');

        const app = await prisma.explorerApplication.findFirstOrThrow({ where: { email: 'marta@gmail.com' } });
        expect(app).toMatchObject({ name: 'Marta Quintanilla', phone: '+50379990120', status: 'interview', waId: '50379990120', waUserId: 'SV.50379990120', publicBio: '', eventEmails: false,
            consentVia: 'whatsapp_button' });
        // Agreeing is when they agreed.
        expect(app.consentAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
        expect(app.code).toMatch(/^EXP-[0-9A-F]{6}$/);
        expect(sent).toEqual([expect.objectContaining({ to: '50379990120', type: 'text' })]);
        expect(sent[0]!.body).toBe('Thanks, Marta! Your application is in. You can type your answers or send me voice messages.\n\nTell me a bit about yourself — are you living in El Salvador, getting ready to move here, or building something here?');
        expect((await prisma.auditLog.findMany({ where: { action: 'EXPLORER_WHATSAPP_SIGNUP', resource: 'explorer:' + app.code } })).map(a => JSON.parse(a.metadata))).toEqual([{ agreed: 'button' }]);
        const chatId = (await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379990120' } })).id;
        expect(await (await admin('/chats/' + chatId)).json()).toMatchObject({ withStaff: false, application: { id: app.id } });
        // Staff see when and how they agreed.
        expect(await (await admin('/' + app.id)).json()).toMatchObject({ consentVia: 'whatsapp_button', consentAt: app.consentAt.toISOString() });


        // From here their messages are the interview's, not the menu's.
        sent.length = 0;
        await whatsapp('I live in San Salvador and run a bakery', '50379990120');
        const transcript = await prisma.explorerMessage.findMany({ where: { applicationId: app.id }, orderBy: { createdAt: 'asc' } });
        expect(transcript.slice(0, 2).map(m => m.author + ': ' + m.body)).toEqual(['buildy: ' + transcript[0]!.body, 'applicant: I live in San Salvador and run a bakery']);
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.every(m => m.type === 'text')).toBe(true);

        // Tapping I agree again isn't an answer to the interview: it's kept, and Buildy says nothing.
        const interview = (await prisma.explorerApplication.findUniqueOrThrow({ where: { id: app.id } })).interview;
        sent.length = 0;
        await tap('desk.agree.yes', 'I agree', '50379990120', 'button_reply');
        expect(sent).toEqual([]);
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: app.id } })).interview).toBe(interview);
        expect(await prisma.explorerMessage.count({ where: { applicationId: app.id, direction: 'in' } })).toBe(2);
    });

    it('uses an application started on the website for the same email and number, keeping what they gave there', async () => {
        await enquiryMenu();
        const { code } = await (await apply({ name: 'Pablo Ayala', email: 'pablo@gmail.com', phone: '+503 7999 0121', publicBio: 'Baker in Santa Tecla', eventEmails: true })).json();
        await whatsapp('Hi', '50379990121');
        await tap('desk.join', 'Join BIES', '50379990121');
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).toMatchObject({ status: 'awaiting', consentVia: 'website' });
        await whatsapp('Pablo Ayala', '50379990121');
        await whatsapp('pablo@gmail.com', '50379990121');
        await whatsapp('I agree', '50379990121');
        expect(await prisma.explorerApplication.count({ where: { email: 'pablo@gmail.com' } })).toBe(1);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).toMatchObject({ status: 'interview', waId: '50379990121', publicBio: 'Baker in Santa Tecla', eventEmails: true,
            consentVia: 'whatsapp_typed' });
    });

    it('lets Claude start the sign-up, and keeps the sign-up answers away from Claude', async () => {
        await enquiryMenu();
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { deskAI: true, interviewAI: true } });
        claude(deskAnswer({ reply: 'Great!', action: 'join', language: 'es' }));
        await whatsapp('Hola, quiero unirme a BIES', '50379990210', undefined, 900);
        expect(sent).toEqual([expect.objectContaining({ type: 'text', body: '¡Hola, Applicant! 👋 Soy Buildy, el asistente de IA de BIES.\n\n¡Vamos a inscribirle! ¿Cuál es su nombre completo?' })]);
        const asked = claudeAsked.length;
        await whatsapp('Rosa Martínez', '50379990210');
        expect(sent.at(-1)!.body).toBe('¡Gracias, Rosa! ¿Y cuál es su correo electrónico?');
        await whatsapp('rosa@gmail.com', '50379990210');
        // Claude runs interviews, so the questions can be in Spanish.
        expect(sent.at(-1)!.body).toContain('Al tocar Acepto, acepta los Términos de Membresía');
        expect(sent.at(-1)!.body).not.toContain('en inglés');
        // A question about the terms gets the buttons again, from the set answers, not Claude.
        await whatsapp('¿Qué dicen los términos?', '50379990210');
        expect(sent.at(-1)).toMatchObject({ options: ['desk.agree.yes', 'desk.agree.no'], body: 'Para enviar su solicitud, toque Acepto. Si prefiere no hacerlo, toque Ahora no.' });
        await tap('desk.agree.yes', 'Acepto', '50379990210', 'button_reply');
        expect(claudeAsked).toHaveLength(asked);
        expect(sent.at(-1)!.body).toMatch(/^¡Gracias, Rosa! Su solicitud quedó registrada\./);
    });

    it('keeps the staff language chosen as a Spanish sign-up completes', async () => {
        await enquiryMenu();
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { deskAI: true, interviewAI: true } });
        claude(deskAnswer({ reply: 'Hola', action: 'join', language: 'es' }));
        const phone = '50379990318';
        await whatsapp('Hola, quiero unirme a BIES', phone, undefined, 900);
        await whatsapp('Rosa Martínez', phone);
        await whatsapp('rosa318@gmail.com', phone);
        let interleave = true;
        prisma.$use(async (params, next) => {
            const row = await next(params);
            if (interleave && params.model === 'ExplorerApplication' && params.action === 'create' && row.email === 'rosa318@gmail.com') {
                interleave = false;
                await prisma.explorerApplication.update({ where: { id: row.id }, data: { language: 'en' } });
            }
            return row;
        });
        try {
            await tap('desk.agree.yes', 'Acepto', phone, 'button_reply');
            expect(interleave).toBe(false);
            expect(await prisma.explorerApplication.findFirstOrThrow({ where: { email: 'rosa318@gmail.com' } })).toMatchObject({ status: 'interview', language: 'en' });
        } finally {
            interleave = false;
        }
    });

    it('shows “typing…” while Buildy works on an answer, and never when the team has the chat', async () => {
        // The menu off: Buildy doesn't answer, so no "typing…" and no read receipt.
        await whatsapp('Hello', '50379990130', undefined, 300, 'wamid.typing0');
        expect(typingShown).toEqual([]);
        await prisma.buildyChat.deleteMany({ where: { waId: '50379990130' } });
        // The menu on: their message is read and Buildy is typing, before the menu goes out.
        await enquiryMenu();
        await whatsapp('Hello', '50379990130', undefined, 300, 'wamid.typing1');
        expect(typingShown).toEqual([{ id: 'wamid.typing1', after: 0 }]);
        expect(sent).toHaveLength(1);
        // The team has the chat: nothing.
        await prisma.buildyChat.updateMany({ where: { waId: '50379990130' }, data: { withStaff: true } });
        await whatsapp('Are you there?', '50379990130', undefined, 300, 'wamid.typing2');
        expect(typingShown.map(t => t.id)).toEqual(['wamid.typing1']);
        // An applicant sending their code: typing, then Buildy's first question.
        const { code } = await (await apply({ name: 'Tomás Reyes', email: 'tomas@example.test', phone: '+503 7999 0131' })).json();
        const before = sent.length;
        await whatsapp('My code is ' + code, '50379990131', undefined, 300, 'wamid.typing3');
        expect(typingShown.at(-1)).toEqual({ id: 'wamid.typing3', after: before });
        expect(sent.length).toBe(before + 1);
    });

    it('leaves a conversation the team is already having to the team, and steps back when the phone replies', async () => {
        await enquiryMenu();
        // Someone the team wrote to two days ago: not a new conversation.
        const recent = await prisma.buildyChat.create({ data: { waId: '50379990103', name: 'Venue', lastMessageAt: new Date(Date.now() - 2 * 864e5),
            messages: { create: { direction: 'out', author: 'team', body: 'See you Friday!' } } } });
        await whatsapp('Confirmed, thanks', '50379990103');
        expect(sent).toEqual([]);
        // Quiet for 15 days: a new conversation, so Buildy greets them.
        await prisma.buildyChat.update({ where: { id: recent.id }, data: { lastMessageAt: new Date(Date.now() - 15 * 864e5) } });
        await whatsapp('Hello again', '50379990103');
        expect(sent).toEqual([expect.objectContaining({ interactive: 'list' })]);
        expect((await prisma.buildyChat.findUniqueOrThrow({ where: { id: recent.id } })).withStaff).toBe(false);
        // Someone answers from the phone: the chat is the team's.
        await echo('wamid.echo-desk1', '50379990103', 'Hi! Emilio here, what do you need?', 600);
        expect((await prisma.buildyChat.findUniqueOrThrow({ where: { id: recent.id } })).withStaff).toBe(true);
        sent.length = 0;
        await whatsapp('Can we move to Saturday?', '50379990103');
        expect(sent).toEqual([]);
    });

    it('alerts admins who want it when someone starts chatting, and lets staff take an enquiry over and hand it back', async () => {
        expect((await admin('/live-alerts', { method: 'PUT', body: JSON.stringify({ on: 'yes' }) })).status).toBe(400);
        expect(await (await admin('/live-alerts', { method: 'PUT', body: JSON.stringify({ on: true }) })).json()).toEqual({ liveAlerts: true });
        expect((await (await admin('/inbox')).json()).liveAlerts).toBe(true);
        await enquiryMenu();
        await whatsapp('Hi', '50379990104');
        await tap('desk.about', 'What is BIES?', '50379990104');
        const id = (await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379990104' } })).id;
        const live = await prisma.notification.findMany({ where: { userId: adminId, title: 'Live on WhatsApp', data: { contains: id } } });
        expect(live.map(n => n.body)).toEqual(['Applicant started chatting with Buildy. Tap to watch.']);
        const inbox = await (await admin('/inbox?filter=buildy')).json();
        expect(inbox.counts.buildy).toBeGreaterThanOrEqual(1);
        expect(inbox.chats.find((c: { id: string }) => c.id === id)).toMatchObject({ live: true, withStaff: false });

        // Hand off to staff: Buildy goes quiet.
        expect((await admin('/chats/' + id + '/take-over', { method: 'POST' })).status).toBe(200);
        expect((await admin('/chats/' + id + '/take-over', { method: 'POST' })).status).toBe(409);
        sent.length = 0;
        await whatsapp('Thanks, can someone call me?', '50379990104');
        expect(sent).toEqual([]);
        // Hand back with Claude off: Buildy can't read the chat, so it waits for them, and says it's back once.
        const back = await admin('/chats/' + id + '/hand-back', { method: 'POST' });
        expect(await back.json()).toEqual({ withStaff: false, outcome: 'waits', delivery: '', about: '', question: '' });
        expect(sent).toEqual([]);
        await whatsapp('menu', '50379990104');
        expect(sent).toEqual([expect.objectContaining({ interactive: 'list', body: expect.stringMatching(/^Hi Applicant, it’s Buildy again! What else can I help with\?/) })]);
        sent.length = 0;
        await whatsapp('menu', '50379990104');
        expect(sent[0]!.body).toMatch(/^What else can I help with\?/);
        await admin('/chats/' + id + '/take-over', { method: 'POST' });
        expect((await admin('/chats/' + id + '/hand-back', { method: 'POST' })).status).toBe(200);
        expect((await admin('/chats/' + id + '/hand-back', { method: 'POST' })).status).toBe(409);
        // Writing from the app takes it over again.
        await admin('/chats/' + id + '/reply', { method: 'POST', body: JSON.stringify({ text: 'I’ll call you at 3.' }) });
        expect(await (await admin('/chats/' + id)).json()).toMatchObject({ withStaff: true, canHandBack: true, live: false });
        expect(await prisma.auditLog.count({ where: { resource: 'buildy-chat:' + id, action: { in: ['BUILDY_CHAT_TAKE_OVER', 'BUILDY_CHAT_HAND_BACK'] } } })).toBe(4);

        // An Explorer interview starting is live too.
        const { code } = await (await apply({ name: 'Lia Campos', email: 'lia@example.test', phone: '+503 7000 7171' })).json();
        await whatsapp(code, '50370007171');
        const app = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        expect(await prisma.notification.count({ where: { userId: adminId, title: 'Live on WhatsApp', body: 'Lia Campos started the Explorer interview with Buildy. Tap to watch.', data: { contains: app.id } } })).toBe(1);

        // With the menu off, there's nothing to hand back to.
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { enquiryMenu: false } });
        const off = await admin('/chats/' + id + '/hand-back', { method: 'POST' });
        expect(off.status).toBe(409);
        expect(await off.json()).toEqual({ error: 'menu_off' });
        expect((await (await admin('/chats/' + id)).json()).canHandBack).toBe(false);
        await admin('/live-alerts', { method: 'PUT', body: JSON.stringify({ on: false }) });
    });

    it('answers typed enquiries with Claude, keeps the set answers for taps, and keeps only BIES links', async () => {
        await enquiryMenu();
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { deskAI: true, buildyNotes: 'Office space: BIES does not rent desks yet.' } });
        claude(deskAnswer({ reply: 'BIES doesn’t rent desks yet, but members often share leads. See https://evil.example/x or https://buildinelsalvador.com/events.' }));
        await whatsapp('Do you rent office space?', '50379990200', undefined, 900);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ interactive: 'list' });
        expect(sent[0]!.body).toBe('Hi Applicant! 👋 I’m Buildy, BIES’s AI assistant. BIES doesn’t rent desks yet, but members often share leads. See or https://buildinelsalvador.com/events.');
        // What Claude was given: the rules, the website and events, the team's notes, and the chat.
        const asked = claudeAsked[0]!;
        expect(asked.body).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default', output_config: { effort: 'low', format: { type: 'json_schema' } } });
        expect(asked.beta).toContain('server-side-fallback-2026-07-01');
        const system = asked.body.system.map((b: { text: string }) => b.text).join('\n');
        expect(system).toContain('test profile');
        expect(system).toContain('Test Mixer: Wednesday, December 16');
        expect(system).toContain('BIES does not rent desks yet');
        expect(asked.body.system[1].cache_control).toEqual({ type: 'ephemeral' });
        expect(asked.body.messages).toEqual([{ role: 'user', content: 'Do you rent office space?' }]);

        // A tap keeps its set answer: no call to Claude.
        sent.length = 0;
        await tap('desk.events', 'Events', '50379990200');
        expect(claudeAsked).toHaveLength(1);
        expect(sent[0]!.body).toMatch(/^We host networking nights/);

        // A sponsor, in Claude's own words, then the booking link.
        sent.length = 0;
        claude(
            deskAnswer({ reply: 'Wonderful! Which company or brand is this for?', topic: 'sponsor', idea: 'Sponsor the Test Mixer' }),
            deskAnswer({ reply: 'Thanks! The next step is a short call with the team.', action: 'book_call', topic: 'sponsor', company: 'Acme Coffee', idea: 'Sponsor the Test Mixer' }),
        );
        await whatsapp('We’d love to sponsor the mixer', '50379990200', undefined, 900);
        await whatsapp('Acme Coffee', '50379990200', undefined, 900);
        expect(sent.map(s => s.body)).toEqual(['Wonderful! Which company or brand is this for?', 'Thanks! The next step is a short call with the team.\nhttps://calendly.com/example/partners']);
        expect(sent[0]).toMatchObject({ interactive: 'list' });
        expect(claudeAsked[2]!.body.messages.at(-1)).toEqual({ role: 'user', content: 'Acme Coffee' });
        const id = (await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379990200' } })).id;
        expect(await (await admin('/chats/' + id)).json()).toMatchObject({ withStaff: true, lead: { topic: 'sponsor', company: 'Acme Coffee', idea: 'Sponsor the Test Mixer', linkSent: true } });
    });

    it('passes enquiries to the team when Claude says so, and uses the menu when Claude can’t answer', async () => {
        await enquiryMenu();
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { deskAI: true } });
        claude(deskAnswer({ reply: 'I’m sorry to hear that. I’ve passed this to the team; someone will reply here.', action: 'hand_to_team', team_reason: 'Wants a refund for a ticket.' }));
        await whatsapp('I need a refund for my ticket', '50379990201', undefined, 900);
        const id = (await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379990201' } })).id;
        expect(await (await admin('/chats/' + id)).json()).toMatchObject({ withStaff: true, teamReason: 'Wants a refund for a ticket.' });
        const told = await prisma.notification.findMany({ where: { userId: adminId, data: { contains: id }, title: 'WhatsApp enquiry for the team' } });
        expect(told.map(n => n.body)).toEqual(['Applicant needs the team. Buildy passed the chat on.']);

        // No answer from Claude: the menu answers instead.
        sent.length = 0;
        await whatsapp('Do you know a good accountant?', '50379990202', undefined, 900);
        expect(sent).toEqual([expect.objectContaining({ interactive: 'list' })]);
        expect(sent[0]!.body).toMatch(/^Hi Applicant! 👋 I’m Buildy, BIES’s AI assistant\. How can we help\?/);
        // Over the daily limit, Claude isn't asked at all.
        process.env.BUILDY_AI_DAILY_LIMIT = '0';
        const before = claudeAsked.length;
        await whatsapp('Is there parking at the venue?', '50379990202', undefined, 900);
        expect(claudeAsked).toHaveLength(before);
        delete process.env.BUILDY_AI_DAILY_LIMIT;
    });

    it('lets Claude run the interview and write the profile for the call', async () => {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { interviewAI: true } });
        claude(
            interviewAnswer({ reply: 'A coffee roastery in San Salvador, love it! What could you offer other members?', facts: { ...noFacts, location: 'lives_here', place: 'San Salvador', work: 'runs a coffee roastery' } }),
            interviewAnswer({ reply: 'Thanks, Nadia! The BIES team will look at your answers, and if Explorer is a fit you’ll get a link right here to book a short call with a member of the BIES core team.', status: 'done',
                facts: { ...noFacts, location: 'lives_here', place: 'San Salvador', work: 'runs a coffee roastery', offer: 'roasting workshops', goal: 'meet other founders' } }),
            { score: 86, recommendation: 'approve', reason: 'Lives here, runs a business and offers workshops.', signals: [{ text: 'Lives in San Salvador', points: 35 }, { text: 'Runs a coffee roastery', points: 25 }],
                talking_points: ['Ask how the roastery is going'], upsell: ['Could sponsor a coffee break'], their_questions: [], introduction: 'Nadia runs a coffee roastery in San Salvador and offers roasting workshops.' },
        );
        const { code } = await (await apply({ name: 'Nadia Flores', email: 'nadia@example.test', phone: '+503 7000 8282' })).json();
        await whatsapp(code, '50370008282', undefined, 900);
        expect(sent[0]!.body).toMatch(/^Hi Nadia! 👋 I’m Buildy/); // the greeting stays the same
        expect(claudeAsked).toHaveLength(0);
        await whatsapp('I live in San Salvador and run a coffee roastery', '50370008282', undefined, 900);
        expect(sent.at(-1)!.body).toBe('A coffee roastery in San Salvador, love it! What could you offer other members?');
        expect(claudeAsked[0]!.body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user']);
        await whatsapp('I can teach roasting, and I want to meet other founders', '50370008282', undefined, 900);
        expect(sent.at(-1)!.body).toMatch(/^Thanks, Nadia! The BIES team will look at your answers/);
        // The profile is a second, more careful call over the whole interview.
        expect(claudeAsked[2]!.body.output_config.effort).toBe('medium');
        expect(claudeAsked[2]!.body.messages[0].content).toContain('Applicant: I can teach roasting');

        const app = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        expect(app).toMatchObject({ status: 'review', buildyCall: 'approve', buildyVersion: 'claude:claude-opus-5-5' });
        expect(app.reviewReason).toBe('Buildy recommends approving; auto-approval is off, so the team decides. Lives here, runs a business and offers workshops.');
        const page = await (await admin('/' + app.id)).json();
        expect(page.profile).toMatchObject({ score: 86, fit: 'strong', signals: [{ key: 'claude', points: 35, value: 'Lives in San Salvador' }, { key: 'claude', points: 25 }],
            talkingPoints: [{ key: 'claude', value: 'Ask how the roastery is going' }], upsell: [{ key: 'claude', value: 'Could sponsor a coffee break' }] });
        // Claude's words, welcomed the way Buildy's drafts are: @Nadia becomes a mention when the bot posts it.
        expect(page.introduction).toBe('Hey everyone! 👋🇸🇻\n\nI’d like to introduce @Nadia to the BIES community!\n\nNadia runs a coffee roastery in San Salvador and offers roasting workshops.\n\nWelcome to BIES, Nadia! 🤝🇸🇻');
        expect(page.learned).toMatchObject({ where: 'San Salvador', work: 'runs a coffee roastery', contribution: 'roasting workshops', goal: 'meet other founders' });
    });

    it('tags an applicant who answers Claude in Spanish, and the team can set the language back', async () => {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { interviewAI: true } });
        claude(interviewAnswer({ reply: '¡Qué bien! ¿Qué podría ofrecer a otros miembros?', language: 'es' }));
        const { code } = await (await apply({ name: 'Lucía Ramos', email: 'lucia@example.test', phone: '+503 7000 8383' })).json();
        await whatsapp(code, '50370008383', undefined, 900);
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        expect(row.language).toBe('');
        await whatsapp('Vivo en San Salvador y tengo una cafetería', '50370008383', undefined, 900);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).toMatchObject({ language: 'es', status: 'interview' });
        const listed = ((await (await admin('/?filter=all')).json()).applications as { id: string; language: string }[]).find(a => a.id === row.id);
        expect(listed?.language).toBe('es');
        // The team says English: Buildy no longer changes it.
        expect((await admin('/' + row.id + '/details', { method: 'PUT', body: JSON.stringify({ language: 'fr' }) })).status).toBe(400);
        expect((await admin('/' + row.id + '/details', { method: 'PUT', body: JSON.stringify({ language: 'en' }) })).status).toBe(200);
        claude(interviewAnswer({ reply: '¿Y qué busca en BIES?', language: 'es' }));
        await whatsapp('Puedo dar talleres de café', '50370008383', undefined, 900);
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).language).toBe('en');
        const log = await prisma.auditLog.findFirstOrThrow({ where: { resource: 'explorer:' + code, action: 'EXPLORER_EDIT' } });
        expect(JSON.parse(log.metadata!)).toEqual({ fields: ['language'] });
        // English chosen before Buildy heard any Spanish sticks too; a name fixed on its own leaves the language be.
        const someone = (k: number) => prisma.explorerApplication.create({ data: { code: 'EXP-L0000' + k, name: 'Lee Tester' + k, email: 'lee' + k + '@example.test',
            phone: '+5037100990' + k, consentAt: new Date(), status: 'review' } });
        const fresh = await someone(1);
        expect((await admin('/' + fresh.id + '/details', { method: 'PUT', body: JSON.stringify({ language: 'en' }) })).status).toBe(200);
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: fresh.id } })).language).toBe('en');
        const other = await someone(2);
        expect((await admin('/' + other.id + '/details', { method: 'PUT', body: JSON.stringify({ name: 'Renamed Person' }) })).status).toBe(200);
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: other.id } })).language).toBe('');
    });

    it('hands an interview Claude started to the team when Claude stops answering', async () => {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { interviewAI: true } });
        claude(interviewAnswer({ reply: 'Great! What are you building?', facts: { ...noFacts, location: 'moving_here', when: 'March' } }));
        const { code } = await (await apply({ name: 'Omar Vega', email: 'omar@example.test', phone: '+503 7000 8383' })).json();
        await whatsapp(code, '50370008383', undefined, 900);
        await whatsapp('I’m moving there in March', '50370008383', undefined, 900);
        await whatsapp('A surf school', '50370008383', undefined, 900);
        const app = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        expect(app).toMatchObject({ status: 'review', reviewReason: 'Claude couldn’t carry on with the interview, so Buildy passed it to the team.', buildyProfile: '' });
        expect(sent.at(-1)!.body).toBe('Thanks, Omar — I’ve passed our chat to the BIES team so a person can take a look. You’ll hear back from them right here.');
        // Not the rules' score: they can't read an interview Claude ran. Score again asks Claude.
        let page = await (await admin('/' + app.id)).json();
        expect(page).toMatchObject({ profile: null, canScore: true });
        expect((await admin('/' + app.id + '/score', { method: 'POST' })).status).toBe(503);
        claude({ score: 64, recommendation: 'approve', reason: 'Moving in March to start a surf school.', signals: [{ text: 'Moving in March', points: 25 }],
            talking_points: ['Ask about the surf school'], upsell: [], their_questions: [], introduction: 'Omar is moving to El Salvador in March to start a surf school.' });
        expect((await admin('/' + app.id + '/score', { method: 'POST' })).status).toBe(200);
        page = await (await admin('/' + app.id)).json();
        expect(page).toMatchObject({ profile: { score: 64, fit: 'good' }, canScore: false });
        expect(page.introduction).toContain('@Omar to the BIES community!\n\nOmar is moving to El Salvador in March to start a surf school.');
        // Buildy's call stays empty, so its agreement score isn't skewed by hindsight.
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).buildyCall).toBe('');
    });

    it('cuts a fact Claude wrote too long instead of dropping the whole turn', async () => {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { interviewAI: true } });
        const long = 'Twelve years building payment systems, '.repeat(9);
        claude(interviewAnswer({ reply: 'Impressive! What could you offer other members?', facts: { ...noFacts, location: 'lives_here', experience: long } }));
        const { code } = await (await apply({ name: 'Pat Long', email: 'pat@example.test', phone: '+503 7000 8484' })).json();
        await whatsapp(code, '50370008484', undefined, 900);
        await whatsapp('I live here and I have built payment systems for twelve years', '50370008484', undefined, 900);
        expect(sent.at(-1)!.body).toBe('Impressive! What could you offer other members?');
        const app = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        expect(app.status).toBe('interview');
        expect(JSON.parse(app.interview).profile.experience).toHaveLength(300);
    });

    it('saves the Claude settings and says whether the key is set', async () => {
        const off = await (await admin('/settings')).json();
        expect(off.claude).toEqual({ configured: false, model: 'claude-opus-5-5' });
        const saved = await (await admin('/settings', { method: 'PUT', body: JSON.stringify({ deskAI: true, interviewAI: true, buildyNotes: '  Next mixer: December 16.  ' }) })).json();
        expect(saved).toMatchObject({ deskAI: true, interviewAI: true, buildyNotes: 'Next mixer: December 16.' });
        expect((await admin('/settings', { method: 'PUT', body: JSON.stringify({ buildyNotes: 'x'.repeat(4001) }) })).status).toBe(400);
    });

    it('lets staff take an interview over from Buildy and hand it back', async () => {
        const { code } = await (await apply({ name: 'Hugo Prado', email: 'hugo@example.test', phone: '+503 7000 6161' })).json();
        await whatsapp(code, '50370006161');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        expect((await admin('/' + row.id + '/hand-back', { method: 'POST' })).status).toBe(409);
        expect(await (await admin('/' + row.id + '/take-over', { method: 'POST' })).json()).toEqual({ withStaff: true });
        expect((await admin('/' + row.id + '/take-over', { method: 'POST' })).status).toBe(409);
        // Buildy stays quiet; the message waits in the inbox, and admins hear about it.
        sent.length = 0;
        await whatsapp('Is this a real person?', '50370006161');
        expect(sent).toEqual([]);
        expect((await (await admin('/inbox')).json()).chats.find((c: { id: string }) => c.id === row.id)).toMatchObject({ kind: 'application', needsReply: true, withStaff: true });
        expect(await prisma.notification.count({ where: { userId: adminId, title: 'New WhatsApp message', body: 'Hugo Prado wrote to the BIES WhatsApp number.' } })).toBe(1);
        const reply = await admin('/' + row.id + '/reply', { method: 'POST', body: JSON.stringify({ text: 'Yes! Ana from BIES here.' }) });
        expect(await reply.json()).toEqual({ delivery: 'sent', error: '' });
        const detail = await (await admin('/' + row.id)).json();
        expect(detail).toMatchObject({ status: 'interview', withStaff: true, canHandBack: true });
        expect(detail.messages.at(-1)).toMatchObject({ author: 'team', body: 'Yes! Ana from BIES here.', sentBy: '' });
        // A staff-held interview can be decided straight away, with Buildy's profile so far.
        expect(detail.profile).toMatchObject({ fit: expect.any(String) });
        // Handing back: nothing goes out. Buildy says it's back when they next write, and carries on.
        sent.length = 0;
        expect(await (await admin('/' + row.id + '/hand-back', { method: 'POST' })).json()).toMatchObject({ withStaff: false, outcome: 'waits' });
        expect(sent).toEqual([]);
        await whatsapp('I live in Santa Ana and run a bakery', '50370006161');
        expect(sent[0]!.body).toBe('Hi Hugo, it’s Buildy again! A bakery — nice. How long has your bakery been running?');
        sent.length = 0;
        await whatsapp('Three years', '50370006161');
        expect(sent[0]!.body).not.toMatch(/Buildy again/);
    });

    it('takes the interview over when staff write to someone Buildy is interviewing', async () => {
        const { code } = await (await apply({ name: 'Rita Solis', email: 'rita@example.test', phone: '+503 7000 6262' })).json();
        await whatsapp(code, '50370006262');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        await admin('/' + row.id + '/reply', { method: 'POST', body: JSON.stringify({ text: 'Hi Rita, quick question from the team.' }) });
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).toMatchObject({ status: 'interview', withStaff: true, withStaffById: adminId });
        sent.length = 0;
        await whatsapp('Sure, go ahead', '50370006262');
        expect(sent).toEqual([]);
        // Scheduling the call from here sends the call link like any other.
        const ok = await admin('/' + row.id + '/approve', { method: 'POST' });
        expect(ok.status).toBe(200);
        expect(sent[0]!.body).toMatch(/book a short call/);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).toMatchObject({ status: 'scheduled', withStaff: false });
    });

    it('hands back to Buildy after a team reply from the phone, if the interview wasn’t finished', async () => {
        const { code } = await (await apply({ name: 'Nico Vela', email: 'nico@example.test', phone: '+503 7000 6363' })).json();
        await whatsapp(code, '50370006363');
        await echo('wamid.echo-nico', '50370006363', 'Hi Nico, team here!', 60);
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        expect(row.status).toBe('review');
        expect((await (await admin('/' + row.id)).json()).canHandBack).toBe(true);
        expect((await admin('/' + row.id + '/hand-back', { method: 'POST' })).status).toBe(200);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).toMatchObject({ status: 'interview', withStaff: false, reviewReason: '' });
    });

    it('saves settings and only accepts WhatsApp invite links and https booking links', async () => {
        expect((await (await admin('/settings')).json())).toMatchObject({ callLink: 'https://calendly.com/buildinelsalvador/bies-membership-interview', callWith: 'a member of the BIES core team' });
        expect((await admin('/settings', { method: 'PUT', body: JSON.stringify({ callLink: 'http://calendly.com/x' }) })).status).toBe(400);
        expect((await admin('/settings', { method: 'PUT', body: JSON.stringify({ callWith: '<b>x</b>' }) })).status).toBe(400);
        const call = await admin('/settings', { method: 'PUT', body: JSON.stringify({ callLink: 'https://calendly.com/bies/other', callWith: 'Luis' }) });
        expect(await call.json()).toMatchObject({ callLink: 'https://calendly.com/bies/other', callWith: 'Luis' });
        // Empty goes back to the defaults.
        expect(await (await admin('/settings', { method: 'PUT', body: JSON.stringify({ callLink: '', callWith: '' }) })).json())
            .toMatchObject({ callLink: 'https://calendly.com/buildinelsalvador/bies-membership-interview', callWith: 'a member of the BIES core team' });
        expect((await admin('/settings', { method: 'PUT', body: JSON.stringify({ inviteLink: 'https://evil.example/x' }) })).status).toBe(400);
        const res = await admin('/settings', { method: 'PUT', body: JSON.stringify({ autoApprove: false, inviteLink: 'https://chat.whatsapp.com/NewLink9' }) });
        expect(await res.json()).toMatchObject({ autoApprove: false, inviteLink: 'https://chat.whatsapp.com/NewLink9', whatsapp: { sending: true, webhook: true, number: '50370000000' } });
        // WhatsApp's Copy link adds a query string; only the link is kept.
        const copied = await admin('/settings', { method: 'PUT', body: JSON.stringify({ inviteLink: 'https://chat.whatsapp.com/NewLink9?mode=ems_copy_t' }) });
        expect((await copied.json()).inviteLink).toBe('https://chat.whatsapp.com/NewLink9');
    });

    it('approves without the group link, and sends the group invite only once approved and with the link', async () => {
        const link = process.env.EXPLORER_INVITE_LINK;
        delete process.env.EXPLORER_INVITE_LINK;
        try {
            await admin('/settings', { method: 'PUT', body: JSON.stringify({ inviteLink: '' }) });
            const row = await prisma.explorerApplication.create({ data: { code: 'EXP-NOLINK', name: 'No Link', email: 'nolink@example.test', phone: '+50370123456', consentAt: new Date(), status: 'review', waId: '50370123456', lastInboundAt: new Date() } });
            // Not approved yet: no group invite.
            expect((await admin('/' + row.id + '/invite', { method: 'POST' })).status).toBe(409);
            sent.length = 0;
            expect((await admin('/' + row.id + '/approve', { method: 'POST' })).status).toBe(200);
            expect(sent[0]!.body).toMatch(/calendly\.com/);
            sent.length = 0;
            const res = await admin('/' + row.id + '/invite', { method: 'POST' });
            expect(res.status).toBe(422);
            expect(await res.json()).toEqual({ error: 'no_invite' });
            expect(sent).toEqual([]);
            expect((await prisma.explorerApplication.findUnique({ where: { id: row.id } }))!.groupInvitedAt).toBeNull();
        } finally {
            process.env.EXPLORER_INVITE_LINK = link;
        }
    });

    it('lets only one of two decisions made at once through', async () => {
        const row = await prisma.explorerApplication.create({ data: {
            code: 'EXP-TWICE1', name: 'Two Admins', email: 'twice@example.test', phone: '+50370123457', consentAt: new Date(), status: 'review',
            waId: '50370123457', lastInboundAt: new Date(),
        } });
        sent.length = 0;
        const [a, b] = await Promise.all([
            admin('/' + row.id + '/approve', { method: 'POST' }),
            admin('/' + row.id + '/decline', { method: 'POST', body: JSON.stringify({ reason: 'Not a fit for Explorer right now.' }) }),
        ]);
        expect([a.status, b.status].sort()).toEqual([200, 409]);
        expect(sent).toHaveLength(1);
        expect(await prisma.auditLog.count({ where: { resource: 'explorer:EXP-TWICE1' } })).toBe(1);
    });

    it('delivers a held decision even when its echo was recorded first, and never moves a status back', async () => {
        const row = await prisma.explorerApplication.create({ data: {
            code: 'EXP-HELD01', name: 'Held Echo', email: 'held@example.test', phone: '+50370123458', consentAt: new Date(), status: 'declined',
            waId: '50370123458', decidedBy: adminId, decidedAt: new Date(),
        } });
        await prisma.explorerMessage.create({ data: { applicationId: row.id, direction: 'out', author: 'team', body: 'Hi Held, thanks for telling us about yourself.', delivery: 'held' } });
        // The send's echo, recorded before Buildy stored the send's id.
        const nextId = 'wamid.out' + (outCount + 1);
        await prisma.explorerMessage.create({ data: { applicationId: row.id, direction: 'out', author: 'team', body: 'Hi Held, thanks for telling us about yourself.', waMessageId: nextId, delivery: 'sent' } });
        await whatsapp('hello?', '50370123458');
        const messages = await prisma.explorerMessage.findMany({ where: { applicationId: row.id, direction: 'out' } });
        expect(messages).toEqual([expect.objectContaining({ delivery: 'sent', waMessageId: nextId })]);
        await statuses([nextId, 'delivered'], [nextId, 'sent']);
        expect((await prisma.explorerMessage.findUnique({ where: { waMessageId: nextId } }))!.delivery).toBe('delivered');
        await statuses([nextId, 'read']);
        expect((await prisma.explorerMessage.findUnique({ where: { waMessageId: nextId } }))!.delivery).toBe('read');
    });

    it('deletes other WhatsApp chats 12 months after their last message', async () => {
        const chat = await prisma.buildyChat.create({ data: { waId: '50379998888', lastMessageAt: new Date(Date.now() - 366 * 864e5), messages: { create: { direction: 'in', author: 'contact', body: 'old' } } } });
        expect(await deleteOldBuildyChats()).toBe(1);
        expect(await prisma.buildyChatMessage.count({ where: { chatId: chat.id } })).toBe(0);
    });

    it('deletes applications 12 months after their last activity', async () => {
        const { code } = await (await apply({ name: 'Old Applicant', email: 'old@example.test', phone: '+503 7000 9999' })).json();
        await prisma.$executeRawUnsafe('UPDATE explorer_applications SET updated_at = ? WHERE code = ?', new Date(Date.now() - 366 * 864e5).getTime(), code);
        expect(await deleteOldExplorerApplications()).toBe(1);
        expect(await prisma.explorerApplication.count({ where: { code } })).toBe(0);
    });
});

describe('Staff → Buildy: the team’s tools', () => {
    const bot = (route: string, init?: RequestInit, key = process.env.BUILDY_BOT_KEY) =>
        realFetch(base + '/api/buildy-bot' + route, { ...init, headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Buildy-Key': key } : {}) } });
    const json = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });
    let n = 0;
    /** An application waiting for the team, who last wrote `hoursAgo` hours ago. */
    async function waiting(status = 'review', hoursAgo = 1, fields: Record<string, unknown> = {}) {
        const number = '5037100' + String(++n).padStart(4, '0');
        return prisma.explorerApplication.create({ data: {
            code: 'EXP-T' + String(n).padStart(5, '0'), name: 'Tess Tool' + n, email: 'tess' + n + '@example.test', phone: '+' + number, consentAt: new Date(),
            status, waId: number, lastInboundAt: new Date(Date.now() - hoursAgo * 3600e3), ...fields,
        } });
    }

    beforeAll(() => { process.env.BUILDY_BOT_KEY = 'b'.repeat(48); process.env.WHATSAPP_TEMPLATE_REMINDER = 'explorer_reminder'; });
    afterAll(() => { delete process.env.BUILDY_BOT_KEY; delete process.env.WHATSAPP_TEMPLATE_REMINDER; });

    it('approves with the message the team rewrote, as long as the booking link stays in it', async () => {
        const row = await waiting();
        const link = 'https://calendly.com/buildinelsalvador/bies-membership-interview';
        const noLink = await admin('/' + row.id + '/approve', json({ text: 'Hi Tess, loved hearing about your studio! Book here soon.' }));
        expect(noLink.status).toBe(400);
        expect((await noLink.json()).error).toBe('Keep the link in the message: ' + link);
        expect(sent).toEqual([]);
        const text = 'Hi Tess, loved hearing about your design studio! Pick a time for a short call:\n' + link;
        expect((await admin('/' + row.id + '/approve', json({ text }))).status).toBe(200);
        expect(sent).toEqual([expect.objectContaining({ type: 'text', body: text })]);
        const log = await prisma.auditLog.findFirstOrThrow({ where: { resource: 'explorer:' + row.code, action: 'EXPLORER_APPROVE' } });
        expect(JSON.parse(log.metadata!)).toEqual({ delivery: 'sent', edited: true });
    });

    it('schedules the call and approves after it without a message, when someone sent the link or added them from the phone', async () => {
        const row = await waiting();
        const res = await admin('/' + row.id + '/approve', json({ quiet: true }));
        expect(await res.json()).toEqual({ delivery: 'none', error: '' });
        expect(sent).toEqual([]);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'scheduled', decidedBy: adminId, decidedQuietly: true });
        expect(await prisma.explorerMessage.count({ where: { applicationId: row.id } })).toBe(0);
        // Approval waits for the call: not from review.
        expect((await admin('/' + (await waiting()).id + '/invite', json({ quiet: true }))).status).toBe(409);
        // After the call: the group invite, rewritten (keeping the link), or without a message (the team adds them).
        const other = await waiting('scheduled');
        expect((await admin('/' + other.id + '/invite', json({ text: 'Welcome Tess! Here you go.' }))).status).toBe(400);
        expect((await admin('/' + other.id + '/invite', json({ text: 'Welcome Tess! https://chat.whatsapp.com/TestInvite123' }))).status).toBe(200);
        expect(sent.at(-1)!.body).toBe('Welcome Tess! https://chat.whatsapp.com/TestInvite123');
        sent.length = 0;
        expect((await admin('/' + row.id + '/invite', json({ quiet: true }))).status).toBe(200);
        expect(sent).toEqual([]);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'approved', invitedQuietly: true, groupInvitedAt: expect.any(Date), afterCallById: adminId });
        expect((await admin('/' + row.id + '/invite', json({ quiet: true }))).status).toBe(409);
    });

    it('declines at review with the team’s note and the message they wrote, or with no message at all', async () => {
        // An older app: the reason goes to them in Buildy's words.
        const old = await waiting();
        expect((await admin('/' + old.id + '/decline', json({ reason: 'x' }))).status).toBe(400);
        expect((await admin('/' + old.id + '/decline', json({ reason: 'Explorer is for people living here.' }))).status).toBe(200);
        expect(sent.at(-1)!.body).toMatch(/decline Explorer membership for now\.\n\nExplorer is for people living here\./);
        sent.length = 0;

        // The team's own message, whole: the note stays with the team.
        const row = await waiting();
        expect((await admin('/' + row.id + '/decline', json({ reason: 'Selling, not building.', message: '   ' }))).status).toBe(400);
        expect((await admin('/' + row.id + '/decline', json({ reason: 'Selling, not building.', message: 'x'.repeat(4097) }))).status).toBe(400);
        expect((await admin('/' + row.id + '/decline', json({ message: 'Hi', quiet: true }))).status).toBe(400);
        expect((await admin('/' + row.id + '/decline', json({ reason: 'n'.repeat(551), message: 'Hi' }))).status).toBe(400);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'review' });
        const res = await admin('/' + row.id + '/decline', json({ reason: 'Selling, not building.', message: 'Hi Tess, thanks for applying. Explorer is for builders, so it isn’t a fit right now.' }));
        expect(await res.json()).toEqual({ delivery: 'sent', error: '' });
        expect(sent).toEqual([expect.objectContaining({ type: 'text', body: 'Hi Tess, thanks for applying. Explorer is for builders, so it isn’t a fit right now.' })]);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'declined', declineReason: 'Selling, not building.', decidedQuietly: false, decidedBy: adminId });
        const log = await prisma.auditLog.findFirstOrThrow({ where: { resource: 'explorer:' + row.code, action: 'EXPLORER_DECLINE' } });
        expect(JSON.parse(log.metadata!)).toEqual({ delivery: 'sent', edited: true });
        sent.length = 0;

        // Outside the 24 hours it waits for their next message, and the update template asks them to reply.
        const late = await waiting('review', 30);
        expect(await (await admin('/' + late.id + '/decline', json({ message: 'Hi Tess, not this time.' }))).json()).toEqual({ delivery: 'held', error: '' });
        expect(sent).toEqual([expect.objectContaining({ type: 'template', template: 'explorer_update' })]);
        expect(await prisma.explorerMessage.findFirst({ where: { applicationId: late.id, delivery: 'held' } })).toMatchObject({ body: 'Hi Tess, not this time.', author: 'team' });
        sent.length = 0;

        // A screening that stopped early: declined without a message, the note optional, nothing held.
        const stopped = await waiting('review', 30);
        expect(await (await admin('/' + stopped.id + '/decline', json({ quiet: true }))).json()).toEqual({ delivery: 'none', error: '' });
        expect(sent).toEqual([]);
        expect(await prisma.explorerMessage.count({ where: { applicationId: stopped.id } })).toBe(0);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: stopped.id } })).toMatchObject({ status: 'declined', decidedQuietly: true, declineReason: '' });
        const quietLog = await prisma.auditLog.findFirstOrThrow({ where: { resource: 'explorer:' + stopped.code, action: 'EXPLORER_DECLINE' } });
        expect(JSON.parse(quietLog.metadata!)).toEqual({ delivery: 'none', quiet: true });
        // The list says how it was declined.
        const listed = ((await (await admin('/?filter=decided')).json()).applications as { id: string }[]).find(a => a.id === stopped.id);
        expect(listed).toMatchObject({ status: 'declined', decidedQuietly: true, afterCall: false });
        // Still nothing from the list after the call, at review.
        expect((await admin('/' + (await waiting()).id + '/decline', json({ code: 'not_fit', quiet: true }))).status).toBe(400);
    });

    it('keeps a scheduled application when an earlier review sheet is submitted', async () => {
        const app = await waiting();
        const url = '/' + app.id;
        expect((await admin(url + '/approve', json({ quiet: true }))).status).toBe(200);
        for (const body of [{ reason: 'Review note', quiet: true }, { reason: 'Review note', message: 'Thanks for applying.' }]) {
            expect((await admin(url + '/decline', json(body))).status).toBe(409);
        }
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: app.id } })).status).toBe('scheduled');
        expect(sent).toHaveLength(0);
        expect(await prisma.explorerMessage.count({ where: { applicationId: app.id } })).toBe(0);
    });

    it('records each post-call reason once when two decisions arrive together', async () => {
        for (const code of ['not_paying', 'event_first', 'moving_later', 'not_fit', 'other']) {
            const app = await waiting('scheduled');
            const decline = () => admin('/' + app.id + '/decline', json({ code, reason: 'Perhaps later', quiet: true }));
            const replies = await Promise.all([decline(), decline()]);
            expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
            expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: app.id } })).declineCode).toBe(code);
        }
        expect(sent).toHaveLength(0);
    });

    it('keeps a language change that arrives during a name correction', async () => {
        const app = await waiting();
        // Apply the independent field update at the exact point the name is written.
        await prisma.$executeRawUnsafe(`CREATE TRIGGER test_language BEFORE UPDATE OF name ON explorer_applications
            BEGIN UPDATE explorer_applications SET language = 'es' WHERE id = NEW.id; END`);
        try {
            expect((await admin('/' + app.id + '/details', { method: 'PUT', body: JSON.stringify({ name: 'New name' }) })).status).toBe(200);
            expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: app.id } })).toMatchObject({ language: 'es', name: 'New name' });
        } finally {
            await prisma.$executeRawUnsafe('DROP TRIGGER test_language');
        }
    });

    it('says in the list when a booked call is over and its transcript isn’t in', async () => {
        const over = await waiting('scheduled', 1, { callStartAt: new Date(Date.now() - 3 * 3600e3), callEndAt: new Date(Date.now() - 2.5 * 3600e3) });
        const soon = await waiting('scheduled', 1, { callStartAt: new Date(Date.now() + 3600e3) });
        await syncCrm(true);
        const row = async (id: string) => ((await (await admin('/?filter=scheduled')).json()).applications as { id: string }[]).find(a => a.id === id);
        expect(await row(over.id)).toMatchObject({ transcript: false, callEndAt: expect.any(String), afterCall: false });
        expect(await row(soon.id)).toMatchObject({ transcript: false, callEndAt: null });
        const person = await prisma.crmPerson.findUniqueOrThrow({ where: { explorerApplicationId: over.id } });
        // One Buildy couldn't read isn't in.
        await prisma.crmCall.create({ data: { personId: person.id, transcript: 'garbled', status: 'failed' } });
        expect(await row(over.id)).toMatchObject({ transcript: false });
        expect((await (await admin('/' + over.id)).json()).crm).toMatchObject({ transcriptAt: null });
        await prisma.crmCall.create({ data: { personId: person.id, transcript: 'Michael: Thanks for joining. Tess: Happy to be here.', status: 'done' } });
        expect(await row(over.id)).toMatchObject({ transcript: true });
        // The application's page: when the newest transcript went in.
        expect((await (await admin('/' + over.id)).json()).crm).toMatchObject({ calls: 2, transcriptAt: expect.any(String) });
    });

    it('takes the CRM’s score once Buildy has read a call: the screening’s stays in step 1', async () => {
        const screening = { score: 86, fit: 'strong', signals: [{ key: 'claude', points: 86, value: 'Runs a roastery here.' }] };
        const app = await waiting('scheduled', 1, { buildyProfile: JSON.stringify(screening), callStartAt: new Date(Date.now() - 3 * 3600e3) });
        await syncCrm(true);
        const row = async () => ((await (await admin('/?filter=scheduled')).json()).applications as { id: string }[]).find(a => a.id === app.id);
        const page = async () => (await (await admin('/' + app.id)).json());
        // Before any call: the screening's score.
        expect(await row()).toMatchObject({ score: 86, fit: 'strong', scoredAfterCall: false });
        expect((await page()).crm).toMatchObject({ score: null, scoring: false });
        const person = await prisma.crmPerson.findUniqueOrThrow({ where: { explorerApplicationId: app.id } });
        const parts = { builder: { score: 4, why: 'A roastery with four staff.' }, community: { score: 2, why: 'Knows one member.' },
            el_salvador: { score: 5, why: 'Lives and sells here.' }, contributes: { score: 3, why: 'Offered a cupping workshop.' } };
        // A CRM profile from the interview only doesn't replace it.
        await prisma.crmPerson.update({ where: { id: person.id }, data: { profile: JSON.stringify({ scores: parts, total: 70, from: [{ kind: 'interview', at: '2026-12-20' }] }) } });
        // The call is in, and Buildy hasn't written it into the profile yet.
        const call = await prisma.crmCall.create({ data: { personId: person.id, transcript: 'Michael: Tell me about the roastery.', status: 'done' } });
        expect(await row()).toMatchObject({ score: 86, scoredAfterCall: false });
        expect((await page()).crm).toMatchObject({ score: null, scoring: true });
        // Now it has: the profile is from the interview and the call.
        await prisma.crmPerson.update({ where: { id: person.id }, data: { profiledAt: new Date(), profile: JSON.stringify({ scores: parts, total: 70,
            from: [{ kind: 'interview', at: '2026-12-20' }, { kind: 'call', at: '2026-12-21', id: call.id }] }) } });
        expect(await row()).toMatchObject({ score: 70, fit: 'good', scoredAfterCall: true });
        const after = await page();
        expect(after.crm).toMatchObject({ scoring: false, score: { score: 70, fit: 'good', at: expect.any(String), parts: [
            { key: 'builder', score: 4, why: 'A roastery with four staff.' }, { key: 'community', score: 2, why: 'Knows one member.' },
            { key: 'el_salvador', score: 5, why: 'Lives and sells here.' }, { key: 'contributes', score: 3, why: 'Offered a cupping workshop.' }] } });
        // The screening's breakdown is unchanged.
        expect(after.profile).toMatchObject({ score: 86, fit: 'strong' });
        // A second call is being read: the score so far stays, and it says it's updating.
        await prisma.crmCall.create({ data: { personId: person.id, transcript: 'Michael: Following up.', status: 'reading' } });
        expect((await page()).crm).toMatchObject({ scoring: true, score: { score: 70 } });
    });

    it('shows the same stored call score during a re-read on the list and the application', async () => {
        const app = await waiting('scheduled');
        const person = await prisma.crmPerson.create({ data: { name: app.name, explorerApplicationId: app.id } });
        const call = await prisma.crmCall.create({ data: { personId: person.id, transcript: 'Test call', status: 'reading' } });
        const from = [{ kind: 'call', id: call.id }];
        const part = { score: 3, why: 'Test' };
        const scores = { builder: part, community: part, el_salvador: part, contributes: part };
        await prisma.crmPerson.update({ where: { id: person.id }, data: { profile: JSON.stringify({ total: 60, scores, from }) } });
        const detail = await (await admin('/' + app.id)).json();
        expect(detail.crm).toMatchObject({ scoring: true, score: { score: 60 } });
        const list = await (await admin('/?filter=scheduled')).json();
        expect(list.applications.find((r: { id: string }) => r.id === app.id)).toMatchObject({ score: 60, scoredAfterCall: true, transcript: true });
    });

    it('counts the usable transcripts when a call was uploaded twice', async () => {
        const app = await waiting('scheduled');
        const person = await prisma.crmPerson.create({ data: { name: app.name, explorerApplicationId: app.id } });
        for (const status of ['failed', 'done']) await prisma.crmCall.create({ data: { personId: person.id, transcript: 'Test', status } });
        expect((await (await admin('/' + app.id)).json()).crm).toMatchObject({ calls: 2, transcriptCount: 1 });
    });

    it('opens old and incomplete profiles and reports outstanding call work', async () => {
        const app = await waiting('scheduled');
        const p = await prisma.crmPerson.create({ data: { name: app.name, explorerApplicationId: app.id } });
        const { id } = await prisma.crmCall.create({ data: { personId: p.id, transcript: 'Test call', status: 'done' } });
        const part = { score: 3, why: 'Test' };
        const scores = { builder: part, community: part, el_salvador: part, contributes: part };
        for (const profile of ['{', JSON.stringify({ total: 60, scores }), ...[{}, [null], 'call'].map(from => JSON.stringify({ total: 60, scores, from }))]) {
            await prisma.crmPerson.update({ where: { id: p.id }, data: { profile } });
            const detail = await admin('/' + app.id);
            expect(detail.status).toBe(200);
            expect((await detail.json()).crm).toMatchObject({ scoring: true, score: null });
            expect((await admin('/?filter=scheduled')).status).toBe(200);
        }
        for (const invalid of [{ total: 1000, scores }, { total: 60, scores: {} }]) {
            await prisma.crmPerson.update({ where: { id: p.id }, data: { profile: JSON.stringify({ ...invalid, from: [{ kind: 'call', id }] }) } });
            expect((await (await admin('/' + app.id)).json()).crm.score).toBeNull();
        }
        const profile = JSON.stringify({ total: 60, scores, from: [{ kind: 'call', id }] });
        await prisma.crmPerson.update({ where: { id: p.id }, data: { profile } });
        const page = async () => (await (await admin('/' + app.id)).json()).crm;
        expect(await page()).toMatchObject({ scoring: false });
        const readAt = new Date().toISOString();
        await prisma.crmCall.update({ where: { id }, data: { reading: JSON.stringify({ readAt }) } });
        expect(await page()).toMatchObject({ scoring: true, score: { score: 60 } });
        await prisma.crmPerson.update({ where: { id: p.id }, data: { profile: JSON.stringify({ total: 60, scores, from: [{ kind: 'call', id, readAt }] }) } });
        expect(await page()).toMatchObject({ scoring: false });
        await prisma.crmCall.createMany({ data: ['failed', 'done'].map(status => ({ personId: p.id, transcript: status, status })) });
        expect(await page()).toMatchObject({ scoring: true, score: { score: 60 } });
        await prisma.crmPerson.update({ where: { id: p.id }, data: { profileDue: false } });
        expect(await page()).toMatchObject({ scoring: false, score: { score: 60 } });
        await prisma.crmPerson.update({ where: { id: p.id }, data: { profileDue: true, profileError: 'unavailable' } });
        expect(await page()).toMatchObject({ scoring: false, score: { score: 60 } });
        await prisma.crmCall.create({ data: { personId: p.id, transcript: 'Another call', status: 'reading' } });
        expect(await page()).toMatchObject({ scoring: true });
    });

    it('declines after the call, without counting against Buildy’s score', async () => {
        const row = await waiting('scheduled', 1, { buildyCall: 'approve', decidedBy: adminId, decidedAt: new Date() });
        expect((await admin('/' + row.id + '/decline', json({ reason: 'We talked it through: not a fit right now.' }))).status).toBe(200);
        expect(sent).toEqual([expect.objectContaining({ type: 'text', body: expect.stringMatching(/decided to decline Explorer membership for now\.\n\nWe talked it through: not a fit right now\./) })]);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'declined', decidedBy: adminId, afterCallById: adminId, afterCallAt: expect.any(Date) });
        const log = await prisma.auditLog.findFirstOrThrow({ where: { resource: 'explorer:' + row.code, action: 'EXPLORER_DECLINE' } });
        expect(JSON.parse(log.metadata!)).toEqual({ delivery: 'sent', afterCall: true });
        // Buildy said a call was worth it, and the team scheduled one: they agree.
        const score = await (await admin('/score')).json();
        expect(score.history.find((h: { id: string }) => h.id === row.id)).toMatchObject({ decision: 'declined', afterCall: true, agreed: true });
        expect(score.differences.map((d: { id: string }) => d.id)).not.toContain(row.id);
        expect((await (await admin('/' + row.id)).json()).buildy).toMatchObject({ agreed: true });
        // Nothing to decline twice. (They can still be approved if they come back ready: see below.)
        expect((await admin('/' + row.id + '/decline', json({ reason: 'Again' }))).status).toBe(409);
    });

    it('declines after the call with a reason from the list, sends nothing unless the team writes a message, and sets a follow-up', async () => {
        const row = await waiting('scheduled', 1, { buildyCall: 'approve', decidedBy: adminId, decidedAt: new Date() });
        const soon = svDay(new Date(Date.now() + 20 * 864e5));
        // "Other" needs a note; a follow-up must be a day ahead; the list is for after the call. Nothing is decided meanwhile.
        expect((await admin('/' + row.id + '/decline', json({ code: 'other' }))).status).toBe(400);
        expect((await admin('/' + row.id + '/decline', json({ code: 'event_first', followUp: { on: '2020-01-01' } }))).status).toBe(400);
        expect((await admin('/' + row.id + '/decline', json({ code: 'nope' }))).status).toBe(400);
        // A message, or none: not both.
        expect((await admin('/' + row.id + '/decline', json({ code: 'not_fit', quiet: true, message: 'Hi' }))).status).toBe(400);
        expect((await admin('/' + (await waiting()).id + '/decline', json({ code: 'not_paying', reason: 'Later' }))).status).toBe(400);
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('scheduled');

        const res = await admin('/' + row.id + '/decline', json({ code: 'event_first', reason: 'Moves here in March; wants to come to an event before paying.',
            followUp: { on: soon, note: 'She moves here in March.' } }));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ delivery: 'none', error: '' });
        expect(sent).toEqual([]);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
            status: 'declined', declineCode: 'event_first', declineReason: 'Moves here in March; wants to come to an event before paying.', afterCallById: adminId, afterCallAt: expect.any(Date),
            // Their score stays.
            buildyCall: 'approve',
        });
        const page = await (await admin('/' + row.id)).json();
        expect(page.crm.followUp).toMatchObject({ on: soon, note: 'She moves here in March.', to: [{ id: adminId }] });
        expect(await prisma.crmPerson.findUniqueOrThrow({ where: { explorerApplicationId: row.id } })).toMatchObject({ stage: 'declined', followUpOn: soon });
        const log = await prisma.auditLog.findFirstOrThrow({ where: { resource: 'explorer:' + row.code, action: 'EXPLORER_DECLINE' } });
        expect(JSON.parse(log.metadata!)).toEqual({ delivery: 'none', afterCall: true, code: 'event_first', followUp: soon });

        // With a message the team wrote, that message goes.
        const other = await waiting('scheduled');
        const message = 'Hi Tess, thanks again for the chat! Message us here when you’re ready to join.';
        expect((await admin('/' + other.id + '/decline', json({ code: 'not_paying', message }))).status).toBe(200);
        expect(sent).toEqual([expect.objectContaining({ type: 'text', body: message })]);
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: other.id } })).declineCode).toBe('not_paying');

        // After 24 hours it waits for them to write. No update template: they heard it on the call.
        const late = await waiting('scheduled', 30);
        sent.length = 0;
        const held = await admin('/' + late.id + '/decline', json({ code: 'moving_later', message }));
        expect(await held.json()).toEqual({ delivery: 'held', error: '' });
        expect(sent).toEqual([]);
        await whatsapp('Hi! Is there an event in March?', late.waId!);
        expect(sent).toContainEqual(expect.objectContaining({ type: 'text', body: message }));
        expect(await prisma.explorerMessage.count({ where: { applicationId: late.id, delivery: 'held' } })).toBe(0);
    });

    it('drops a "not now" message still waiting when they are approved after all, and a second decline is a conflict', async () => {
        const row = await waiting('scheduled', 30);
        const message = 'Hi Tess, message us here when you’re ready to join.';
        expect((await admin('/' + row.id + '/decline', json({ code: 'not_paying', message }))).status).toBe(200);
        expect(await prisma.explorerMessage.count({ where: { applicationId: row.id, delivery: 'held' } })).toBe(1);
        // Someone else presses Not now too: already decided, whatever they filled in.
        expect((await admin('/' + row.id + '/decline', json({ code: 'not_fit' }))).status).toBe(409);
        expect((await admin('/' + row.id + '/decline', json({ reason: '' }))).status).toBe(409);
        // A field that's wrong says which.
        expect(await (await admin('/' + row.id + '/decline', json({ code: 'nope' }))).json()).toEqual({ error: 'Pick a reason from the list.' });
        expect(await (await admin('/' + row.id + '/decline', json({ code: 'not_fit', followUp: { on: '2027-01-05', note: 'x'.repeat(301) } }))).json())
            .toEqual({ error: 'Keep the note under 300 characters' });

        expect((await admin('/' + row.id + '/invite', json({ quiet: true, from: 'declined' }))).status).toBe(200);
        expect(await prisma.explorerMessage.count({ where: { applicationId: row.id, delivery: 'held' } })).toBe(0);
        sent.length = 0;
        await whatsapp('Hi! I just paid', row.waId!);
        expect(sent.filter((m) => m.body === message)).toEqual([]);
    });

    it('approves after a decline when they come back ready to pay, and their follow-up is done', async () => {
        const row = await waiting('scheduled');
        const soon = svDay(new Date(Date.now() + 10 * 864e5));
        expect((await admin('/' + row.id + '/decline', json({ code: 'not_paying', followUp: { on: soon } }))).status).toBe(200);
        // This app says which status it saw; an older one doesn't, and can still approve.
        expect((await admin('/' + row.id + '/invite', json({ quiet: true }))).status).toBe(409);
        expect((await admin('/' + row.id + '/invite', json({ quiet: true }), 'luma health')).status).toBe(200);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'approved', invitedQuietly: true, groupInvitedAt: expect.any(Date) });
        expect((await prisma.crmPerson.findUniqueOrThrow({ where: { explorerApplicationId: row.id } })).followUpOn).toBe('');
        const log = await prisma.auditLog.findFirstOrThrow({ where: { resource: 'explorer:' + row.code, action: 'EXPLORER_GROUP_INVITE' } });
        expect(JSON.parse(log.metadata!)).toMatchObject({ from: 'declined' });
        // Declined before any call: not this way.
        const early = await waiting();
        expect((await admin('/' + early.id + '/decline', json({ reason: 'Not a fit for now.' }))).status).toBe(200);
        expect((await admin('/' + early.id + '/invite', json({ quiet: true }), 'luma health')).status).toBe(409);
    });

    it('staff correct a typo in the name or email; the CRM follows, and search finds them by email or number', async () => {
        const row = await waiting('scheduled', 1, { name: 'Lopez Lopez', email: 'dana@gmial.com' });
        await syncCrm(true);
        expect((await admin('/' + row.id + '/details', { method: 'PUT', body: JSON.stringify({ email: 'not an email' }) })).status).toBe(400);
        expect((await admin('/' + row.id + '/details', { method: 'PUT', body: JSON.stringify({ name: 'Dana Lopez', email: 'Dana@Gmail.com' }) })).status).toBe(200);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ name: 'Dana Lopez', email: 'dana@gmail.com' });
        expect(await prisma.crmPerson.findUniqueOrThrow({ where: { explorerApplicationId: row.id } })).toMatchObject({ name: 'Dana Lopez', email: 'dana@gmail.com' });
        const log = await prisma.auditLog.findFirstOrThrow({ where: { resource: 'explorer:' + row.code, action: 'EXPLORER_EDIT' } });
        expect(JSON.parse(log.metadata!)).toEqual({ fields: ['name', 'email'] });
        const found = async (q: string) => (await (await admin('/?filter=all&q=' + encodeURIComponent(q))).json()).applications.map((a: { id: string }) => a.id);
        expect(await found('dana@gmail')).toEqual([row.id]);
        expect(await found(row.phone.slice(-6))).toEqual([row.id]);
    });

    it('sends a reminder when an interview stalls, and Buildy carries on when they answer', async () => {
        const { code } = await (await apply({ name: 'Rita Reyes', email: 'rita@example.test', phone: '+503 7000 7171' })).json();
        await whatsapp(code, '50370007171');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        const page = await (await admin('/' + row.id)).json();
        expect(page.owesReply).toBe(true);
        expect(page.reminder).toMatch(/^Hi Rita! Just checking in\. .*pick up where we left off:\n\nTell me a bit about yourself/s);
        sent.length = 0;
        // Within 24 hours: their own words, if the team rewrote it.
        expect((await admin('/' + row.id + '/remind', json({ text: 'Hi Rita, still keen to hear about you!' }))).status).toBe(200);
        expect(sent).toEqual([expect.objectContaining({ type: 'text', body: 'Hi Rita, still keen to hear about you!' })]);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).toMatchObject({ reminders: 1, withStaff: false, status: 'interview' });
        // It doesn't take the chat over: Buildy answers them.
        sent.length = 0;
        await whatsapp('I live in Santa Ana and run a bakery', '50370007171');
        expect(sent.length).toBeGreaterThan(0);
        expect(await prisma.explorerMessage.count({ where: { applicationId: row.id, author: 'buildy' } })).toBeGreaterThan(1);
        // After 24 hours: the approved template, which can't be edited.
        await prisma.explorerApplication.update({ where: { code }, data: { lastInboundAt: new Date(Date.now() - 2 * 864e5) } });
        sent.length = 0;
        const late = await admin('/' + row.id + '/remind', json({ text: 'ignored' }));
        expect(await late.json()).toMatchObject({ delivery: 'sent', template: true });
        expect(sent).toEqual([{ to: '50370007171', type: 'template', template: 'explorer_reminder', body: undefined }]);
        expect((await prisma.explorerMessage.findFirstOrThrow({ where: { applicationId: row.id }, orderBy: { createdAt: 'desc' } })).body).toMatch(/^Hi Rita, you started your Explorer application/);
        // No template set up: nothing can go after 24 hours.
        delete process.env.WHATSAPP_TEMPLATE_REMINDER;
        expect(await (await admin('/' + row.id + '/remind', json({}))).json()).toEqual({ error: 'no_template' });
        process.env.WHATSAPP_TEMPLATE_REMINDER = 'explorer_reminder';
        // Nothing to remind them of once they've answered.
        await whatsapp('Sure, happy to help other bakers', '50370007171');
        await prisma.explorerMessage.create({ data: { applicationId: row.id, direction: 'in', author: 'applicant', body: 'one more thing' } });
        expect((await admin('/' + row.id + '/remind', json({}))).status).toBe(409);
    });

    it('follows up on its own when an interview goes quiet: twice at most, inside the 24 hours, never at night', async () => {
        // El Salvador time (UTC−6), on dates after anything else in this file.
        const sv = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2027, 0, day, hour + 6, minute));
        const { code } = await (await apply({ name: 'Fern Flores', email: 'fern@example.test', phone: '+503 7000 7272' })).json();
        await whatsapp(code, '50370007272');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        // They sent the code at 10 am; Buildy asked its first question at once.
        await prisma.explorerApplication.update({ where: { code }, data: { lastInboundAt: sv(1, 10) } });
        await prisma.explorerMessage.updateMany({ where: { applicationId: row.id }, data: { createdAt: sv(1, 10, 1) } });
        sent.length = 0;
        expect(await sendDueFollowUps(sv(1, 11))).toBe(0);
        expect(await sendDueFollowUps(sv(1, 12, 5))).toBe(1);
        expect(sent).toEqual([expect.objectContaining({ to: '50370007272', type: 'text', body: expect.stringMatching(/^Hi Fern! Just checking in on your Explorer application\..*\n\nTell me a bit about yourself/s) })]);
        expect(await sendDueFollowUps(sv(1, 12, 10))).toBe(0);
        // Not at night; the last one in the morning, before the window closes.
        expect(await sendDueFollowUps(sv(2, 6, 30))).toBe(0);
        expect(await sendDueFollowUps(sv(2, 8))).toBe(1);
        expect(sent.at(-1)!.body).toMatch(/^Hi Fern, one last reminder from Buildy: .*\n\nTell me a bit about yourself/s);
        expect(await sendDueFollowUps(sv(2, 9))).toBe(0);
        expect(sent).toHaveLength(2);
        expect(await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).toMatchObject({ reminders: 2, remindedAt: sv(2, 8), withStaff: false, status: 'interview' });
        expect(await prisma.explorerMessage.count({ where: { applicationId: row.id, author: 'buildy', body: { contains: 'Explorer application' } } })).toBe(2);
        const logs = await prisma.auditLog.findMany({ where: { resource: 'explorer:' + code, action: 'EXPLORER_FOLLOW_UP' }, orderBy: { createdAt: 'asc' } });
        expect(logs.map(l => JSON.parse(l.metadata!))).toEqual([{ which: 'first', delivery: 'sent' }, { which: 'last', delivery: 'sent' }]);

        // A new silence after they answer; nothing while the team has the chat, or with the switch off.
        await prisma.explorerApplication.update({ where: { code }, data: { lastInboundAt: sv(3, 10), withStaff: true } });
        await prisma.explorerMessage.create({ data: { applicationId: row.id, direction: 'out', author: 'buildy', body: 'And what are you working on?', createdAt: sv(3, 10, 1) } });
        expect(await sendDueFollowUps(sv(3, 13))).toBe(0);
        await prisma.explorerApplication.update({ where: { code }, data: { withStaff: false } });
        expect((await admin('/settings', { method: 'PUT', body: JSON.stringify({ followUps: false }) })).status).toBe(200);
        expect(await sendDueFollowUps(sv(3, 13))).toBe(0);
        expect((await (await admin('/settings', { method: 'PUT', body: JSON.stringify({ followUps: true }) })).json()).followUps).toBe(true);
        expect(await sendDueFollowUps(sv(3, 13))).toBe(1);
        expect(sent).toHaveLength(3);
    });

    it('lets the team rewrite the group introduction, and the bot posts it when they join', async () => {
        const row = await waiting('scheduled', 1, { publicBio: 'I run a design studio in San Salvador.' });
        let page = await (await admin('/' + row.id)).json();
        expect(page.introduction).toMatch(/^Hey everyone! .*@Tess/s);
        expect(page.introductionDraft).toBe(page.introduction);
        expect(page.introEditedBy).toBeNull();
        const mine = 'Please welcome @Tess! She runs a design studio and will run a workshop for us in January.';
        expect((await admin('/' + row.id + '/intro', { method: 'PUT', body: JSON.stringify({ text: mine }) })).status).toBe(200);
        page = await (await admin('/' + row.id)).json();
        expect(page).toMatchObject({ introduction: mine, introEditedBy: '' });
        // The bot needs its key.
        expect((await bot('/joined', json({ number: row.waId }), '')).status).toBe(401);
        expect((await bot('/joined', json({ number: row.waId }), 'x'.repeat(48))).status).toBe(401);
        // Not approved yet: nothing to post.
        expect((await bot('/joined', json({ number: '+' + row.waId }))).status).toBe(204);
        await admin('/' + row.id + '/invite', json({ quiet: true }));
        // Approved, but automatic introductions are off (the default): nothing either.
        page = await (await admin('/' + row.id)).json();
        expect(page).toMatchObject({ status: 'approved', botIntroductions: true, autoIntroductions: false });
        expect((await bot('/joined', json({ number: '+' + row.waId }))).status).toBe(204);
        expect((await admin('/settings', { method: 'PUT', body: JSON.stringify({ autoIntroductions: true }) })).status).toBe(200);
        const joined = await bot('/joined', json({ number: '+' + row.waId }));
        expect(await joined.json()).toEqual({ id: row.id, first: 'Tess', number: row.waId, text: mine });
        expect((await bot('/joined', json({ number: '50379999999' }))).status).toBe(204);
        expect((await bot('/introductions/' + row.id + '/posted', { method: 'POST' })).status).toBe(200);
        expect((await bot('/introductions/' + row.id + '/posted', { method: 'POST' })).status).toBe(409);
        expect((await bot('/joined', json({ number: row.waId }))).status).toBe(204);
        // Posted: it can't be edited any more.
        expect((await admin('/' + row.id + '/intro', { method: 'PUT', body: JSON.stringify({ text: 'too late' }) })).status).toBe(409);
        expect((await (await admin('/' + row.id)).json()).introducedAt).toEqual(expect.any(String));
    });

    it('posts an introduction now when they joined from another number, even with automatic introductions off', async () => {
        const row = await waiting('scheduled');
        expect((await admin('/' + row.id + '/intro/post', { method: 'POST' })).status).toBe(409); // not approved yet
        await admin('/' + row.id + '/invite', json({ quiet: true }));
        expect((await admin('/' + row.id + '/intro/post', { method: 'POST' })).status).toBe(200);
        const { introductions } = await (await bot('/introductions')).json();
        expect(introductions).toEqual([expect.objectContaining({ id: row.id, first: 'Tess', number: row.waId })]);
        await bot('/introductions/' + row.id + '/posted', { method: 'POST' });
        expect((await (await bot('/introductions')).json()).introductions).toEqual([]);
        // Without a key on the server, the bot's routes are off.
        const key = process.env.BUILDY_BOT_KEY;
        delete process.env.BUILDY_BOT_KEY;
        expect((await bot('/introductions', undefined, key)).status).toBe(503);
        process.env.BUILDY_BOT_KEY = key;
    });

    it('marks an introduction done when the team introduced them by hand, so Buildy never posts it', async () => {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { autoIntroductions: true } });
        const row = await waiting('scheduled');
        expect((await admin('/' + row.id + '/intro/done', { method: 'POST' })).status).toBe(409); // not approved yet
        await admin('/' + row.id + '/invite', json({ quiet: true }));
        expect((await admin('/' + row.id + '/intro/done', { method: 'POST' })).status).toBe(200);
        expect((await admin('/' + row.id + '/intro/done', { method: 'POST' })).status).toBe(409);
        expect((await bot('/joined', json({ number: row.waId }))).status).toBe(204);
        expect((await admin('/' + row.id + '/intro/post', { method: 'POST' })).status).toBe(409);
        const page = await (await admin('/' + row.id)).json();
        expect(page).toMatchObject({ introducedAt: expect.any(String), introducedBy: expect.any(String) });
        expect(await prisma.auditLog.count({ where: { action: 'EXPLORER_INTRO_MARKED', resource: 'explorer:' + row.code } })).toBe(1);
    });

    it('alerts the admins someone picks, and the page shows who was asked', async () => {
        const row = await waiting();
        const other = await prisma.user.create({ data: { nostrPubkey: 'e'.repeat(64), isAdmin: true, profile: { create: { name: 'Morgan Demo' } } } });
        const member = await prisma.user.create({ data: { nostrPubkey: 'd'.repeat(64) } });
        const { team } = await (await admin('/team')).json();
        expect(team).toEqual(expect.arrayContaining([{ id: other.id, name: 'Morgan Demo', me: false }, expect.objectContaining({ id: adminId, me: true })]));
        expect(team.map((a: { id: string }) => a.id)).not.toContain(member.id);
        expect((await admin('/' + row.id + '/alert', json({ to: [member.id] }))).status).toBe(400);
        const res = await admin('/' + row.id + '/alert', json({ to: [other.id, member.id], note: 'They want to sponsor in January' }));
        expect((await res.json()).alerts).toEqual([{ by: '', to: ['Morgan Demo'], note: 'They want to sponsor in January', at: expect.any(String) }]);
        const notes = await prisma.notification.findMany({ where: { data: { contains: '/admin/buildy/explorer/' + row.id } } });
        expect(notes).toEqual([expect.objectContaining({ userId: other.id, title: 'Explorer application: ASAP', body: 'An admin wants you to review ' + row.name + '’s Explorer application ASAP.\n“They want to sponsor in January”' })]);
        expect((await (await admin('/' + row.id)).json()).alerts).toHaveLength(1);
        // A chat too.
        const chat = await prisma.buildyChat.create({ data: { waId: '50379997777', name: 'Carla Chat', lastMessageAt: new Date() } });
        expect((await admin('/chats/' + chat.id + '/alert', json({ to: [other.id] }))).status).toBe(200);
        expect(await prisma.notification.count({ where: { userId: other.id, body: 'An admin wants you to look at Carla Chat’s WhatsApp chat ASAP.' } })).toBe(1);
        expect((await (await admin('/chats/' + chat.id)).json()).alerts).toEqual([expect.objectContaining({ to: ['Morgan Demo'] })]);
    });

    it('archives applications and chats out of the lists until they write again', async () => {
        const { code } = await (await apply({ name: 'Arch Ive', email: 'archive@example.test', phone: '+503 7000 7272' })).json();
        await whatsapp(code, '50370007272');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        const listed = async (filter: string) => ((await (await admin('/?filter=' + filter)).json()).applications as { id: string }[]).some(a => a.id === row.id);
        const inbox = async (filter: string) => ((await (await admin('/inbox?filter=' + filter)).json()).chats as { id: string }[]).some(c => c.id === row.id);
        expect(await listed('all')).toBe(true);
        expect(await admin('/' + row.id + '/archive', json({ archived: true })).then(r => r.status)).toBe(200);
        expect(await listed('all')).toBe(false);
        expect(await listed('archived')).toBe(true);
        expect(await inbox('all')).toBe(false);
        expect(await inbox('archived')).toBe(true);
        const before = (await (await admin('/?filter=all')).json()).counts;
        expect(before.archived).toBeGreaterThan(0);
        await whatsapp('Sorry, I’m back! I live in La Libertad.', '50370007272');
        expect(await listed('all')).toBe(true);
        expect(await listed('archived')).toBe(false);
        // An enquiry chat.
        const chat = await prisma.buildyChat.create({ data: { waId: '50379996666', waUserId: 'SV.50379996666', name: 'Old Chat', lastMessageAt: new Date(), messages: { create: { direction: 'in', author: 'contact', body: 'hi' } } } });
        await admin('/chats/' + chat.id + '/archive', json({ archived: true }));
        expect(await prisma.buildyChat.findUniqueOrThrow({ where: { id: chat.id } })).toMatchObject({ archivedAt: expect.any(Date) });
        expect(((await (await admin('/inbox?filter=all')).json()).chats as { id: string }[]).some(c => c.id === chat.id)).toBe(false);
        await whatsapp('Hello again', '50379996666');
        expect((await prisma.buildyChat.findUniqueOrThrow({ where: { id: chat.id } })).archivedAt).toBeNull();
    });

    it('deletes an application for good, with its interview, the chat they signed up in and the notifications about it', async () => {
        const row = await waiting('approved', 1, { buildyCall: 'approve', decidedBy: adminId, decidedAt: new Date() });
        await prisma.explorerMessage.create({ data: { applicationId: row.id, direction: 'in', author: 'applicant', body: 'test test' } });
        const chat = await prisma.buildyChat.create({ data: { waId: row.waId, name: 'Tess', lastMessageAt: new Date(), desk: JSON.stringify({ applicationId: row.id }) } });
        const unrelated = await prisma.buildyChat.create({ data: { waId: '50379995555', name: 'Someone else', lastMessageAt: new Date(), desk: JSON.stringify({ applicationId: 'other' }) } });
        await prisma.notification.create({ data: { userId: adminId, type: 'SYSTEM', title: 'x', body: row.name + ' finished the WhatsApp interview.', data: JSON.stringify({ link: '/admin/buildy/explorer/' + row.id }) } });
        expect((await admin('/' + row.id, { method: 'DELETE' })).status).toBe(200);
        expect(await prisma.explorerApplication.count({ where: { id: row.id } })).toBe(0);
        expect(await prisma.explorerMessage.count({ where: { applicationId: row.id } })).toBe(0);
        expect(await prisma.buildyChat.count({ where: { id: chat.id } })).toBe(0);
        expect(await prisma.buildyChat.count({ where: { id: unrelated.id } })).toBe(1);
        expect(await prisma.notification.count({ where: { data: { contains: row.id } } })).toBe(0);
        expect((await (await admin('/score')).json()).history.map((h: { id: string }) => h.id)).not.toContain(row.id);
        expect((await admin('/' + row.id, { method: 'DELETE' })).status).toBe(404);
        // A chat on its own.
        expect((await admin('/chats/' + unrelated.id, { method: 'DELETE' })).status).toBe(200);
        expect(await prisma.buildyChat.count({ where: { id: unrelated.id } })).toBe(0);
    });

    it('tags an applicant who writes in Spanish in Buildy’s own interview', async () => {
        const { code } = await (await apply({ name: 'Mateo Cruz', email: 'mateo@example.test', phone: '+503 7000 7474' })).json();
        await whatsapp(code, '50370007474');
        await whatsapp('Hola, vivo en Santa Tecla y tengo una empresa de software', '50370007474');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        expect(row).toMatchObject({ status: 'review', language: 'es' });
        expect(row.reviewReason).toMatch(/wrote in Spanish/);
    });

    it('offers what each row’s menu needs in the lists', async () => {
        const { code } = await (await apply({ name: 'Menu Row', email: 'menu@example.test', phone: '+503 7000 7373' })).json();
        await whatsapp(code, '50370007373');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        const app = ((await (await admin('/?filter=all')).json()).applications as { id: string }[]).find(a => a.id === row.id);
        expect(app).toMatchObject({ status: 'interview', withStaff: false, owesReply: true, canHandBack: false, archived: false, groupInvited: false });
        const chat = ((await (await admin('/inbox?filter=all')).json()).chats as { id: string }[]).find(c => c.id === row.id);
        expect(chat).toMatchObject({ kind: 'application', owesReply: true, archived: false });
    });

    // ─── Mark as replied, hand back, reminders to book, Not yet, team actions (2026-12-30) ───

    /** They wrote `text`, `hoursAgo` hours ago, to an application waiting for the team. */
    async function wrote(status: string, text: string, hoursAgo = 1, fields: Record<string, unknown> = {}) {
        const row = await waiting(status, hoursAgo, fields);
        await prisma.explorerMessage.create({ data: { applicationId: row.id, direction: 'in', author: 'applicant', body: text, createdAt: new Date(Date.now() - hoursAgo * 3600e3) } });
        return row;
    }
    /** Mark as replied, as someone looking at the chat's latest message. */
    const markReplied = async (id: string, chat = '') => admin(chat + '/' + id + '/replied', json({ replied: true, seen: (await (await admin(chat + '/' + id)).json()).messages.at(-1).id }));
    const page = async (id: string) => (await admin('/' + id)).json();
    const inboxRow = async (id: string, filter = 'all') => (await (await admin('/inbox?filter=' + filter)).json()).chats.find((c: { id: string }) => c.id === id);
    const listRow = async (id: string, filter = 'all') => (await (await admin('/?filter=' + filter)).json()).applications.find((a: { id: string }) => a.id === id);

    it('marks a chat as replied: out of Needs reply, still under All, back when they write or on Undo', async () => {
        const row = await wrote('scheduled', 'Thanks, I booked it!');
        expect(await inboxRow(row.id, 'reply')).toMatchObject({ needsReply: true, replied: false });
        const before = (await (await admin('/inbox')).json()).counts.reply;
        expect((await admin('/' + row.id + '/replied', json({}))).status).toBe(400);
        expect((await admin('/' + row.id + '/replied', json({ replied: true }))).status).toBe(400);
        expect(await (await markReplied(row.id)).json()).toEqual({ replied: true });
        expect(sent).toEqual([]);
        expect(await inboxRow(row.id, 'reply')).toBeUndefined();
        expect((await (await admin('/inbox')).json()).counts.reply).toBe(before - 1);
        expect(await inboxRow(row.id)).toMatchObject({ needsReply: false, replied: true });
        expect(await listRow(row.id)).toMatchObject({ needsReply: false, replied: true });
        expect(await page(row.id)).toMatchObject({ needsReply: false, replied: { by: '', at: expect.any(String) } });
        // Undo.
        expect((await admin('/' + row.id + '/replied', json({ replied: false }))).status).toBe(200);
        expect(await page(row.id)).toMatchObject({ needsReply: true, replied: null });
        // One arrived since the page loaded: it hasn't been read, so nothing is marked.
        const [seen] = (await page(row.id)).messages.slice(-1);
        await whatsapp('Wait, can I move it?', row.waId!);
        expect((await admin('/' + row.id + '/replied', json({ replied: true, seen: seen.id }))).status).toBe(409);
        expect(await inboxRow(row.id, 'reply')).toMatchObject({ needsReply: true });
        // They write again: it needs a reply again.
        await markReplied(row.id);
        await whatsapp('One more thing', row.waId!);
        expect(await inboxRow(row.id, 'reply')).toMatchObject({ needsReply: true });
        // Once we've replied there's nothing to mark.
        await admin('/' + row.id + '/reply', json({ text: 'Sure!' }));
        expect((await markReplied(row.id)).status).toBe(409);
        expect(await page(row.id)).toMatchObject({ needsReply: false, replied: null });
        expect((await admin('/nope/replied', json({ replied: true, seen: 'x' }))).status).toBe(404);

        // An enquiry the same way, and one Buildy has needs no reply from the team.
        await whatsapp('Do you have an office?', '50379991201');
        const chat = await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379991201' } });
        expect((await markReplied(chat.id, '/chats')).status).toBe(200);
        expect(await inboxRow(chat.id, 'reply')).toBeUndefined();
        expect(await (await admin('/chats/' + chat.id)).json()).toMatchObject({ needsReply: false, replied: { at: expect.any(String) } });
        await whatsapp('Hello?', '50379991201');
        expect(await inboxRow(chat.id, 'reply')).toMatchObject({ needsReply: true });
        await prisma.buildyChat.update({ where: { id: chat.id }, data: { withStaff: false } });
        expect((await markReplied(chat.id, '/chats')).status).toBe(409);
    });

    it('keeps a chat in Needs reply when the reply never reached them', async () => {
        const row = await wrote('scheduled', 'Can I bring a friend?');
        // WhatsApp refuses it at once.
        refuseSends = true;
        expect((await (await admin('/' + row.id + '/reply', json({ text: 'Of course.' }))).json()).delivery).toBe('failed');
        expect(await inboxRow(row.id, 'reply')).toMatchObject({ needsReply: true, undelivered: true, preview: 'Of course.' });
        expect(await listRow(row.id)).toMatchObject({ needsReply: true });
        expect(await page(row.id)).toMatchObject({ needsReply: true, replied: null });
        // The team can answer another way and mark it as replied.
        expect((await markReplied(row.id)).status).toBe(200);
        expect(await inboxRow(row.id, 'reply')).toBeUndefined();
        // Another that fails brings it back; one that goes settles it.
        await admin('/' + row.id + '/reply', json({ text: 'Yes!' }));
        expect(await page(row.id)).toMatchObject({ needsReply: true, replied: null });
        refuseSends = false;
        await admin('/' + row.id + '/reply', json({ text: 'Yes, do.' }));
        expect(await inboxRow(row.id)).toMatchObject({ needsReply: false, undelivered: false });
        // Accepted, then reported as failed a moment later.
        const last = await prisma.explorerMessage.findFirstOrThrow({ where: { applicationId: row.id, body: 'Yes, do.' } });
        await statuses([last.waMessageId!, 'failed']);
        expect(await inboxRow(row.id, 'reply')).toMatchObject({ needsReply: true, undelivered: true });

        // An enquiry the same way, whoever wrote: here Buildy has the chat.
        await whatsapp('Do you have an office?', '50379991208');
        const chat = await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379991208' } });
        await admin('/chats/' + chat.id + '/reply', json({ text: 'We do.' }));
        expect(await inboxRow(chat.id, 'reply')).toBeUndefined();
        const reply = await prisma.buildyChatMessage.findFirstOrThrow({ where: { chatId: chat.id, body: 'We do.' } });
        await statuses([reply.waMessageId!, 'failed']);
        expect(await inboxRow(chat.id, 'reply')).toMatchObject({ needsReply: true, undelivered: true });
        await prisma.buildyChat.update({ where: { id: chat.id }, data: { withStaff: false } });
        expect(await inboxRow(chat.id, 'reply')).toMatchObject({ needsReply: true });
        expect((await markReplied(chat.id, '/chats')).status).toBe(200);
        expect(await inboxRow(chat.id, 'reply')).toBeUndefined();
    });

    it('answers what the team missed when an enquiry is handed back, in one message', async () => {
        await enquiryMenu();
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { deskAI: true } });
        const max = await prisma.user.create({ data: { nostrPubkey: '7'.repeat(64), isAdmin: true, profile: { create: { name: 'Max Demo' } } } });
        const chat = await prisma.buildyChat.create({ data: { waId: '50379991202', name: 'Rachel Kim', withStaff: true, lastInboundAt: new Date(), lastMessageAt: new Date() } });
        const line = (direction: string, author: string, body: string, minutesAgo: number, sentById: string | null = null) =>
            prisma.buildyChatMessage.create({ data: { chatId: chat.id, direction, author, body, sentById, createdAt: new Date(Date.now() - minutesAgo * 60e3) } });
        await line('out', 'buildy', 'I’ve passed this to the team.', 30);
        await line('in', 'contact', 'Can I bring a friend? And is there parking?', 20);
        await line('out', 'team', 'Yes, bring them! See you Thursday.', 10, max.id);
        // It never reached them, so Buildy doesn't read it as said.
        const lost = await line('out', 'team', 'And yes, there’s parking.', 9, max.id);
        await prisma.buildyChatMessage.update({ where: { id: lost.id }, data: { delivery: 'failed' } });
        claude(handBackAnswer({ open: 'answer', about: 'parking at the event', question: 'Is there parking?', reply: 'While you were chatting with Max, you also asked about parking. Yes, it’s free: https://evil.test/x https://buildinelsalvador.com/events Is there anything else I can help you with?' }));
        expect(await (await admin('/chats/' + chat.id + '/hand-back', json({}))).json())
            .toEqual({ withStaff: false, outcome: 'answered', delivery: 'sent', about: 'parking at the event', question: 'Is there parking?' });
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ interactive: 'list', body: 'Hi Rachel, it’s Buildy again! While you were chatting with Max, you also asked about parking. Yes, it’s free: https://buildinelsalvador.com/events Is there anything else I can help you with?' });
        const asked = claudeAsked[0]!.body;
        expect(asked.messages[0].content).toContain('Them: Can I bring a friend? And is there parking?\nBIES team: Yes, bring them! See you Thursday.');
        expect(asked.messages[0].content).not.toContain('there’s parking');
        expect(asked.system.at(-1).text).toContain('writing with: Max.');
        // It greeted them already: the next answer doesn't.
        sent.length = 0;
        claude(deskAnswer({ reply: 'It starts at 6 pm.' }));
        await whatsapp('What time does it start?', '50379991202');
        expect(sent[0]!.body).toBe('It starts at 6 pm.');
    });

    it('sends nothing on hand-back when everything was answered, and says it’s back once when they next write', async () => {
        await enquiryMenu();
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { deskAI: true } });
        const chat = await prisma.buildyChat.create({ data: { waId: '50379991203', name: 'Rachel Kim', withStaff: true, lastInboundAt: new Date(), lastMessageAt: new Date(), repliedAt: new Date(), repliedById: adminId } });
        await prisma.buildyChatMessage.create({ data: { chatId: chat.id, direction: 'out', author: 'buildy', body: 'Hi!' } });
        await prisma.buildyChatMessage.create({ data: { chatId: chat.id, direction: 'in', author: 'contact', body: 'Thanks!' } });
        claude(handBackAnswer({}));
        expect(await (await admin('/chats/' + chat.id + '/hand-back', json({}))).json()).toMatchObject({ withStaff: false, outcome: 'nothing' });
        expect(claudeAsked[0]!.body.system.at(-1).text).toContain('marked their last message as dealt with');
        expect(sent).toEqual([]);
        expect(await prisma.buildyChat.findUniqueOrThrow({ where: { id: chat.id } })).toMatchObject({ withStaff: false, repliedAt: null });
        claude(deskAnswer({ reply: 'Yes, there’s free parking.' }), deskAnswer({ reply: 'At 6 pm.' }));
        await whatsapp('Is there parking?', '50379991203');
        expect(claudeAsked[1]!.body.system.at(-1).text).toContain('has just handed the chat back to you');
        expect(sent[0]!.body).toBe('Hi Applicant, it’s Buildy again! Yes, there’s free parking.');
        await whatsapp('And what time?', '50379991203');
        expect(claudeAsked[2]!.body.system.at(-1).text).not.toContain('handed the chat back');
        expect(sent[1]!.body).toBe('At 6 pm.');
    });

    it('keeps a chat with the team when Buildy can’t answer what’s open, or can’t read the chat', async () => {
        await enquiryMenu();
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { deskAI: true } });
        const chat = await prisma.buildyChat.create({ data: { waId: '50379991204', name: 'Rachel Kim', withStaff: true, lastInboundAt: new Date(), lastMessageAt: new Date() } });
        await prisma.buildyChatMessage.create({ data: { chatId: chat.id, direction: 'in', author: 'contact', body: 'Can I get a refund?' } });
        claude(handBackAnswer({ open: 'team', about: 'a refund', question: 'Can I get a refund?' }));
        expect(await (await admin('/chats/' + chat.id + '/hand-back', json({}))).json()).toMatchObject({ withStaff: true, outcome: 'cannot', question: 'Can I get a refund?' });
        // Claude doesn't answer: an error, and nothing changes.
        const failed = await admin('/chats/' + chat.id + '/hand-back', json({}));
        expect(failed.status).toBe(503);
        expect(await failed.json()).toEqual({ error: 'claude_unavailable' });
        expect(sent).toEqual([]);
        expect(await inboxRow(chat.id, 'reply')).toMatchObject({ withStaff: true, needsReply: true });
        // After 24 hours nothing can go: it answers when they next write, without asking Claude now.
        await prisma.buildyChat.update({ where: { id: chat.id }, data: { lastInboundAt: new Date(Date.now() - 30 * 3600e3) } });
        const asked = claudeAsked.length;
        expect(await (await admin('/chats/' + chat.id + '/hand-back', json({}))).json()).toMatchObject({ withStaff: false, outcome: 'late' });
        expect(claudeAsked).toHaveLength(asked);
    });

    it('hands an unfinished interview back the same way, with its question again', async () => {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { interviewAI: true } });
        const { code } = await (await apply({ name: 'Ines Mora', email: 'ines@example.test', phone: '+503 7000 7575' })).json();
        await whatsapp(code, '50370007575');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        await admin('/' + row.id + '/reply', json({ text: 'Hi Ines, saying hello!' }));
        await whatsapp('Hello! Do members get discounts?', '50370007575');
        sent.length = 0;
        claude(handBackAnswer({ open: 'answer', language: 'es', about: 'discounts', question: '¿Hay descuentos?', reply: 'Mientras hablaba con nuestro equipo, también preguntó por los descuentos. Sí, los hay. ¿Vive en El Salvador?' }));
        expect(await (await admin('/' + row.id + '/hand-back', json({}))).json()).toMatchObject({ withStaff: false, outcome: 'answered', delivery: 'sent' });
        expect(claudeAsked[0]!.body.system.at(-1).text).toMatch(/The question you had asked: “Tell me a bit about yourself/);
        expect(sent).toEqual([expect.objectContaining({ body: '¡Hola, Ines! Soy Buildy otra vez. Mientras hablaba con nuestro equipo, también preguntó por los descuentos. Sí, los hay. ¿Vive en El Salvador?' })]);
        // The question in it is the one Buildy waits on now; the next turn doesn't greet.
        expect(JSON.parse((await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).interview).lastPrompt).toBe('¿Vive en El Salvador?');
        sent.length = 0;
        claude(interviewAnswer({ reply: '¡Qué bien! ¿En qué trabaja?', language: 'es' }));
        await whatsapp('Sí, en Santa Tecla', '50370007575');
        expect(sent[0]!.body).toBe('¡Qué bien! ¿En qué trabaja?');
        // Handed back with nothing open: the next reply greets, in their language.
        await admin('/' + row.id + '/take-over', json({}));
        claude(handBackAnswer({ language: 'es' }), interviewAnswer({ reply: 'Suena interesante. ¿A quién le gustaría conocer?', language: 'es' }));
        expect(await (await admin('/' + row.id + '/hand-back', json({}))).json()).toMatchObject({ outcome: 'nothing' });
        sent.length = 0;
        await whatsapp('Soy arquitecta', '50370007575');
        expect(sent[0]!.body).toBe('¡Hola, Ines! Soy Buildy otra vez. Suena interesante. ¿A quién le gustaría conocer?');
    });

    it('doesn’t follow up on its own once someone on the team has written to them', async () => {
        const { code } = await (await apply({ name: 'Nora Nudge', email: 'nora@example.test', phone: '+503 7000 7676' })).json();
        await whatsapp(code, '50370007676');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        const at = new Date(Date.UTC(2027, 1, 1, 16)); // 10:00 in El Salvador
        const quiet = () => prisma.explorerApplication.update({ where: { code }, data: { status: 'interview', withStaff: false, lastInboundAt: at, remindedAt: null } });
        await admin('/' + row.id + '/reply', json({ text: 'Hi Nora, Leo here.' }));
        await admin('/' + row.id + '/hand-back', json({}));
        await quiet();
        await prisma.explorerMessage.updateMany({ where: { applicationId: row.id }, data: { createdAt: at } });
        sent.length = 0;
        expect(await sendDueFollowUps(new Date(at.getTime() + 3 * 3600e3))).toBe(0);
        // Only Buildy has written: it does.
        await prisma.explorerApplication.update({ where: { code }, data: { teamSpokeAt: null } });
        expect(await sendDueFollowUps(new Date(at.getTime() + 3 * 3600e3))).toBe(1);
        // A reply from the phone counts too.
        await echo('wamid.echo-nora', '50370007676', 'Hi Nora, calling you now', 60);
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { code } })).teamSpokeAt).toEqual(expect.any(Date));
    });

    it('reminds someone sent the call link to book: any words inside 24 hours, the approved ones after', async () => {
        const row = await wrote('scheduled', 'Great, thanks!', 1, { decidedAt: new Date() });
        const link = 'https://calendly.com/buildinelsalvador/bies-membership-interview';
        const text = 'Hi Tess! Just following up on your Explorer application with Build in El Salvador. We noticed you haven’t scheduled your introductory call yet, and we’d love to connect.\n\n'
            + 'You can book a time here:\n' + link + '\n\nIf none of the available times work for you, just reply here and we’ll find a time that does.\n\nLooking forward to getting to know you!';
        const detail = await page(row.id);
        expect(detail).toMatchObject({ canRemindCall: true, callReminder: { count: 0, at: null, language: 'en', link, en: text, es: expect.stringMatching(/^¡Hola, Tess! /) } });
        expect(await listRow(row.id)).toMatchObject({ canRemindCall: true });
        expect(await inboxRow(row.id)).toMatchObject({ canRemindCall: true, needsReply: true });
        expect((await admin('/' + row.id + '/remind-call', json({}))).status).toBe(400);
        expect(await (await admin('/' + row.id + '/remind-call', json({ language: 'en', text: 'Hi Tess, still up for a call?' }))).json()).toEqual({ delivery: 'sent', error: '', template: false });
        expect(sent.at(-1)).toMatchObject({ type: 'text', body: 'Hi Tess, still up for a call?' });
        // It's a reply: out of Needs reply, and counted.
        expect(await page(row.id)).toMatchObject({ needsReply: false, callReminder: { count: 1, at: expect.any(String) } });
        await admin('/' + row.id + '/remind-call', json({ language: 'es' }));
        expect(sent.at(-1)!.body).toMatch(/Vimos que aún no ha reservado su llamada/);

        // After 24 hours: no template yet, then the approved one, which can't be edited.
        await prisma.explorerApplication.update({ where: { id: row.id }, data: { lastInboundAt: new Date(Date.now() - 30 * 3600e3) } });
        sent.length = 0;
        const none = await admin('/' + row.id + '/remind-call', json({ language: 'en' }));
        expect([none.status, await none.json()]).toEqual([422, { error: 'no_template' }]);
        process.env.WHATSAPP_TEMPLATE_CALL_REMINDER = 'explorer_call_reminder';
        try {
            const edited = await admin('/' + row.id + '/remind-call', json({ language: 'en', text: 'My own words' }));
            expect([edited.status, await edited.json()]).toEqual([409, { error: 'window_closed' }]);
            expect(await (await admin('/' + row.id + '/remind-call', json({ language: 'en' }))).json()).toMatchObject({ delivery: 'sent', template: true });
        } finally { delete process.env.WHATSAPP_TEMPLATE_CALL_REMINDER; }
        expect(sent).toEqual([expect.objectContaining({ type: 'template', template: 'explorer_call_reminder', params: ['Tess', link] })]);
        expect((await page(row.id)).messages.at(-1)).toMatchObject({ author: 'team', body: text });
        expect((await page(row.id)).callReminder.count).toBe(3);

        // Booked (unless it's canceled), or already talked: nothing to remind them of.
        await prisma.explorerApplication.update({ where: { id: row.id }, data: { lastInboundAt: new Date(), callInvitee: 'i1', callStartAt: new Date(Date.now() + 864e5) } });
        expect((await admin('/' + row.id + '/remind-call', json({ language: 'en' }))).status).toBe(409);
        expect((await page(row.id)).canRemindCall).toBe(false);
        await prisma.explorerApplication.update({ where: { id: row.id }, data: { callCanceledAt: new Date() } });
        expect((await page(row.id)).canRemindCall).toBe(true);
        const other = await wrote('review', 'Hi');
        expect((await admin('/' + other.id + '/remind-call', json({ language: 'en' }))).status).toBe(409);
    });

    it('says "Not yet" at review: their own tag, a message, and every admin reminded on the day', async () => {
        const row = await wrote('review', 'I move in March', 1, { buildyCall: 'decline' });
        const on = svDay(new Date(Date.now() + 90 * 864e5));
        const message = 'Hi Tess, thanks for telling us about yourself! Message us once you’re settled. 🇸🇻';
        expect(await (await admin('/' + row.id + '/not-yet', json({ code: 'not_fit', quiet: true }))).json()).toEqual({ error: 'Pick a reason from the list.' });
        expect(await (await admin('/' + row.id + '/not-yet', json({ code: 'other', quiet: true }))).json()).toEqual({ error: 'Say why in the note.' });
        expect((await admin('/' + row.id + '/not-yet', json({ code: 'moving_later' }))).status).toBe(400);
        expect(await (await admin('/' + row.id + '/not-yet', json({ code: 'moving_later', message, followUp: { on } }))).json()).toEqual({ delivery: 'sent', error: '' });
        expect(sent).toEqual([expect.objectContaining({ body: message })]);
        expect(await page(row.id)).toMatchObject({ status: 'not_yet', declineCode: 'moving_later', decidedBy: adminId, afterCallAt: null, buildy: { agreed: true }, crm: { followUp: { on, note: 'Moving to El Salvador later' } } });
        const person = await prisma.crmPerson.findUniqueOrThrow({ where: { explorerApplicationId: row.id } });
        const admins = await prisma.user.count({ where: { isAdmin: true, isBanned: false, deletedAt: null } });
        expect(JSON.parse(person.followUpTo)).toHaveLength(admins);
        await syncCrm(true);
        expect((await prisma.crmPerson.findUniqueOrThrow({ where: { id: person.id } })).stage).toBe('not_yet');
        expect(await listRow(row.id, 'decided')).toMatchObject({ status: 'not_yet', declineCode: 'moving_later' });
        expect((await admin('/' + row.id + '/not-yet', json({ code: 'moving_later', quiet: true }))).status).toBe(409);
        // An app from before "Not yet" sees them as declined, as they were.
        expect(await (await admin('/' + row.id, {}, 'luma health')).json()).toMatchObject({ status: 'declined' });
    });

    it('says "Not yet" after the call, and holds the message when they last wrote over 24 hours ago', async () => {
        const row = await waiting('scheduled', 30);
        expect(await (await admin('/' + row.id + '/not-yet', json({ code: 'event_first', message: 'See you at an event!', note: 'Lovely call' }))).json()).toEqual({ delivery: 'held', error: '' });
        expect(sent).toEqual([]);
        expect(await page(row.id)).toMatchObject({ status: 'not_yet', declineReason: 'Lovely call', afterCallAt: expect.any(String) });
        // Ready after all: approved, and that message never goes.
        expect((await admin('/' + row.id + '/invite', json({ quiet: true, from: 'declined' }))).status).toBe(409);
        expect((await admin('/' + row.id + '/invite', json({ quiet: true, from: 'not_yet' }))).status).toBe(200);
        expect(await page(row.id)).toMatchObject({ status: 'approved' });
        await whatsapp('Hi!', row.waId!);
        expect(sent).toEqual([]);
    });

    it('changes the status of someone declined: Not yet, the call link again, or approved', async () => {
        const decline = async (id: string) => expect((await admin('/' + id + '/decline', json({ quiet: true, reason: 'Not a fit' }))).status).toBe(200);
        // To Not yet, only when the page knew they were declined.
        const a = await wrote('review', 'Hi');
        await decline(a.id);
        expect((await admin('/' + a.id + '/not-yet', json({ code: 'not_paying', quiet: true }))).status).toBe(409);
        expect((await admin('/' + a.id + '/not-yet', json({ code: 'not_paying', quiet: true, from: 'review' }))).status).toBe(409);
        expect((await admin('/' + a.id + '/not-yet', json({ code: 'not_paying', quiet: true, from: 'declined' }))).status).toBe(200);
        expect(await page(a.id)).toMatchObject({ status: 'not_yet', declineCode: 'not_paying', declineReason: '', afterCallAt: null });
        // And back to declined.
        expect((await admin('/' + a.id + '/decline', json({ quiet: true, from: 'not_yet' }))).status).toBe(200);
        expect(await page(a.id)).toMatchObject({ status: 'declined', declineCode: '' });

        // The call link again after an old call: a clean step 3, whose reminders and booking start over.
        const b = await waiting('scheduled', 1, { decidedAt: new Date(Date.now() - 9e8), callInvitee: 'old', callStartAt: new Date(Date.now() - 8e8), callEndAt: new Date(Date.now() - 8e8), callReminders: 2, callRemindedAt: new Date() });
        await syncCrm(true);
        const person = await prisma.crmPerson.findUniqueOrThrow({ where: { explorerApplicationId: b.id } });
        await prisma.crmCall.create({ data: { personId: person.id, transcript: 'x', status: 'done', createdAt: new Date(Date.now() - 7e8) } });
        const on = svDay(new Date(Date.now() + 30 * 864e5));
        await admin('/' + b.id + '/decline', json({ code: 'not_fit', followUp: { on } }));
        await prisma.crmPerson.update({ where: { id: person.id }, data: { stage: 'contact', stageSetById: adminId } });
        expect((await admin('/' + b.id + '/approve', json({}))).status).toBe(409);
        expect((await admin('/' + b.id + '/approve', json({ from: 'declined' }))).status).toBe(200);
        expect(sent.at(-1)!.body).toMatch(/book a short call/);
        expect(await page(b.id)).toMatchObject({ status: 'scheduled', afterCallAt: null, declineCode: '', declineReason: '', callStartAt: null, canRemindCall: true, callReminder: { count: 0, at: null }, crm: { transcriptCount: 0, followUp: null } });
        // The CRM says the same at once, over a stage set by hand.
        expect(await prisma.crmPerson.findUniqueOrThrow({ where: { id: person.id } })).toMatchObject({ stage: 'call', stageSetById: null, followUpOn: '' });
        // A decision after the second call is one after the call.
        expect((await admin('/' + b.id + '/not-yet', json({ code: 'event_first', quiet: true }))).status).toBe(200);
        expect((await admin('/' + b.id + '/decline', json({ code: 'not_fit', from: 'not_yet' }))).status).toBe(200);
        expect(await page(b.id)).toMatchObject({ status: 'declined', declineCode: 'not_fit', afterCallAt: expect.any(String) });

        // A call still ahead stays booked.
        const c = await waiting('scheduled', 1, { callInvitee: 'new', callStartAt: new Date(Date.now() + 864e5), callEndAt: new Date(Date.now() + 9e7) });
        await admin('/' + c.id + '/decline', json({ code: 'not_fit' }));
        await admin('/' + c.id + '/approve', json({ from: 'declined', quiet: true }));
        expect(await page(c.id)).toMatchObject({ status: 'scheduled', callStartAt: expect.any(String), callSince: null });

        // Straight to approved, though they were declined before any call.
        const d = await wrote('review', 'Hi');
        await decline(d.id);
        expect((await admin('/' + d.id + '/invite', json({ from: 'declined' }))).status).toBe(200);
        expect(sent.at(-1)!.body).toMatch(/^Welcome to Explorer, Tess!/);
        const approved = await page(d.id);
        expect(approved).toMatchObject({ status: 'approved', groupInvitedAt: expect.any(String) });
        // No call link ever went: the page can tell, by both decisions being this one.
        expect(approved.decidedAt).toBe(approved.afterCallAt);
    });

    it('keeps an answer that was lost in Needs reply, though Buildy’s next question got through', async () => {
        const row = await wrote('interview', 'Is there parking?', 1, { withStaff: true });
        refuseSends = true;
        await admin('/' + row.id + '/reply', json({ text: 'Yes, it’s free.' }));
        refuseSends = false;
        await prisma.explorerMessage.create({ data: { applicationId: row.id, direction: 'out', author: 'buildy', body: 'Where do you live?', delivery: 'sent' } });
        await prisma.explorerApplication.update({ where: { id: row.id }, data: { withStaff: false } });
        expect(await inboxRow(row.id, 'reply')).toMatchObject({ needsReply: true, undelivered: true, preview: 'Yes, it’s free.' });
        expect(await listRow(row.id)).toMatchObject({ needsReply: true });
        // Marked: settled for good, until they write.
        expect((await markReplied(row.id)).status).toBe(200);
        expect(await page(row.id)).toMatchObject({ needsReply: false, replied: { at: expect.any(String) } });
    });

    it('hears that a message failed even before the message is stored', async () => {
        const row = await wrote('scheduled', 'Can I bring a friend?');
        whileSending = (id) => statuses([id, 'failed']);
        await admin('/' + row.id + '/reply', json({ text: 'Of course.' }));
        expect((await page(row.id)).messages.at(-1)).toMatchObject({ body: 'Of course.', delivery: 'failed' });
        expect(await inboxRow(row.id, 'reply')).toMatchObject({ undelivered: true });
        await whatsapp('Do you have an office?', '50379991209');
        const chat = await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379991209' } });
        whileSending = (id) => statuses([id, 'failed']);
        await admin('/chats/' + chat.id + '/reply', json({ text: 'We do.' }));
        expect(await inboxRow(chat.id, 'reply')).toMatchObject({ undelivered: true });
    });

    const hours = (n: number) => new Date(Date.now() - n * 3600e3);
    /** They sent their code, and Buildy's first message `reached` them or not. */
    async function started(number: string, reached = true) {
        const { code } = await (await apply({ name: 'Lou Lost', email: number + '@example.test', phone: '+' + number })).json();
        refuseSends = !reached;
        await whatsapp(code, number);
        refuseSends = false;
        return prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
    }
    const answers = async (id: string) => JSON.parse((await prisma.explorerApplication.findUniqueOrThrow({ where: { id } })).interview).answers as string[];

    it('puts a question to them again when it never reached them, instead of reading an answer to it', async () => {
        // Buildy's first message: the same one again, with who Buildy is.
        const row = await started('50370008101', false);
        await whatsapp('Hello? Is anyone there?', row.waId!);
        expect(sent.at(-1)!.body).toMatch(/^Hi Lou! 👋 I’m Buildy/);
        expect(await answers(row.id)).toEqual([]);
        // A later question: that one again.
        refuseSends = true;
        await whatsapp('I live in Santa Ana', row.waId!);
        refuseSends = false;
        const asked = await answers(row.id);
        expect(asked).toHaveLength(1);
        const lost = (await page(row.id)).messages.at(-1);
        expect(lost).toMatchObject({ author: 'buildy', delivery: 'failed' });
        await whatsapp('Hi, did you get that?', row.waId!);
        expect(sent.at(-1)!.body).toMatch(/^Hi Lou, it’s Buildy again! .*\?$/s);
        expect(lost.body).toContain(sent.at(-1)!.body!.split('again! ')[1]);
        expect(await answers(row.id)).toEqual(asked);
        // It got there this time, so what they write next is an answer.
        await whatsapp('I run a bakery and teach people to bake', row.waId!);
        expect(await answers(row.id)).toHaveLength(2);
    });

    it('doesn’t ask again when they want a person, Spanish, or to stop', async () => {
        for (const [i, text, reason] of [[2, 'Can I talk to a person please?', /asked to talk to a person/], [3, 'Hola, ¿podemos hablar en español por favor?', /Spanish/], [4, 'Please stop messaging me', /asked to stop/]] as const) {
            const row = await started('5037000810' + i, false);
            await whatsapp(text, row.waId!);
            expect(await page(row.id)).toMatchObject({ status: 'review', reviewReason: expect.stringMatching(reason) });
        }
    });

    it('leaves a lost question to Claude, who reads only what reached them', async () => {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { interviewAI: true } });
        const row = await started('50370008105', false);
        claude();
        // Nothing of Buildy's got there: its first message again, without asking Claude.
        await whatsapp('Hello?', row.waId!);
        expect(claudeAsked).toHaveLength(0);
        expect(sent.at(-1)!.body).toMatch(/^Hi Lou! 👋 I’m Buildy/);
        refuseSends = true;
        claude(interviewAnswer({ reply: 'What do you do there?' }));
        await whatsapp('I live in Santa Ana', row.waId!);
        refuseSends = false;
        claude(interviewAnswer({ reply: 'I’m here! What do you do there?' }));
        await whatsapp('Hello?', row.waId!);
        expect(claudeAsked).toHaveLength(2);
        expect(sent.at(-1)!.body).toBe('I’m here! What do you do there?');
    });

    it('counts the 24 hours from their latest message when WhatsApp hands over an old one late', async () => {
        const row = await waiting('review', 30);
        expect((await (await admin('/' + row.id + '/decline', json({ message: 'Hi Tess, not this time.', from: 'review' }))).json()).delivery).toBe('held');
        sent.length = 0;
        await whatsapp('Sent yesterday', row.waId!, undefined, 300, undefined, hours(26));
        expect(sent).toEqual([]);
        await whatsapp('Any news?', row.waId!);
        expect(sent.map(m => m.body)).toEqual(['Hi Tess, not this time.']);
        const latest = (await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).lastInboundAt;
        await whatsapp('Sent this morning', row.waId!, undefined, 300, undefined, hours(25));
        expect((await prisma.explorerApplication.findUniqueOrThrow({ where: { id: row.id } })).lastInboundAt).toEqual(latest);
        expect(await page(row.id)).toMatchObject({ windowOpen: true });
        // An enquiry the same way.
        await whatsapp('Do you have an office?', '50379991301');
        await whatsapp('Sent on Monday', '50379991301', undefined, 300, undefined, hours(40));
        const chat = await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379991301' } });
        expect((await admin('/chats/' + chat.id + '/reply', json({ text: 'We do.' }))).status).toBe(200);
    });

    it('sends nothing free-form when the 24 hours run out while it waits its turn', async () => {
        await whatsapp('Do you have an office?', '50379991302');
        const chat = await prisma.buildyChat.findFirstOrThrow({ where: { waId: '50379991302' } });
        const row = await started('50370008106');
        sent.length = 0;
        /** `act`, asked for while something else has the person's turn, and the 24 hours over by the time its own comes. */
        async function late(key: string, close: () => Promise<unknown>, act: () => Promise<Response>) {
            let asked!: Promise<Response>;
            await inTurn(key, async () => { asked = act(); await new Promise((resolve) => setTimeout(resolve, 250)); await close(); });
            return (await asked).status;
        }
        expect(await late('50379991302', () => prisma.buildyChat.update({ where: { id: chat.id }, data: { lastInboundAt: hours(24) } }), () => admin('/chats/' + chat.id + '/reply', json({ text: 'We do.' })))).toBe(409);
        expect(await late(row.waId!, () => prisma.explorerApplication.update({ where: { id: row.id }, data: { lastInboundAt: hours(24) } }), () => admin('/' + row.id + '/remind', json({ text: 'Still there?' })))).toBe(200);
        // A reminder goes as the approved template by then.
        expect(sent.map(m => m.type)).toEqual(['template']);
    });

    it('keeps a chat in Needs reply when only the phone answered by itself, or they asked for a person', async () => {
        const needs = async (id: string) => [(await page(id)).needsReply, (await listRow(id)).needsReply, (await inboxRow(id)).needsReply];
        const row = await waiting('scheduled', 5);
        await whatsapp('Can I bring a friend?', row.waId!);
        const seen = (await listRow(row.id)).lastId;
        await echo('wamid.auto-away1', row.waId!, 'We’re away until Monday.', 2);
        expect((await page(row.id)).messages.at(-1)).toMatchObject({ author: 'auto' });
        expect(await needs(row.id)).toEqual([true, true, true]);
        expect(await inboxRow(row.id)).toMatchObject({ preview: 'Can I bring a friend?' });
        // Marked by someone whose list was from before the automatic one, and by someone who saw it.
        expect((await admin('/' + row.id + '/replied', json({ replied: true, seen }))).status).toBe(200);
        expect(await needs(row.id)).toEqual([false, false, false]);
        await admin('/' + row.id + '/replied', json({ replied: false }));
        expect((await markReplied(row.id)).status).toBe(200);

        // Buildy saying a person will pick it up isn't the person.
        const asked = await started('50370008107');
        await whatsapp('Can I talk to a person please?', asked.waId!);
        expect(await needs(asked.id)).toEqual([true, true, true]);
        await admin('/' + asked.id + '/reply', json({ text: 'Hi Lou, Nora here.' }));
        expect(await needs(asked.id)).toEqual([false, false, false]);

        // Buildy's question still counts as unanswered after an automatic message.
        const stalled = await started('50370008108');
        await echo('wamid.auto-away2', stalled.waId!, 'We’re away until Monday.', 2);
        expect(await page(stalled.id)).toMatchObject({ status: 'interview', owesReply: true });
        expect(await listRow(stalled.id)).toMatchObject({ owesReply: true });
    });

    it('says when the call link hasn’t reached them', async () => {
        const pending = async (id: string) => [(await page(id)).linkPending, (await listRow(id)).linkPending, (await inboxRow(id))?.linkPending];
        const held = await wrote('review', 'Hi', 30);
        await admin('/' + held.id + '/approve', json({ from: 'review' }));
        expect(await pending(held.id)).toEqual(['held', 'held', 'held']);
        await whatsapp('Hello?', held.waId!);
        expect(await pending(held.id)).toEqual(['', '', '']);

        const failed = await wrote('review', 'Hi');
        refuseSends = true;
        await admin('/' + failed.id + '/approve', json({ from: 'review' }));
        refuseSends = false;
        expect(await pending(failed.id)).toEqual(['failed', 'failed', 'failed']);
        // The team's own message without the link doesn't change that; a reminder with it does.
        await admin('/' + failed.id + '/reply', json({ text: 'One moment!' }));
        expect(await pending(failed.id)).toEqual(['failed', 'failed', 'failed']);
        expect((await admin('/' + failed.id + '/remind-call', json({ language: 'en', seen: 0 }))).status).toBe(200);
        expect(await pending(failed.id)).toEqual(['', '', '']);

        // Sent from the phone: nothing of ours is waiting.
        const quiet = await wrote('review', 'Hi');
        await admin('/' + quiet.id + '/approve', json({ quiet: true, from: 'review' }));
        expect(await pending(quiet.id)).toEqual(['', '', '']);
    });

    it('lets the team’s decision stand when it comes while Buildy is thinking', async () => {
        await prisma.explorerSettings.update({ where: { id: 'explorer' }, data: { interviewAI: true } });
        const { code } = await (await apply({ name: 'Rae Race', email: 'rae@example.test', phone: '+503 7000 7878' })).json();
        await whatsapp(code, '50370007878');
        const row = await prisma.explorerApplication.findUniqueOrThrow({ where: { code } });
        sent.length = 0;
        claude(interviewAnswer({ reply: 'And what do you do?' }), interviewAnswer({ reply: 'And what do you do?' }));
        whileThinking = () => admin('/' + row.id + '/take-over', json({}));
        await whatsapp('I live in El Zonte', '50370007878');
        expect(await page(row.id)).toMatchObject({ status: 'interview', withStaff: true, needsReply: true });
        await prisma.explorerApplication.update({ where: { code }, data: { withStaff: false } });
        whileThinking = async () => { await admin('/' + row.id + '/take-over', json({})); await admin('/' + row.id + '/decline', json({ quiet: true, from: 'interview' })); };
        await whatsapp('I make furniture', '50370007878');
        expect(await page(row.id)).toMatchObject({ status: 'declined' });
        expect(sent).toEqual([]);
    });

    it('takes a decision only from the status the admin was looking at', async () => {
        const row = await wrote('review', 'Hi');
        expect((await admin('/' + row.id + '/decline', json({ quiet: true, from: 'review' }))).status).toBe(200);
        for (const [route, body] of [['approve', {}], ['not-yet', { code: 'not_paying', quiet: true }], ['decline', { quiet: true }], ['invite', { quiet: true }]] as const)
            expect([route, (await admin('/' + row.id + '/' + route, json({ ...body, from: 'review' }))).status]).toEqual([route, 409]);
        // A note about them is never sent as the message.
        const other = await wrote('review', 'Hi');
        expect((await admin('/' + other.id + '/decline', json({ reason: 'Seems like a scammer', from: 'review' }))).status).toBe(400);
        const called = await wrote('scheduled', 'Hi');
        expect((await admin('/' + called.id + '/decline', json({ reason: 'Seems like a scammer', from: 'scheduled' }))).status).toBe(400);
        expect(sent).toEqual([]);
        expect(await page(called.id)).toMatchObject({ status: 'scheduled' });
        expect((await admin('/' + called.id + '/decline', json({ code: 'not_fit', quiet: true, from: 'scheduled' }))).status).toBe(200);
    });

    it('drops a changed decision’s message, and keeps the team’s own replies waiting', async () => {
        const row = await waiting('scheduled', 30);
        await admin('/' + row.id + '/reply', json({ text: 'I’ll send you the address.' }));
        await admin('/' + row.id + '/not-yet', json({ code: 'event_first', message: 'See you at an event!', from: 'scheduled' }));
        const held = () => prisma.explorerMessage.findMany({ where: { applicationId: row.id, delivery: 'held' }, orderBy: { createdAt: 'asc' } });
        const before = await held();
        expect(before.at(-1)).toMatchObject({ body: 'See you at an event!', decision: true });
        expect((await admin('/' + row.id + '/invite', json({ quiet: true, from: 'not_yet' }))).status).toBe(200);
        expect((await held()).map(m => m.body)).toEqual(before.slice(0, -1).map(m => m.body));
        await whatsapp('Hi!', row.waId!);
        expect(sent.map(m => m.body)).not.toContain('See you at an event!');
    });

    it('sends one reminder to book when two admins press it together, and none once there was a call', async () => {
        const row = await wrote('scheduled', 'Thanks!', 1, { decidedAt: new Date() });
        const press = () => admin('/' + row.id + '/remind-call', json({ language: 'en', seen: 0 }));
        expect((await Promise.all([press(), press()])).map(r => r.status).sort()).toEqual([200, 409]);
        expect(sent).toHaveLength(1);
        // One that didn't go doesn't count.
        refuseSends = true;
        expect(await (await admin('/' + row.id + '/remind-call', json({ language: 'en', seen: 1 }))).json()).toMatchObject({ delivery: 'failed' });
        refuseSends = false;
        expect((await page(row.id)).callReminder.count).toBe(1);
        // Buildy hasn't read the call yet, or couldn't: they still had it.
        await syncCrm(true);
        const person = await prisma.crmPerson.findUniqueOrThrow({ where: { explorerApplicationId: row.id } });
        await prisma.crmCall.create({ data: { personId: person.id, transcript: 'x', status: 'failed' } });
        expect(await page(row.id)).toMatchObject({ canRemindCall: false });
        expect(await listRow(row.id)).toMatchObject({ canRemindCall: false });
        expect(await inboxRow(row.id)).toMatchObject({ canRemindCall: false });
        expect((await admin('/' + row.id + '/remind-call', json({ language: 'en', seen: 1 }))).status).toBe(409);
    });

    it('sends an answer to whoever wrote the message it answers, though someone else wrote since', async () => {
        const me = adminId;
        const person = (key: string, name: string) => prisma.user.create({ data: { nostrPubkey: key.repeat(64), isAdmin: true, profile: { create: { name } } } });
        const [ana, ben] = [await person('4', 'Ana Demo'), await person('3', 'Ben Demo')];
        const as = async <T>(who: string, task: () => Promise<T>) => { adminId = who; try { return await task(); } finally { adminId = me; } };
        const row = await wrote('review', 'Hi');
        await as(ana.id, () => admin('/' + row.id + '/alert', json({ to: [me, ben.id], note: 'Is he a fit?' })));
        const asked = (await page(row.id)).actions[0].mine;
        await prisma.staffAlert.create({ data: { threadId: asked, applicationId: row.id, byId: ben.id, note: 'I think so', createdAt: new Date(Date.now() + 1000), to: { create: [{ userId: me }] } } });
        expect((await admin('/team-actions/' + asked + '/reply', json({ note: 'Yes' }))).status).toBe(200);
        const [thread] = (await page(row.id)).actions;
        expect(thread.items.find((i: { note: string }) => i.note === 'Yes').to).toEqual([{ name: 'Ana Demo', me: false }]);
        // Ben's is still to be read.
        expect(thread.mine).toBe(thread.items.find((i: { note: string }) => i.note === 'I think so').id);
        await prisma.user.update({ where: { id: ben.id }, data: { isAdmin: false } });
        const gone = await admin('/team-actions/' + thread.mine + '/reply', json({ note: 'Thanks' }));
        expect([gone.status, await gone.json()]).toEqual([400, { error: 'no_admin' }]);
    });

    it('hides the team’s notifications from someone who isn’t an admin any more', async () => {
        const user = await prisma.user.create({ data: { nostrPubkey: '5'.repeat(64), isAdmin: true } });
        const row = await wrote('review', 'Hi');
        await admin('/' + row.id + '/alert', json({ to: [user.id], note: 'Is he a fit?' }));
        await prisma.notification.create({ data: { userId: user.id, type: 'SYSTEM', title: 'Welcome', body: 'x', data: '{}' } });
        const titles = async () => (await prisma.notification.findMany({ where: { userId: user.id, ...(await notFromHiddenMembers(user.id)) } })).map(n => n.title);
        expect(await titles()).toHaveLength(2);
        await prisma.user.update({ where: { id: user.id }, data: { isAdmin: false } });
        expect(await titles()).toEqual(['Welcome']);
    });

    it('keeps alerts and their answers as team actions, with a bell only for whoever is asked', async () => {
        const me = adminId;
        const milo = await prisma.user.create({ data: { nostrPubkey: '6'.repeat(64), isAdmin: true, profile: { create: { name: 'Milo Demo' } } } });
        const row = await wrote('review', 'Hi');
        const as = async <T>(who: string, task: () => Promise<T>) => { adminId = who; try { return await task(); } finally { adminId = me; } };
        const bells = async (who: string) => as(who, async () => {
            const [list, inbox] = [await (await admin('/?filter=review')).json(), await (await admin('/inbox')).json()];
            const find = (rows: { id: string; bell: string | null }[]) => rows.find(r => r.id === row.id)!.bell;
            return { list: find(list.applications), inbox: find(inbox.chats), dots: [list.bells.review, list.bells.scheduled, inbox.bells.reply] };
        });
        expect((await admin('/' + row.id + '/alert', json({ to: [milo.id], note: 'Is he a fit?' }))).status).toBe(200);
        expect(await bells(milo.id)).toEqual({ list: '', inbox: '', dots: [true, false, true] });
        expect((await bells(me)).list).toBeNull();
        const mine = (await page(row.id)).actions;
        expect(mine).toEqual([expect.objectContaining({ mine: null, waiting: [{ name: 'Milo Demo', me: false }], done: null, replyTo: [{ name: 'Milo Demo', me: false }] })]);
        const his = await as(milo.id, async () => (await page(row.id)).actions[0]);
        expect(his).toMatchObject({ mine: his.items[0].id, waiting: [{ name: 'Milo Demo', me: true }], replyTo: [{ name: '', me: false }] });
        // Someone who wasn't asked can't mark it as done.
        expect((await admin('/team-actions/' + his.mine + '/done', json({ done: true }))).status).toBe(404);

        // The tick, and Undo.
        await as(milo.id, async () => {
            expect((await admin('/team-actions/' + his.mine + '/done', json({ done: true }))).status).toBe(200);
            expect((await page(row.id)).actions[0]).toMatchObject({ mine: null, waiting: [], done: { by: { name: 'Milo Demo', me: true }, at: expect.any(String) } });
        });
        expect((await bells(milo.id)).list).toBeNull();
        await as(milo.id, () => admin('/team-actions/' + his.mine + '/done', json({ done: false })));
        expect((await bells(milo.id)).list).toBe('');

        // A reply clears his and rings mine.
        await as(milo.id, async () => {
            expect((await admin('/team-actions/' + his.mine + '/reply', json({ note: '' }))).status).toBe(400);
            expect((await admin('/team-actions/' + his.mine + '/reply', json({ note: 'Yes, approve him' }))).status).toBe(200);
        });
        expect((await bells(milo.id)).list).toBeNull();
        expect((await bells(me)).list).toBe('Milo Demo');
        const note = await prisma.notification.findFirstOrThrow({ where: { userId: me, title: 'Milo Demo replied about ' + row.name } });
        expect(note.body).toBe('“Yes, approve him”');
        const [thread] = (await page(row.id)).actions;
        expect(thread.items.map((i: { note: string }) => i.note)).toEqual(['Is he a fit?', 'Yes, approve him']);
        expect(thread.mine).toBe(thread.items[1].id);
        expect(thread.replyTo).toEqual([{ name: 'Milo Demo', me: false }]);
        // Older apps still get the flat list.
        expect((await page(row.id)).alerts).toHaveLength(2);
        // Deleting the application takes them with it.
        await admin('/' + row.id, { method: 'DELETE' });
        expect(await prisma.staffAlert.count({ where: { applicationId: row.id } })).toBe(0);
        expect(await prisma.staffAlertTo.count({ where: { alertId: thread.mine } })).toBe(0);
    });
});
