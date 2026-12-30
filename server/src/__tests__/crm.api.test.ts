/**
 * Staff → CRM (beta) end to end, against a real SQLite database built from the
 * repo's migrations: Explorer applicants and the website's paid-plan
 * applicants arrive by themselves, Buildy (a stand-in for Claude) writes the
 * profile and reads uploaded calls, and email updates follow the newest act.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-crm-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = `file:${dir}/test.db`;
    process.env.BUILDY_SITE_URL = 'https://site.test';
    return { dir };
});

import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import http from 'http';
import express from 'express';
import prisma from '../lib/prisma';
import crmAdmin from '../routes/crmAdmin';
import { crmSettled, syncExplorer, syncWebsite, profileDuePeople, readCall, deleteOldCrmPeople, cleanTranscript, sendDueFollowUps, svDay } from '../services/crm.service';
import { resetClaudeLimits, forgetKnowledge } from '../services/buildyClaude';

const realFetch = globalThis.fetch;
const claudeAnswers: unknown[] = [];
const claudeAsked: { system: string; text: string }[] = [];
let websiteItems: Record<string, unknown>[] = [];
let websiteAuth = '';
let base = '';
let server: http.Server;
let adminId = '';

beforeAll(async () => {
    fs.mkdirSync(env.dir, { recursive: true });
    execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
    adminId = (await prisma.user.create({ data: { nostrPubkey: 'a'.repeat(64), isAdmin: true, profile: { create: { name: 'Staff Test' } } } })).id;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
        const u = String(url);
        if (u === 'https://site.test/llms-full.txt') return new Response('# BIES: test profile\nA network for builders in El Salvador.', { status: 200 });
        if (u === 'https://site.test/api/events') return new Response(JSON.stringify({ upcoming: [] }), { status: 200 });
        if (u.startsWith('https://site.test/api/admin/membership-applications?')) {
            websiteAuth = new Headers(init?.headers).get('authorization') || '';
            if (websiteAuth !== 'Bearer ' + 'r'.repeat(40)) return new Response('{"error":"unauthorized"}', { status: 401 });  // the website's reviewer key
            const before = Number(new URL(u).searchParams.get('before'));
            const rest = websiteItems.filter(i => (i.seq as number) < before).sort((a, b) => (b.seq as number) - (a.seq as number));
            const page = rest.slice(0, 2);
            return new Response(JSON.stringify({ items: page, next: rest.length > 2 ? page[1]!.seq : null }), { status: 200 });
        }
        if (u.startsWith('https://api.anthropic.com/v1/messages')) {
            const body = JSON.parse(String(init?.body));
            claudeAsked.push({ system: body.system.map((b: { text: string }) => b.text).join('\n'), text: body.messages.map((m: { content: string }) => m.content).join('\n') });
            const json = { 'Content-Type': 'application/json' };
            if (!claudeAnswers.length) return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'no answer queued' } }), { status: 400, headers: json });
            return new Response(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
                content: [{ type: 'text', text: JSON.stringify(claudeAnswers.shift()) }],
                usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }), { status: 200, headers: json });
        }
        return realFetch(url, init);
    }) as typeof fetch;
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/admin/crm', (req, _res, next) => { req.user = { id: adminId } as typeof req.user; next(); }, crmAdmin);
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

beforeEach(async () => {
    await crmSettled();
    await prisma.crmSkip.deleteMany();
    await prisma.crmPerson.deleteMany();
    await prisma.explorerApplication.deleteMany();
    websiteItems = [];
    delete process.env.MEMBERSHIP_REVIEW_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    claudeAnswers.length = 0; claudeAsked.length = 0;
    resetClaudeLimits(); forgetKnowledge();
});

const claude = (...answers: unknown[]) => { process.env.ANTHROPIC_API_KEY = 'test-anthropic-key'; claudeAnswers.push(...answers); };
const crm = (route: string, init?: RequestInit) => realFetch(base + '/api/admin/crm' + route, { ...init, headers: { 'Content-Type': 'application/json', 'X-BIES-Client': 'luma health notyet' } });
const json = async (route: string, init?: RequestInit) => (await crm(route, init)).json();

let codes = 0;
async function explorer(fields: Record<string, unknown> = {}, said: string[] = []) {
    const app = await prisma.explorerApplication.create({ data: {
        code: 'EXP-T' + String(++codes).padStart(5, '0'), name: 'Ana Rivera', email: 'ana@gmail.com', phone: '+50370001111', consentAt: new Date(),
        status: 'review', ...fields,
    } });
    for (const body of said) await prisma.explorerMessage.create({ data: { applicationId: app.id, direction: 'in', author: 'applicant', body } });
    return app;
}

const score = (n: number) => ({ score: n, why: 'Because.' });
const profileAnswer = (fields: Record<string, unknown> = {}) => ({
    summary: 'Runs a coffee roastery in Santa Ana.', work: 'Coffee roaster', venture: 'Volcán Coffee', sector: 'Coffee', location: 'lives_here', place: 'Santa Ana since 2021',
    looking_for: 'Export partners', can_offer: 'Introductions to farms', heard_from: 'A friend', knows: '', personal: [], follow_ups: [], ask_next: 'Who buys from you now?',
    scores: { builder: score(4), community: score(2), el_salvador: score(5), contributes: score(3) }, ...fields,
});
const callAnswer = (email: Record<string, string> = { answer: 'not_asked', question_quote: '', answer_quote: '' }, fields: Record<string, unknown> = {}) => ({
    summary: 'Talked about the roastery and exporting.', personal: ['Has two kids', 'Surfs at El Zonte'], follow_ups: ['Introduce to an exporter'], email_updates: email,
    next_contact: { date: '', why: '' }, ...fields,
});
/** A day `n` days from today in El Salvador, yyyy-mm-dd. */
const inDays = (n: number) => svDay(new Date(Date.now() + n * 864e5));

const TRANSCRIPT = `WEBVTT

1
00:00:01.000 --> 00:00:04.000
<v Team>Thanks for making time. Tell me about the roastery.

2
00:00:05.000 --> 00:00:09.000
<v Ana>We roast for twelve cafés in Santa Ana and want to export.

3
00:00:10.000 --> 00:00:14.000
<v Team>Would you like us to email you about upcoming events and opportunities?

4
00:00:15.000 --> 00:00:16.000
<v Ana>Yes please, that would be great.`;

describe('CRM (beta)', () => {
    it('brings Explorer applicants in once, by themselves, and follows their application', async () => {
        const app = await explorer({ status: 'interview', eventEmails: true });
        const list = await json('/');
        expect(list.people).toHaveLength(1);
        expect(list.people[0]).toMatchObject({ name: 'Ana Rivera', stage: 'interview', plan: 'Explorer', source: 'explorer', emailUpdates: true, score: null });
        await syncExplorer(true);
        expect(await prisma.crmPerson.count()).toBe(1);
        // The call link went: their stage is the call.
        await prisma.explorerApplication.update({ where: { id: app.id }, data: { status: 'scheduled' } });
        await syncExplorer(true);
        expect(await json('/' + list.people[0].id)).toMatchObject({ stage: 'call' });
        // Approved after the call: a member.
        await prisma.explorerApplication.update({ where: { id: app.id }, data: { status: 'approved', groupInvitedAt: new Date() } });
        await syncExplorer(true);
        const person = await json('/' + list.people[0].id);
        expect(person).toMatchObject({ stage: 'member', email: 'ana@gmail.com', phone: '+50370001111', explorer: { id: app.id, joined: true },
            emailUpdates: { on: true, by: 'form' } });
        // The interview ended: there's something for Buildy to read (but Claude is off).
        expect(person.profileDue).toBe(true);
        expect((await json('/?show=members')).people).toHaveLength(1);
        expect((await json('/?show=active')).people).toHaveLength(0);
    });

    it('drops someone when staff delete their Explorer application, unless the team added to them', async () => {
        const fake = await explorer({ name: 'Carlos Test', email: 'carlos@gmail.com', phone: '+50370009999' });
        const kept = await explorer();
        await syncExplorer(true);
        const keptId = (await prisma.crmPerson.findUniqueOrThrow({ where: { explorerApplicationId: kept.id } })).id;
        expect((await crm('/' + keptId, { method: 'PUT', body: JSON.stringify({ notes: 'Met at the mixer' }) })).status).toBe(200);
        await prisma.explorerApplication.deleteMany({ where: { id: { in: [fake.id, kept.id] } } });
        await syncExplorer(true);
        const left = await prisma.crmPerson.findMany();
        expect(left.map(p => p.id)).toEqual([keptId]);
        expect(left[0]!.explorerApplicationId).toBeNull();
    });

    it('reads the website’s paid-plan applications with the reviewer key, and matches an Explorer by email', async () => {
        await explorer({ status: 'approved', groupInvitedAt: new Date(), createdAt: new Date('2026-11-01T00:00:00Z') });
        const fields = (name: string, email: string, phone: string) => [
            { label: 'Name', answer: name }, { label: 'Email', answer: email }, { label: 'Phone', answer: phone },
            { label: 'What are you building?', answer: 'A roastery' }, { label: 'I agree to the rules', answer: true },
        ];
        websiteItems = [
            { seq: 1, applicationId: 'web-1', createdAt: Date.parse('2026-12-01T00:00:00Z'), status: 'interview_booked', interviewAt: Date.parse('2026-12-12T15:00:00Z'), decision: 'open',
                tier: 'Build', period: 'quarterly', amount: 15000, currency: 'USD', emailUpdates: false, termsAcceptedAt: '2026-12-01T00:00:00Z', fields: fields('Ana R.', 'ANA@gmail.com', '+503 7999 0000') },
            { seq: 2, applicationId: 'web-2', createdAt: Date.parse('2026-12-02T00:00:00Z'), status: 'applied', interviewAt: null, decision: 'open',
                tier: 'Build', period: 'monthly', amount: 5000, currency: 'USD', emailUpdates: true, termsAcceptedAt: '2026-12-02T00:00:00Z', fields: fields('Luis Paz', 'luis@gmail.com', '+50370002222') },
            { seq: 3, applicationId: 'web-3', createdAt: Date.parse('2026-12-03T00:00:00Z'), status: 'applied', interviewAt: null, decision: 'declined',
                tier: 'Build', period: 'monthly', amount: 5000, currency: 'USD', fields: fields('Spam Person', 'spam@gmail.com', '+50370003333') },
        ];
        await syncWebsite(true);
        expect(await prisma.crmPerson.count()).toBe(0);  // no key: not connected
        await syncExplorer(true);  // the worker's order: Explorer applications, then the website
        process.env.MEMBERSHIP_REVIEW_KEY = 'r'.repeat(40);
        await syncWebsite(true);
        expect(websiteAuth).toBe('Bearer ' + 'r'.repeat(40));
        const people = await prisma.crmPerson.findMany({ orderBy: { createdAt: 'asc' } });
        expect(people).toHaveLength(3);
        const ana = people.find(p => p.email === 'ana@gmail.com')!;
        // One record: the Explorer member who then applied for Build, still a member.
        expect(ana).toMatchObject({ source: 'explorer', websiteApplicationId: 'web-1', plan: 'Build', stage: 'member', emailUpdates: false, profileDue: true });
        const person = await json('/' + ana.id);
        expect(person.website).toMatchObject({ tier: 'Build', period: 'quarterly', status: 'interview_booked', interviewAt: '2026-12-12T15:00:00.000Z',
            answers: [{ label: 'What are you building?', answer: 'A roastery' }, { label: 'I agree to the rules', answer: 'Yes' }] });
        expect(people.find(p => p.email === 'luis@gmail.com')).toMatchObject({ name: 'Luis Paz', source: 'website', stage: 'applied', emailUpdates: true, emailUpdatesBy: 'form', phone: '+50370002222' });
        expect(people.find(p => p.email === 'spam@gmail.com')).toMatchObject({ stage: 'declined' });
        // Running again changes nothing; a booking moves them along.
        websiteItems[1]!.status = 'interview_booked';
        await syncWebsite(true);
        expect(await prisma.crmPerson.count()).toBe(3);
        expect((await prisma.crmPerson.findFirstOrThrow({ where: { email: 'luis@gmail.com' } })).stage).toBe('call');
        expect((await json('/')).website).toMatchObject({ connected: true, problem: '' });
        // The other way round (an applicant from the website, then their Explorer application) is one record too.
        await explorer({ name: 'Luis P', email: 'LUIS@gmail.com', phone: '+50370002222', status: 'review' });
        await syncExplorer(true);
        expect(await prisma.crmPerson.count()).toBe(3);
        expect(await prisma.crmPerson.findFirstOrThrow({ where: { email: 'luis@gmail.com' } })).toMatchObject({ source: 'website', plan: 'Explorer', stage: 'review' });
        process.env.MEMBERSHIP_REVIEW_KEY = 'x'.repeat(40);
        await syncWebsite(true);
        expect((await json('/')).website).toMatchObject({ connected: true, problem: 'key' });
    });

    it('writes the profile from the application and the interview, sums the four scores, and never sends contact details', async () => {
        await explorer({ status: 'review' }, ['I roast coffee in Santa Ana', 'I can introduce people to farms']);
        await syncExplorer(true);
        claude(profileAnswer());
        expect(await profileDuePeople()).toBe(1);
        const [p] = await prisma.crmPerson.findMany();
        const person = await json('/' + p!.id);
        expect(person.profile).toMatchObject({ venture: 'Volcán Coffee', total: (4 + 2 + 5 + 3) * 5, from: [{ kind: 'interview' }] });
        expect(person.profileDue).toBe(false);
        expect(claudeAsked[0]!.text).toContain('Applicant: I roast coffee in Santa Ana');
        expect(claudeAsked[0]!.text).not.toContain('ana@gmail.com');
        expect(claudeAsked[0]!.text).not.toContain('70001111');
        expect(claudeAsked[0]!.system).toContain('Never record health, religion');
        expect((await json('/')).people[0]).toMatchObject({ score: 70, about: 'Volcán Coffee' });
    });

    it('finishes a second profile pass when another call arrives during the first snapshot', async () => {
        await explorer({ status: 'review' }, ['I build software']);
        await syncExplorer(true);
        const person = await prisma.crmPerson.findFirstOrThrow();
        let addCall = true;
        prisma.$use(async (params, next) => {
            const rows = await next(params);
            if (addCall && params.model === 'CrmCall' && params.action === 'findMany' && params.args.where.personId === person.id) {
                addCall = false;
                const call = await prisma.crmCall.create({ data: { personId: person.id, status: 'reading', transcript: TRANSCRIPT } });
                await readCall(call.id);
            }
            return rows;
        });
        try {
            claude(callAnswer(), profileAnswer(), profileAnswer());
            expect(await profileDuePeople()).toBe(1);
            expect(addCall).toBe(false);
            expect(await profileDuePeople()).toBe(1);
            const saved = await prisma.crmPerson.findUniqueOrThrow({ where: { id: person.id } });
            expect(saved.profileDue).toBe(false);
            expect(JSON.parse(saved.profile).from).toContainEqual(expect.objectContaining({ kind: 'call' }));
        } finally {
            addCall = false;
        }
    });

    it('a profile Claude can’t write waits half an hour, and Profile again asks now', async () => {
        await explorer({ status: 'review' }, ['I build software']);
        await syncExplorer(true);
        process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';  // no answer queued: the API refuses
        expect(await profileDuePeople()).toBe(1);
        const [p] = await prisma.crmPerson.findMany();
        expect(await json('/' + p!.id)).toMatchObject({ profile: null, profileDue: true, profileProblem: 'unavailable' });
        expect(await profileDuePeople()).toBe(0);
        claude(profileAnswer());
        expect((await crm('/' + p!.id + '/profile', { method: 'POST' })).status).toBe(200);
        await crmSettled();
        expect((await json('/' + p!.id)).profile.total).toBe(70);
    });

    it('reads an uploaded call: its notes, their yes to email updates in their own words, then the profile again', async () => {
        const app = await explorer({ status: 'approved', eventEmails: false });
        claude(callAnswer({ answer: 'yes', question_quote: 'Would you like us to email you about upcoming events and opportunities?', answer_quote: 'Yes please, that would be great.' }),
            profileAnswer({ personal: ['Has two kids'] }));
        const res = await crm('/explorer/' + app.id + '/calls', { method: 'POST', body: JSON.stringify({ transcript: TRANSCRIPT, heldOn: '2026-12-08' }) });
        expect(res.status).toBe(201);
        const { personId } = await res.json();
        await crmSettled();
        const person = await json('/' + personId);
        expect(person.calls).toHaveLength(1);
        expect(person.calls[0]).toMatchObject({ status: 'done', heldOn: '2026-12-08', addedBy: 'Staff Test', reading: { personal: ['Has two kids', 'Surfs at El Zonte'] } });
        expect(person.emailUpdates).toMatchObject({ on: true, by: 'call', who: 'Staff Test' });
        expect(person.emailUpdates.note).toContain('Yes please, that would be great.');
        expect(person.profile.personal).toEqual(['Has two kids']);
        expect(person.profile.from.map((s: { kind: string }) => s.kind)).toEqual(['call']);
        // Claude read the transcript without its timings.
        expect(claudeAsked[0]!.text).toContain('Ana: We roast for twelve cafés');
        expect(claudeAsked[0]!.text).not.toContain('-->');
        const call = await json('/' + personId + '/calls/' + person.calls[0].id);
        expect(call.transcript).toContain('Team: Would you like us to email you');
    });

    it('an answer on a call counts only when the question and their words are in the transcript, and the newest act wins', async () => {
        const app = await explorer({ eventEmails: true, consentAt: new Date('2026-12-01T00:00:00Z') });
        // Claude says no, but its quote isn't in the transcript: nothing changes.
        claude(callAnswer({ answer: 'no', question_quote: 'Would you like us to email you about upcoming events and opportunities?', answer_quote: 'No thanks, not for me.' }), profileAnswer());
        const first = await (await crm('/explorer/' + app.id + '/calls', { method: 'POST', body: JSON.stringify({ transcript: TRANSCRIPT, heldOn: '2026-12-05' }) })).json();
        await crmSettled();
        expect((await json('/' + first.personId)).emailUpdates).toMatchObject({ on: true, by: 'form' });
        // Staff turn it off on the 8th; a call from the 6th uploaded afterwards can't turn it back on.
        expect((await crm('/' + first.personId + '/email-updates', { method: 'PUT', body: JSON.stringify({ on: false }) })).status).toBe(200);
        claude(callAnswer({ answer: 'yes', question_quote: 'Would you like us to email you about upcoming events and opportunities?', answer_quote: 'Yes please' }), profileAnswer());
        await crm('/' + first.personId + '/calls', { method: 'POST', body: JSON.stringify({ transcript: TRANSCRIPT, heldOn: '2026-12-06' }) });
        await crmSettled();
        expect((await json('/' + first.personId)).emailUpdates).toMatchObject({ on: false, by: 'staff', who: 'Staff Test' });
        // Turning it on by hand needs a note saying how they agreed.
        expect((await crm('/' + first.personId + '/email-updates', { method: 'PUT', body: JSON.stringify({ on: true }) })).status).toBe(400);
        expect((await crm('/' + first.personId + '/email-updates', { method: 'PUT', body: JSON.stringify({ on: true, note: 'Said yes at the mixer on 9 Dec' }) })).status).toBe(200);
        expect((await json('/' + first.personId)).emailUpdates).toMatchObject({ on: true, by: 'staff', note: 'Said yes at the mixer on 9 Dec' });
    });

    it('a call Claude can’t read says so, and Read again tries', async () => {
        const app = await explorer();
        process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';
        const { personId, id } = await (await crm('/explorer/' + app.id + '/calls', { method: 'POST', body: JSON.stringify({ transcript: TRANSCRIPT }) })).json();
        await crmSettled();
        expect((await json('/' + personId)).calls[0].status).toBe('failed');
        claude(callAnswer(), profileAnswer());
        expect((await crm('/' + personId + '/calls/' + id + '/read', { method: 'POST' })).status).toBe(200);
        await crmSettled();
        expect((await json('/' + personId)).calls[0].status).toBe('done');
        expect((await crm('/' + personId + '/calls/' + id, { method: 'DELETE' })).status).toBe(200);
        expect((await json('/' + personId)).calls).toHaveLength(0);
    });

    it('staff add people by hand, set the stage, and give it back to the applications', async () => {
        expect((await crm('/', { method: 'POST', body: JSON.stringify({ name: '' }) })).status).toBe(400);
        expect((await crm('/', { method: 'POST', body: JSON.stringify({ name: 'Marta', email: 'not-an-email' }) })).status).toBe(400);
        const { id } = await (await crm('/', { method: 'POST', body: JSON.stringify({ name: 'Marta Quintanilla', email: 'Marta@Gmail.com', phone: '+503 7000 4444', notes: 'Grandfathered member' }) })).json();
        expect(await json('/' + id)).toMatchObject({ name: 'Marta Quintanilla', email: 'marta@gmail.com', phone: '+50370004444', stage: 'contact', source: 'manual', notes: 'Grandfathered member' });
        expect((await crm('/' + id, { method: 'PUT', body: JSON.stringify({ stage: 'member' }) })).status).toBe(200);
        expect(await json('/' + id)).toMatchObject({ stage: 'member', stageSetBy: 'Staff Test' });
        expect((await crm('/' + id, { method: 'PUT', body: JSON.stringify({ stage: 'nonsense' }) })).status).toBe(400);
        // Her Explorer application arrives: matched by email, but the stage stays as staff set it until they give it back.
        await explorer({ name: 'Marta Q', email: 'marta@gmail.com', phone: '+50370004444', status: 'review' });
        await syncExplorer(true);
        expect(await prisma.crmPerson.count()).toBe(1);
        expect(await json('/' + id)).toMatchObject({ stage: 'member', name: 'Marta Quintanilla' });
        await crm('/' + id, { method: 'PUT', body: JSON.stringify({ stage: '' }) });
        expect(await json('/' + id)).toMatchObject({ stage: 'review', stageSetBy: null });
        const logged = await prisma.auditLog.findMany({ where: { resource: 'crm:' + id }, select: { action: true } });
        expect(logged.map(l => l.action)).toEqual(expect.arrayContaining(['CRM_ADD', 'CRM_STAGE']));
    });

    it('someone removed from the CRM isn’t brought back by the sync', async () => {
        const app = await explorer();
        await syncExplorer(true);
        const p = await prisma.crmPerson.findFirstOrThrow();
        expect((await crm('/' + p.id, { method: 'DELETE' })).status).toBe(200);
        await syncExplorer(true);
        expect(await prisma.crmPerson.count()).toBe(0);
        expect(await prisma.explorerApplication.findUnique({ where: { id: app.id } })).not.toBeNull();
        expect((await crm('/' + p.id)).status).toBe(404);
    });

    it('lists, searches and counts', async () => {
        await explorer({ name: 'Ana Rivera', email: 'ana@gmail.com', phone: '+50370001111', status: 'review', eventEmails: true });
        await explorer({ name: 'Bruno Díaz', email: 'bruno@gmail.com', phone: '+50370005555', status: 'declined' });
        const all = await json('/');
        expect(all.counts).toMatchObject({ all: 2, active: 1, members: 0, declined: 1, emailUpdates: 1 });
        expect(all.claude).toBe(false);
        expect((await json('/?q=bruno')).people.map((p: { name: string }) => p.name)).toEqual(['Bruno Díaz']);
        expect((await json('/?q=7000-5555')).people.map((p: { name: string }) => p.name)).toEqual(['Bruno Díaz']);
        expect((await json('/?emails=1')).people.map((p: { name: string }) => p.name)).toEqual(['Ana Rivera']);
        expect((await json('/?show=declined')).people).toHaveLength(1);
    });

    it('follow-ups: set for a day, listed soonest first, reminded once from 8:00 that day, then done', async () => {
        const other = (await prisma.user.create({ data: { nostrPubkey: 'f'.repeat(64), isAdmin: true, profile: { create: { name: 'Second Admin' } } } })).id;
        const member = (await prisma.user.create({ data: { nostrPubkey: 'e'.repeat(64), profile: { create: { name: 'Not Staff' } } } })).id;
        const { id } = await json('/', { method: 'POST', body: JSON.stringify({ name: 'Bea Test' }) });
        const { id: later } = await json('/', { method: 'POST', body: JSON.stringify({ name: 'Zed Later' }) });
        const set = (who: string, body: unknown) => crm('/' + who + '/follow-up', { method: 'PUT', body: JSON.stringify(body) });
        // Today or later, within a year, and someone on staff to remind.
        expect((await set(id, { on: inDays(-1) })).status).toBe(400);
        expect((await set(id, { on: inDays(400) })).status).toBe(400);
        expect((await set(id, { on: '2026-02-30' })).status).toBe(400);
        expect((await set(id, { on: inDays(3), to: [member] })).status).toBe(400);
        expect((await set(id, { on: inDays(3), note: 'She moves here in March and wants to come to an event first.', to: [other, member] })).status).toBe(200);
        expect((await set(later, { on: inDays(30) })).status).toBe(200);
        const person = await json('/' + id);
        expect(person.followUp).toMatchObject({ on: inDays(3), note: 'She moves here in March and wants to come to an event first.', due: false, by: 'Staff Test',
            to: [{ id: other, name: 'Second Admin' }], sentAt: null });
        // Nobody chosen: the one who set it.
        expect((await json('/' + later)).followUp.to).toEqual([{ id: adminId, name: 'Staff Test' }]);
        const list = await json('/?followups=1');
        expect(list.people.map((p: { name: string }) => p.name)).toEqual(['Bea Test', 'Zed Later']);
        expect(list.people[0]).toMatchObject({ followUpOn: inDays(3), followUpDue: false });
        expect(list.counts).toMatchObject({ followUps: 2, followUpsDue: 0 });

        // The day comes: nothing before 8:00 in El Salvador (14:00 UTC), then one notification, once.
        const day = inDays(3);
        expect(await sendDueFollowUps(new Date(day + 'T13:59:00Z'))).toBe(0);
        expect(await sendDueFollowUps(new Date(day + 'T14:00:00Z'))).toBe(1);
        expect(await sendDueFollowUps(new Date(day + 'T15:00:00Z'))).toBe(0);
        const sent = await prisma.notification.findMany({ where: { title: 'Follow-up from Buildy' } });
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ userId: other, type: 'SYSTEM', body: 'Follow up with Bea Test today.\n“She moves here in March and wants to come to an event first.”' });
        expect(JSON.parse(sent[0]!.data)).toEqual({ link: '/admin/crm/' + id });
        // Done: off the list.
        expect((await crm('/' + id + '/follow-up', { method: 'DELETE' })).status).toBe(200);
        expect((await json('/' + id)).followUp).toBeNull();
        expect((await json('/?followups=1')).people.map((p: { name: string }) => p.name)).toEqual(['Zed Later']);
        expect(await prisma.auditLog.count({ where: { resource: 'crm:' + id, action: { in: ['CRM_FOLLOW_UP', 'CRM_FOLLOW_UP_DUE', 'CRM_FOLLOW_UP_DONE'] } } })).toBe(3);
        await prisma.notification.deleteMany();
        await prisma.user.deleteMany({ where: { id: { in: [other, member] } } });
    });

    it('a follow-up that was missed still goes out, saying when it was due', async () => {
        const { id } = await json('/', { method: 'POST', body: JSON.stringify({ name: 'Missed Mia' }) });
        expect((await crm('/' + id + '/follow-up', { method: 'PUT', body: JSON.stringify({ on: inDays(0) }) })).status).toBe(200);
        await prisma.crmPerson.update({ where: { id }, data: { followUpOn: '2026-12-01' } });
        expect(await sendDueFollowUps(new Date('2026-12-03T16:00:00Z'))).toBe(1);
        expect((await prisma.notification.findFirstOrThrow({ where: { title: 'Follow-up from Buildy' } })).body).toBe('Follow up with Missed Mia (it was due 1 Dec).');
        await prisma.notification.deleteMany();
    });

    it('Declined shows why, and filters by it', async () => {
        await explorer({ name: 'Pat Paylater', status: 'declined', declineCode: 'not_paying', afterCallAt: new Date() });
        await explorer({ name: 'Eve Eventfirst', email: 'eve@gmail.com', phone: '+50370002222', status: 'declined', declineCode: 'event_first', afterCallAt: new Date() });
        await explorer({ name: 'Old Decline', email: 'old@gmail.com', phone: '+50370003333', status: 'declined', declineReason: 'Not a fit.' });
        const declined = await json('/?show=declined');
        expect(declined.counts.reasons).toEqual({ not_paying: 1, event_first: 1 });
        expect(Object.fromEntries(declined.people.map((p: { name: string; declineCode: string }) => [p.name, p.declineCode])))
            .toEqual({ 'Pat Paylater': 'not_paying', 'Eve Eventfirst': 'event_first', 'Old Decline': '' });
        expect((await json('/?show=declined&reason=event_first')).people.map((p: { name: string }) => p.name)).toEqual(['Eve Eventfirst']);
        const pat = declined.people.find((p: { name: string }) => p.name === 'Pat Paylater');
        expect((await json('/' + pat.id)).explorer.declined).toMatchObject({ code: 'not_paying' });
    });

    it('Not yet has its own filter with its reasons, apart from Declined', async () => {
        await explorer({ name: 'Mo Later', status: 'not_yet', declineCode: 'moving_later', declineReason: 'Moves in March', decidedBy: adminId, decidedAt: new Date() });
        await explorer({ name: 'Eve Eventfirst', email: 'eve@gmail.com', phone: '+50370002222', status: 'not_yet', declineCode: 'event_first', afterCallAt: new Date(), afterCallById: adminId });
        await explorer({ name: 'Dee Clined', email: 'dee@gmail.com', phone: '+50370003333', status: 'declined', declineCode: 'not_fit', afterCallAt: new Date() });
        const list = await json('/?show=not_yet');
        expect(list.counts).toMatchObject({ notYet: 2, declined: 1, active: 0, notYetReasons: { moving_later: 1, event_first: 1 }, reasons: { not_fit: 1 } });
        expect(list.people.map((p: { name: string }) => p.name).sort()).toEqual(['Eve Eventfirst', 'Mo Later']);
        expect((await json('/?show=not_yet&reason=moving_later')).people).toEqual([expect.objectContaining({ name: 'Mo Later', stage: 'not_yet', declineCode: 'moving_later' })]);
        const mo = list.people.find((p: { name: string }) => p.name === 'Mo Later');
        expect((await json('/' + mo.id)).explorer).toMatchObject({ status: 'not_yet', afterCall: false, notYet: { code: 'moving_later', note: 'Moves in March', by: 'Staff Test' } });
        // An app from before it: declined, as they were.
        const old = await (await realFetch(base + '/api/admin/crm/' + mo.id)).json();
        expect([old.stage, old.explorer.status]).toEqual(['declined', 'declined']);
    });

    it('shares team actions between someone’s CRM page and their application, and keeps them for people without one', async () => {
        const other = await prisma.user.create({ data: { nostrPubkey: '5'.repeat(64), isAdmin: true, profile: { create: { name: 'Milo Demo' } } } });
        const app = await explorer();
        const { people: [ana] } = await json('/');
        const alert = (id: string, note: string) => json('/' + id + '/alert', { method: 'POST', body: JSON.stringify({ to: [other.id], note }) });
        expect((await alert(ana.id, 'Call Ana')).actions).toHaveLength(1);
        // It's about the application, so that's what the notification opens.
        expect(await prisma.staffAlert.findFirstOrThrow({ where: { note: 'Call Ana' } })).toMatchObject({ applicationId: app.id, personId: null });
        expect(await prisma.notification.count({ where: { userId: other.id, data: { contains: '/admin/buildy/explorer/' + app.id } } })).toBe(1);
        const { id } = await json('/', { method: 'POST', body: JSON.stringify({ name: 'Walk In' }) });
        await alert(id, 'Met at the mixer');
        expect(await prisma.notification.findFirstOrThrow({ where: { userId: other.id, data: { contains: '/admin/crm/' + id } } })).toMatchObject({ title: 'CRM: ASAP', body: 'Staff Test wants you to look at Walk In in the CRM ASAP.\n“Met at the mixer”' });
        expect((await json('/' + id)).actions).toEqual([expect.objectContaining({ waiting: [{ name: 'Milo Demo', me: false }] })]);
        const me = adminId;
        adminId = other.id;
        try {
            const list = await json('/');
            expect(Object.fromEntries(list.people.map((p: { name: string; bell: string }) => [p.name, p.bell]))).toEqual({ 'Ana Rivera': 'Staff Test', 'Walk In': 'Staff Test' });
            expect(list.bells).toEqual({ all: true, active: true, clients: false, members: false, not_yet: false, declined: false });
        } finally { adminId = me; }
        expect((await json('/')).people.every((p: { bell: null }) => p.bell === null)).toBe(true);
    });

    it('Buildy suggests a day to follow up when the call gives one', async () => {
        const app = await explorer({ status: 'scheduled' });
        claude(callAnswer(undefined, { next_contact: { date: inDays(20), why: 'She arrives in El Salvador in four weeks and wants to come to an event first.' } }), profileAnswer());
        const { personId } = await (await crm('/explorer/' + app.id + '/calls', { method: 'POST', body: JSON.stringify({ transcript: TRANSCRIPT }) })).json();
        await crmSettled();
        expect((await json('/' + personId)).suggestion).toEqual({ on: inDays(20), why: 'She arrives in El Salvador in four weeks and wants to come to an event first.' });
        // Claude was told today's date, to work out the year.
        expect(claudeAsked[0]!.system + claudeAsked[0]!.text).toContain('Today, in El Salvador: ' + svDay());
        // A day already gone (or not a day) suggests nothing.
        claude(callAnswer(undefined, { next_contact: { date: '2020-01-09', why: 'Long ago.' } }), profileAnswer());
        await crm('/' + personId + '/calls', { method: 'POST', body: JSON.stringify({ transcript: TRANSCRIPT }) });
        await crmSettled();
        expect((await json('/' + personId)).suggestion).toBeNull();
    });

    it('rejects a transcript that is empty or far too long', async () => {
        const app = await explorer();
        expect((await crm('/explorer/' + app.id + '/calls', { method: 'POST', body: JSON.stringify({ transcript: '   ' }) })).status).toBe(400);
        expect((await crm('/explorer/' + app.id + '/calls', { method: 'POST', body: JSON.stringify({ transcript: 'x'.repeat(200_001) }) })).status).toBe(400);
        expect((await crm('/explorer/' + app.id + '/calls', { method: 'POST', body: JSON.stringify({ transcript: TRANSCRIPT, heldOn: '2026-13-40' }) })).status).toBe(400);
        expect((await crm('/explorer/nope/calls', { method: 'POST', body: JSON.stringify({ transcript: TRANSCRIPT }) })).status).toBe(404);
    });

    it('keeps the speakers and drops the timings of WebVTT and SubRip transcripts', () => {
        expect(cleanTranscript(TRANSCRIPT)).toBe([
            'Team: Thanks for making time. Tell me about the roastery.', '',
            'Ana: We roast for twelve cafés in Santa Ana and want to export.', '',
            'Team: Would you like us to email you about upcoming events and opportunities?', '',
            'Ana: Yes please, that would be great.',
        ].join('\n'));
        expect(cleanTranscript('1\r\n00:00:01,000 --> 00:00:02,000\r\nHello there\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nHi')).toBe('Hello there\n\nHi');
    });

    it('deletes people who aren’t members after 12 months with nothing new', async () => {
        const old = new Date(Date.now() - 400 * 864e5);
        await prisma.crmPerson.createMany({ data: [
            { name: 'Old applicant', stage: 'declined', activeAt: old },
            { name: 'Old member', stage: 'member', activeAt: old },
            { name: 'Recent', stage: 'applied' },
        ] });
        expect(await deleteOldCrmPeople()).toBe(1);
        expect((await prisma.crmPerson.findMany({ orderBy: { name: 'asc' } })).map(p => p.name)).toEqual(['Old member', 'Recent']);
    });
});
