import {welcomeMember,communityBot} from '../services/buildyWelcome';
import {nextBuildyRun,runBuildyJobs} from '../services/buildyJobs';
import {readRoom} from '../services/communityChat';
import { remindMember } from '../services/satlantisRenewals';
import { day } from '../services/satlantisMembershipPolicy';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import { unwrapEvent, wrapEvent } from 'nostr-tools/nip59';
import { deleteAccount } from '../services/account.service';
import { setFlags } from '../services/featureFlags.service';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';

const env = vi.hoisted(() => {
    const dir = `${process.env.TMPDIR || '/tmp'}/bies-community-test-${process.pid}-${Date.now()}`;
    process.env.DATABASE_URL = 'file:' + dir + '/test.db';
    process.env.BIES_MEMBER_TEST = '1';
    process.env.BIES_CHAT_DELIVERY_DIR = dir + '/spool';
    process.env.RELAY_WHITELIST_PATH = dir+'/relay/whitelist.txt';
    process.env.BIES_MEMBER_GRANTS_FILE = dir + '/grants.json';
    return {dir, grants: process.env.BIES_MEMBER_GRANTS_FILE};
});

const push = vi.hoisted(() => vi.fn(async (_userId: string, _payload: object) => 1));
vi.mock('../services/apns.service', () => ({isApnsEnabled: () => true, sendApnsToUser: push, notifyIncomingCall:vi.fn(async()=>{}), notifyCallEnded:vi.fn(async()=>{})}));
import prisma from '../lib/prisma';
import { followUser } from '../controllers/follow.controller';
import { listNotifications } from '../controllers/notification.controller';
import eventRoutes from '../routes/events.routes';
import courseRoutes from '../routes/courses.routes';
import { memberTestGate } from '../middleware/memberTest';
import { membershipRoutes } from '../routes/membership.routes';
import satlantisWallet from '../routes/satlantisWallet.routes';
import discovery from '../routes/memberDiscovery';
import community from '../routes/community.routes';
import admin from '../routes/admin.routes';
import { createSession, signAccessToken } from '../services/session.service';
import { encryptPrivateKey } from '../services/crypto.service';
import { sweepChatDelivery, pickupWindow } from '../services/chatDelivery';
import { hasMembership } from '../services/memberAccess';

let server: http.Server;
let url: string;
async function identity(name: string, hosted = true) {
    const sk = generateSecretKey();
    const nostrPubkey = getPublicKey(sk);
    const user = await prisma.user.create({ data: { nostrPubkey, email: name + '@example.test',
        encryptedPrivkey: hosted ? encryptPrivateKey(Buffer.from(sk).toString('hex')) : null,
        termsAcceptedAt: new Date(), termsVersion: '2026-10', profile: {create: {name}} } });
    const session = await createSession(user.id, 'native');
    const token = signAccessToken({id: user.id, role: user.role, isAdmin: false}, session.sessionId);
    return {id: user.id, name, sk, nostrPubkey, token};
}
type Person = Awaited<ReturnType<typeof identity>>;
let alice: Person, bob: Person, carol: Person, guest: Person;
function grant(...people: Person[]) {
    fs.writeFileSync(env.grants, JSON.stringify(people.map(p => ({email: p.name.toUpperCase() + '@example.test', kind:'granted'}))));
}
async function call(route: string, who?: Person, body?: object) {
    const res = await fetch(url + route, {method: body ? 'POST' : 'GET',
        headers: {'Content-Type':'application/json', ...(who ? {Authorization:'Bearer '+who.token} : {})},
        ...(body ? {body:JSON.stringify(body)} : {})});
    return {status: res.status, data: await res.json().catch(() => ({}))};
}
const message = (content: string) => ({nonce:randomUUID(), ms:Date.now(), content});
beforeAll(async () => {
    fs.mkdirSync(env.dir, {recursive:true});
    fs.closeSync(fs.openSync(path.join(env.dir, 'test.db'), 'wx'));
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js','migrate','deploy'], {
        cwd:path.resolve(__dirname,'../..'), env:process.env, stdio:'pipe'});
    const app=express();
    app.use(express.json());
    app.use('/satlantis-wallet', satlantisWallet);
    app.use('/membership', membershipRoutes);
    app.use(memberTestGate);
    app.use('/events',eventRoutes);
    app.use('/courses',courseRoutes);
    app.post('/profiles/:id/follow', followUser);
    app.get('/notifications', listNotifications);
    app.use('/community/discovery', discovery);
    app.use('/community', community);
    app.use('/admin', admin);
    server=http.createServer(app);
    await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
    url='http://127.0.0.1:'+(server.address() as {port:number}).port;
    alice=await identity('Alice'); bob=await identity('Bob'); carol=await identity('Carol', false); guest=await identity('Guest');
    grant(alice,bob,carol);
},120000);
afterAll(async () => {
    server?.closeAllConnections(); server?.close();
    await prisma.$disconnect();
    fs.rmSync(env.dir,{recursive:true,force:true});
});
describe('isolated community', () => {
    it('shares follows with active mutual friends while keeping bookmarks private across sessions', async () => {
        const reader = await identity('DiscoveryReader'), friend = await identity('DiscoveryFriend');
        grant(alice, bob, carol, reader, friend);
        try {
            const item = await prisma.talentListing.create({data:{title:'Discovery fixture',userId:friend.id}});
            const target = {kind:'talent',id:item.id};
            const key = 'talent:'+item.id;
            const state = async (who:Person) => (await call('/community/discovery/state',who,{items:[target]})).data.items[key];
            const mark = async (field:string,on:boolean) => fetch(url+'/community/discovery/mark',{method:'PUT',
                headers:{'Content-Type':'application/json',Authorization:'Bearer '+friend.token},body:JSON.stringify({...target,field,on})});
            expect((await call('/community/discovery/state',guest,{items:[target]})).status).toBe(403);
            for (const field of ['followed','saved','followed']) expect((await mark(field,true)).status).toBe(200);
            expect(await state(friend)).toMatchObject({followed:true,saved:true});
            expect(await state(reader)).toMatchObject({followed:false,saved:false,friends:[]});
            await prisma.follow.createMany({data:[{followerId:reader.id,followingId:friend.id},{followerId:friend.id,followingId:reader.id}]});
            const dm = (author:Person,peer:Person) => prisma.communityMessage.create({data:{
                id:randomUUID(),channel:'direct',author:author.nostrPubkey,recipient:peer.nostrPubkey,envelope:'opaque test envelope'}});
            await dm(friend,reader);
            expect((await state(reader)).friends).toEqual([]);
            await dm(reader,friend);
            expect(await state(reader)).toMatchObject({saved:false,friends:[{id:friend.id}]});
            expect((await mark('followed',false)).status).toBe(200);
            expect((await state(reader)).friends).toEqual([]);
            expect((await state(friend)).saved).toBe(true);
            await prisma.block.create({data:{blockerId:friend.id,blockedId:reader.id}});
            expect(await state(reader)).toBeUndefined();
        } finally {grant(alice,bob,carol);}
    });
    it('keeps one reminder per user, renewal date and phase even after deletion or a retry', async () => {
        const person = await identity('Renewals');
        const now = Date.now(), expiresAt = now + 2*day;
        const info = {status:'active' as const,tier:'Builder',period:'monthly',expiresAt,graceEndsAt:expiresAt+7*day,joinedAt:null,subscriptionId:11};
        await Promise.all([remindMember(person.id,info,now),remindMember(person.id,info,now)]);
        expect(await prisma.notification.count({where:{userId:person.id}})).toBe(1);
        await prisma.notification.deleteMany({where:{userId:person.id}});
        await remindMember(person.id,info,now);
        expect(await prisma.notification.count({where:{userId:person.id}})).toBe(0);
        await remindMember(person.id,info,expiresAt);
        expect(await prisma.notification.count({where:{userId:person.id}})).toBe(1);
    });
    it('uses mentions by default, honors scoped settings and delivers each channel notice once', async()=>{
        grant(alice,bob,carol);
        const posts=new Set<string>();
        const send=async(body:object)=>{
            const result=await call('/community/rooms/general-chat/send',alice,body);
            if(result.data.id)posts.add(result.data.id);
            return result;
        };
        const count=()=>prisma.notification.count({where:{userId:bob.id,type:'COMMUNITY_MESSAGE'}});
        const before=await count();
        const body=message('Hello @'+bob.name+'!');
        expect((await send(body)).status).toBe(200);
        expect((await send(body)).status).toBe(200);
        expect(await count()).toBe(before+1);
        const alert=await prisma.notification.findFirstOrThrow({where:{type:'COMMUNITY_MESSAGE',userId:bob.id}});
        expect(alert.data).toContain('/community?channel=general-chat');
        expect(alert.body).not.toContain(bob.name);
        expect(push.mock.calls.some(([id,payload])=>id===bob.id && 'url' in payload && payload.url==='/community?channel=general-chat')).toBe(true);
        await send(message('Hello @'+bob.name+'son'));expect(await count()).toBe(before+1);
        expect((await call('/community/alerts',bob,{scope:'room:staff',alerts:'all'})).status).toBe(404);
        await call('/community/alerts',bob,{scope:'default',alerts:'all'});
        await send(message('New discussion'));expect(await count()).toBe(before+2);
        await call('/community/alerts',bob,{scope:'category:community-chats',muted:true});
        await send(message('Hello @'+bob.name));expect(await count()).toBe(before+2);
        await call('/community/alerts',bob,{scope:'category:community-chats',muted:false});
        await call('/community/alerts',bob,{scope:'room:general-chat',alerts:'none'});
        await call('/community/alerts/import',bob,{entries:[{scope:'room:general-chat',alerts:'all'}]});
        await send(message('Hello @'+bob.name));expect(await count()).toBe(before+2);
        const stored=await call('/community/alerts',bob);
        expect(stored.data.prefs['room:general-chat'].alerts).toBe('none');
        expect((await call('/community/alerts',guest)).status).toBe(403);
        await prisma.communityAlertPreference.deleteMany({where:{userId:bob.id}});
        await prisma.notification.deleteMany({where:{userId:bob.id,type:'COMMUNITY_MESSAGE'}});
        await prisma.communityMessage.deleteMany({where:{id:{in:[...posts]}}});
        push.mockClear();
    });
    it('posts one signed welcome for a new eligible member and keeps Buildy out of private rooms', async()=>{
        const joined=await identity('New Builder'), visitor=await identity('New Guest');
        const read=(id:string)=>prisma.user.findUniqueOrThrow({where:{id},include:{profile:true}});
        await prisma.user.update({where:{id:joined.id},data:{createdAt:new Date(0)}});
        const row=await read(joined.id);
        fs.writeFileSync(env.dir+'/buildy.key',generateSecretKey(),{mode:0o600});
        vi.stubEnv('BUILDY_SIGNING_KEY_FILE',env.dir+'/buildy.key');
        vi.stubEnv('BUILDY_WELCOME_FROM',new Date(Date.now()+60_000).toISOString());
        try {
            grant(alice,bob,carol,joined);
            await welcomeMember(row); // Scheduled activation has not happened.
            vi.stubEnv('BUILDY_WELCOME_FROM',new Date(Date.now()-1000).toISOString());
            grant(alice,bob,carol);
            await welcomeMember(row); // An imported account initially uses guest access.
            grant(alice,bob,carol,joined);
            await welcomeMember(await read(visitor.id));
            await welcomeMember({...row,termsAcceptedAt:null});
            expect(await prisma.buildyWelcome.count()).toBe(0);
            await Promise.all([welcomeMember(row),welcomeMember(row)]);
            await welcomeMember(row);
            const record=await prisma.buildyWelcome.findUniqueOrThrow({where:{userId:row.id}});
            const post=await prisma.communityMessage.findUniqueOrThrow({where:{id:record.messageId!.split(',')[0]}});
            expect(post.channel).toBe('introductions');
            expect(readRoom(post.channel,post.envelope)).toMatchObject({pubkey:communityBot()!.id,content:expect.stringContaining('@New Builder')});
            const visible=await call('/community/history?view=channels',joined);
            expect(visible.data.messages.find((m:any)=>m.id===post.id)?.name).toBe('Buildy');
            expect((await call('/community/rooms?view=direct',joined)).data.people.some((p:any)=>p.bot)).toBe(false);
        } finally {
            await prisma.notification.deleteMany({where:{userId:joined.id,type:'COMMUNITY_MESSAGE'}});
            await prisma.communityMessage.deleteMany({where:{author:communityBot()?.id || 'unused'}});
            push.mockClear();vi.unstubAllEnvs();grant(alice,bob,carol);
        }
    });
    it('limits Buildy policies to admins and sends once to each designated channel using its inherited policy', async () => {
        const owner = await identity('Policy Admin'), mod = await identity('Policy Mod');
        const joined = await identity('Rosa'), quiet = await identity('Quiet Join');
        await prisma.user.update({where:{id:owner.id},data:{isAdmin:true}});
        await prisma.user.update({where:{id:mod.id},data:{role:'MOD'}});
        const configPath = '/admin/buildy';
        const blank = {revision:0,welcomeEn:'',welcomeEs:'',instructions:''};
        const save = (scope:string,changes:object) => call(configPath,owner,{...blank,scope,...changes});
        const member = (id:string) => prisma.user.findUniqueOrThrow({where:{id},include:{profile:true}});
        grant(alice,bob,carol,owner,mod,joined,quiet);
        fs.writeFileSync(env.dir+'/buildy-policy.key',generateSecretKey(),{mode:0o600});
        vi.stubEnv('BUILDY_SIGNING_KEY_FILE',env.dir+'/buildy-policy.key');
        vi.stubEnv('BUILDY_WELCOME_FROM',new Date(Date.now()-60000).toISOString());
        try {
            for (const who of [alice,mod,guest]) {
                expect((await call(configPath,who)).status).toBe(403);
                expect((await call(configPath,who,{...blank,scope:'default'})).status).toBe(403);
            }
            expect((await call(configPath)).status).toBe(401);
            expect((await save('default',{instructions:'Flag spam.'})).status).toBe(200);
            expect((await save('default',{instructions:'Stale edit.'})).status).toBe(409);
            expect((await save('category:start',{destination:'business'})).status).toBe(400);
            expect((await save('category:team',{destination:'staff'})).status).toBe(400);
            expect((await save('room:introductions',{destination:'introductions'})).status).toBe(400);
            expect((await save('room:missing',{})).status).toBe(404);
            expect((await save('category:start',{destination:'introductions',welcomeEs:'Hola {member}',instructions:'Flag sales.'})).status).toBe(200);
            expect((await save('category:topics',{destination:'business',welcomeEs:'¿Qué estás construyendo?'})).status).toBe(200);
            const saved = await save('room:introductions',{welcomeEs:'¡Bienvenida, {member}!',instructions:'Review event pitches.'});
            const events = saved.data.categories.find((g:any)=>g.id==='start').rooms.find((r:any)=>r.id==='introductions');
            expect(events.effective.instructions).toBe('Flag spam.\n\nFlag sales.\n\nReview event pitches.');
            expect(events.inherited.welcomeEs).toBe('Hola {member}');
            expect(await prisma.auditLog.count({where:{userId:owner.id,action:'BUILDY_POLICY_UPDATE'}})).toBe(4);
            await prisma.userSettings.upsert({where:{userId:joined.id},create:{userId:joined.id,preferences:'{"language":"es"}'},update:{preferences:'{"language":"es"}'}});
            const join = await member(joined.id);
            await Promise.all([welcomeMember(join),welcomeMember(join)]);
            const posts = () => prisma.communityMessage.findMany({where:{author:communityBot()!.id},orderBy:{channel:'asc'}});
            expect((await posts()).map(p=>[p.channel,readRoom(p.channel,p.envelope)?.content])).toEqual([
                ['business','@Rosa ¿Qué estás construyendo?'],['introductions','¡Bienvenida, @Rosa!'],
            ]);
            await save('category:start',{revision:1,destination:''});
            await prisma.communityChannel.update({where:{id:'business'},data:{readOnly:true}});
            await welcomeMember(await member(quiet.id));
            expect((await prisma.buildyWelcome.findUniqueOrThrow({where:{userId:quiet.id}})).messageId).toBeNull();
            await prisma.communityChannel.update({where:{id:'business'},data:{readOnly:false}});
            await welcomeMember(await member(quiet.id)); await welcomeMember(join);
            expect(await posts()).toHaveLength(2);
        } finally {
            await prisma.communityChannel.update({where:{id:'business'},data:{readOnly:false}});
            await prisma.buildyPolicy.deleteMany({});
            await prisma.communityMessage.deleteMany({where:{author:communityBot()!.id}});
            vi.unstubAllEnvs(); grant(alice,bob,carol); push.mockClear();
        }
    });
    it('manages Buildy schedules and rules through the admin API and posts each due occurrence once', async () => {
        const owner=await identity('Jobs Admin'), mod=await identity('Jobs Moderator');
        grant(alice,bob,carol,owner,mod);
        await prisma.user.update({where:{id:owner.id},data:{isAdmin:true}});
        await prisma.user.update({where:{id:mod.id},data:{role:'MOD'}});
        const path='/admin/buildy/jobs';
        const scheduled={kind:'scheduled',name:'Friday update',scope:'room:general-chat',cron:'0 9 * * 5',body:'Share a project update.',enabled:true};
        const id=randomUUID(), replyId=randomUUID(), ruleId=randomUUID();
        const key=env.dir+'/buildy-jobs.key';fs.writeFileSync(key,generateSecretKey(),{mode:0o600});vi.stubEnv('BUILDY_SIGNING_KEY_FILE',key);
        const save=(id:string, revision:number, job:object)=>call(path+'/save',owner,{id,revision,job});
        const loadJob=()=>prisma.buildyJob.findUniqueOrThrow({where:{id}});
        const botMessages=()=>prisma.communityMessage.findMany({where:{author:communityBot()!.id}});
        try {
            for(const who of [alice,mod,guest]) {
                expect((await call(path,who)).status).toBe(403);
                expect((await call(path+'/save',who,{id,revision:0,job:scheduled})).status).toBe(403);
                expect((await call(path+'/'+id+'/delete',who,{revision:1})).status).toBe(403);
            }
            expect((await save(id,0,{...scheduled,cron:'broken'})).status).toBe(400);
            expect((await save(id,0,{...scheduled,scope:'category:community-chats'})).status).toBe(422);
            expect((await save(id,0,scheduled)).status).toBe(200);
            expect((await save(id,0,scheduled)).status).toBe(200);
            expect((await call(path,owner)).data.jobs).toHaveLength(1);
            expect(nextBuildyRun(scheduled.cron,new Date('2026-11-24T16:00:00Z')).toISOString()).toBe('2026-11-27T15:00:00.000Z');
            const due=(await loadJob()).nextRunAt!;
            await runBuildyJobs(new Date(due.getTime()-1));
            expect(await botMessages()).toHaveLength(0);
            const late=new Date(due.getTime()+14*86400000);
            await Promise.all([runBuildyJobs(late),runBuildyJobs(late)]);
            const posts=await botMessages();expect(posts).toHaveLength(1);
            expect(readRoom('general-chat',posts[0].envelope).content).toBe(scheduled.body);
            expect((await loadJob()).nextRunAt!.getTime()).toBeGreaterThan(late.getTime());
            expect((await save(id,1,{...scheduled,enabled:false})).status).toBe(200);
            expect((await loadJob()).nextRunAt).toBeNull();
            expect((await save(id,1,scheduled)).status).toBe(409);
            expect((await save(id,2,{...scheduled,name:'New name'})).status).toBe(200);
            await prisma.communityChannel.update({where:{id:'general-chat'},data:{staffOnly:true}});
            await runBuildyJobs((await loadJob()).nextRunAt!);
            expect(await loadJob()).toMatchObject({enabled:false,pausedReason:'destination'});
            expect(await botMessages()).toHaveLength(1);
            await prisma.communityChannel.update({where:{id:'general-chat'},data:{staffOnly:false}});
            const rule={kind:'moderation',name:'Job pitches',scope:'category:community-chats',body:'Flag repeated job pitches.',enabled:true};
            expect((await save(ruleId,0,rule)).status).toBe(200);
            const inherited=async()=>(await call('/admin/buildy',owner)).data.categories.find((c:any)=>c.id==='community-chats').rooms[0].effective.instructions;
            expect(await inherited()).toContain(rule.body);
            await save(ruleId,1,{...rule,enabled:false});expect(await inherited()).not.toContain(rule.body);
            const reply={kind:'reply',name:'Help desk',scope:'room:general-chat',phrase:'office hours',body:'Office hours are on Friday.',enabled:true};
            expect((await save(replyId,0,reply)).status).toBe(200);
            const send=(text:string,room='general-chat')=>call('/community/rooms/'+room+'/send',owner,message(text));
            await send('OFFICE HOURS','introductions');await send('Office hourslong');
            expect(await prisma.buildyReply.count()).toBe(0);
            const body=message('When are OFFICE hours?');
            const source=await call('/community/rooms/general-chat/send',owner,body);
            await call('/community/rooms/general-chat/send',owner,body);
            expect(await prisma.buildyReply.count()).toBe(1);
            await Promise.all([runBuildyJobs(),runBuildyJobs()]);
            const response=await prisma.communityMessage.findMany({where:{parent:source.data.id}});
            expect(response).toHaveLength(1);
            expect(readRoom('general-chat',response[0].envelope)).toMatchObject({pubkey:communityBot()!.id,content:reply.body});
            const removed=await send('office hours');await prisma.communityMessage.update({where:{id:removed.data.id},data:{removedAt:new Date()}});
            await runBuildyJobs();expect(await botMessages()).toHaveLength(2);
            await send('office hours');expect(await prisma.buildyReply.count()).toBe(1);
            expect((await call(path+'/'+replyId+'/delete',owner,{revision:1})).status).toBe(200);
            expect(await prisma.buildyReply.count()).toBe(0);
            expect((await call(path+'/'+id+'/delete',owner,{revision:2})).status).toBe(409);
            expect((await call(path+'/'+id+'/delete',owner,{revision:(await loadJob()).revision})).status).toBe(200);
            expect(await botMessages()).toHaveLength(2);
        } finally {
            await prisma.communityChannel.update({where:{id:'general-chat'},data:{staffOnly:false}});
            await prisma.buildyJob.deleteMany({});
            await prisma.communityMessage.deleteMany({where:{author:{in:[owner.nostrPubkey,communityBot()!.id]}}});
            vi.unstubAllEnvs();grant(alice,bob,carol);push.mockClear();
        }
    });
    it('binds an email membership check to its session and keeps the organizer connection separate', async () => {
        const person = await identity('MembershipTest');
        const ownerMailbox = await identity('OwnerMailbox');
        await prisma.user.update({where:{id:ownerMailbox.id}, data:{email:'admin@buildinelsalvador.com'}});
        const realFetch = globalThis.fetch;
        const ownerKey = '17fb34867c73b6319d9eb4e2bc9492d42754a7373fe110e23b7478fc4d3f91ec';
        let upstreamId = 71;
        let upstreamEmail = 'membershiptest@example.test';
        let tierId = 1000084;
        let rosterReads = 0;
        const record = () => ({id:13,communityId:1000093,accountId:71,account:{id:71,pubKey:person.nostrPubkey},tierId,
            engagementStage:'member',isExpired:false,isInvited:false,isBanned:false});
        const provider = vi.spyOn(globalThis,'fetch').mockImplementation(async (url, init) => {
            if (!String(url).startsWith('https://api.satlantis.io/')) return realFetch(url, init);
            const path = new URL(String(url)).pathname;
            if (path === '/auth/otp') return Response.json({success:true,token:'challenge-token'});
            if (path === '/auth/otp/verify') return Response.json({success:true,token:'authenticated-token',
                account:{id:upstreamId,pubKey:upstreamId===71 ? person.nostrPubkey : ownerKey,email:upstreamEmail}});
            if (path === '/secure/user/permissions/communities/1000093') return Response.json(record());
            if (path === '/communities/1000093') return Response.json({id:1000093,accountId:3439822});
            if (path === '/secure/communities/1000093/admins') return Response.json({admins:[]});
            if (path === '/secure/communities/1000093/members/13') return Response.json(record());
            if (path === '/secure/communities/1000093/members') {
                rosterReads++;
                return Response.json({records:[record()],pagination:{page:1,limit:100,total:1,totalPages:1}});
            }
            throw Error('Unexpected test provider path');
        });
        try {
            expect((await call('/membership/organizer/status', person)).status).toBe(403);
            expect((await call('/community/rooms',person)).status).toBe(403);
            const {data:{challenge}} = await call('/membership/email',person,{});
            expect(challenge).toBeTruthy();
            expect((await call('/membership/email/verify',guest,{challenge,code:'123456'})).status).toBe(422);
            expect((await call('/membership/email/verify',person,{challenge,code:'123456'})).data.paid).toBe(true);
            expect((await call('/community/rooms',person)).status).toBe(200);
            expect((await call('/membership/email/verify',person,{challenge,code:'123456'})).status).toBe(422);
            tierId = 1000083;
            const second = await call('/membership/email',person,{});
            expect((await call('/membership/email/verify',person,{challenge:second.data.challenge,code:'123456'})).data.paid).toBe(false);
            expect((await call('/community/rooms',person)).status).toBe(403);
            upstreamEmail = 'admin@buildinelsalvador.com';
            const org = async () => {
                const start = await call('/membership/organizer/email',ownerMailbox,{});
                return call('/membership/organizer/email/verify',ownerMailbox,{challenge:start.data.challenge,code:'123456'});
            };
            expect((await org()).data.reason).toBe('wrong_organizer');
            expect(rosterReads).toBe(0);
            upstreamId = 3439822;
            tierId = 1000084;
            expect((await org()).data.connected).toBe(true);
            expect(rosterReads).toBe(1);
            expect((await call('/community/rooms',person)).status).toBe(200);
            expect((await call('/membership/organizer/disconnect',ownerMailbox,{})).data.connected).toBe(false);
            expect((await call('/community/rooms',person)).status).toBe(403);
        } finally { provider.mockRestore(); }
    });
    it('delivers encrypted media only to message participants, including across group joins',async()=>{
        const sender=await identity('Media sender'), peer=await identity('Media peer',false), other=await identity('Media outsider');
        grant(alice,bob,carol,sender,peer,other);
        try {
            for (const who of [peer,other]) await prisma.follow.createMany({data:[
                {followerId:sender.id,followingId:who.id},{followerId:who.id,followingId:sender.id},
            ]});
            const bytes=Buffer.from('opaque media for isolated participants');
            const upload=await fetch(url+'/community/attachments',{method:'POST',headers:{Authorization:'Bearer '+sender.token,'Content-Type':'application/octet-stream'},body:bytes});
            expect(upload.status).toBe(200);
            const file=await upload.json() as {id:string;url:string};
            const download=(who:Person)=>fetch(url+'/community/attachments/'+file.id,{headers:{Authorization:'Bearer '+who.token}});
            expect((await download(peer)).status).toBe(404);
            const tags=[['x',file.id],['encryption-algorithm','aes-gcm'],['decryption-key','2'.repeat(64)],['decryption-nonce','3'.repeat(24)],['file-type','image/jpeg'],['name','Meetup photo.jpg']];
            const base={nonce:randomUUID(),ms:Date.now(),attachmentId:file.id,fileTags:tags};
            expect((await call('/community/direct',other,{...base,recipient:sender.nostrPubkey})).status).toBe(409);
            expect((await call('/community/direct',sender,{...base,recipient:peer.nostrPubkey})).status).toBe(200);
            expect(Buffer.from(await (await download(peer)).arrayBuffer())).toEqual(bytes);
            expect((await download(other)).status).toBe(404);
            const [row]=(await call('/community/history?view=direct',peer)).data.messages;
            const rumor=unwrapEvent(row.envelope,peer.sk);
            expect(rumor).toMatchObject({kind:15,content:file.url});expect(rumor.tags).toContainEqual(tags[5]);
            expect((await call('/community/history?view=direct',sender)).data.messages[0].fileTags).toContainEqual(tags[2]);
            const group=(await call('/community/groups',sender,{nonce:randomUUID(),name:'Media test',friends:[peer.nostrPubkey,other.nostrPubkey]})).data.id;
            await call('/community/groups/'+group+'/membership',peer,{action:'join'});
            await call('/community/groups/'+group+'/send',sender,{...base,recipients:[sender.nostrPubkey,peer.nostrPubkey].sort()});
            await call('/community/groups/'+group+'/membership',other,{action:'join'});
            expect((await download(other)).status).toBe(404);
            const groupResult=await call('/community/groups/'+group+'/send',sender,{...base,nonce:randomUUID(),recipients:[sender.nostrPubkey,peer.nostrPubkey,other.nostrPubkey].sort()});
            expect(groupResult.status).toBe(200);
            expect((await download(other)).status).toBe(200);
            const receipt = (who:Person, messageId:string) => call('/community/attachments/'+file.id+'/received',who,{messageId});
            const rows = await prisma.communityMessage.findMany({where:{attachmentId:file.id},select:{id:true,recipient:true}});
            const otherCopy = rows.find(m=>m.recipient===other.nostrPubkey)!;
            const peerCopies = rows.filter(m=>m.recipient===peer.nostrPubkey);
            expect((await receipt(peer,otherCopy.id)).status).toBe(404);
            expect((await receipt(sender,row.id)).status).toBe(404);
            const web = await createSession(other.id,'web');
            const webUser = {...other,token:signAccessToken({id:other.id,role:'MEMBER',isAdmin:false},web.sessionId)};
            expect((await receipt(webUser,otherCopy.id)).status).toBe(403);
            expect((await receipt(other,otherCopy.id)).status).toBe(200);
            expect((await receipt(other,otherCopy.id)).status).toBe(200);
            const stored = await prisma.chatAttachment.findUniqueOrThrow({where:{id:file.id}});
            expect(stored.bytes.length).toBe(0);
            expect(fs.readFileSync(path.join(env.dir,'spool',stored.spoolKey!))).toEqual(bytes);
            await call('/community/groups/'+group+'/membership',other,{action:'leave'});
            expect((await download(other)).status).toBe(404);
            await prisma.block.create({data:{blockerId:peer.id,blockedId:sender.id}});
            expect((await download(peer)).status).toBe(404);
            expect((await receipt(peer,row.id)).status).toBe(404);
            await prisma.block.deleteMany({where:{blockerId:peer.id,blockedId:sender.id}});
            for (const copy of peerCopies) {
                expect((await download(peer)).status).toBe(200);
                expect((await receipt(peer,copy.id)).status).toBe(200);
            }
            expect((await download(peer)).status).toBe(410);
            expect((await receipt(peer,row.id)).status).toBe(200);
            expect((await download(other)).status).toBe(404);
            expect(fs.existsSync(path.join(env.dir,'spool',stored.spoolKey!))).toBe(false);
            expect(await prisma.communityMessage.count({where:{attachmentId:file.id}})).toBe(rows.length);
        } finally {
            await prisma.notification.deleteMany({where:{userId:{in:[sender.id,peer.id,other.id]}}});
            push.mockClear();grant(alice,bob,carol);
        }
    });
    it('moves existing ciphertext out of the DB and sweeps incomplete and expired deliveries',async()=>{
        const bytes=Buffer.from('legacy encrypted attachment test');
        const id=createHash('sha256').update(bytes).digest('hex');
        await prisma.chatAttachment.create({data:{id,ownerId:alice.id,bytes,size:bytes.length,expiresAt:new Date(Date.now()+pickupWindow)}});
        await sweepChatDelivery();
        const saved=await prisma.chatAttachment.findUniqueOrThrow({where:{id}});
        const filename=path.join(env.dir,'spool',saved.spoolKey!);
        expect(saved.bytes.length).toBe(0);
        expect(fs.readFileSync(filename)).toEqual(bytes);
        await prisma.chatAttachment.update({where:{id},data:{createdAt:new Date(Date.now()-2*86400000)}});
        await sweepChatDelivery();
        expect(fs.existsSync(filename)).toBe(false);
        expect(await prisma.chatAttachment.findUnique({where:{id}})).toBeNull();
    });
    it('uses the BIES profile name in follow pushes, old bell entries and both call panels', async () => {
        const caller = await identity('Name lookup'), friend = await identity('Sofia Castillo');
        grant(alice, bob, carol, caller, friend);
        const placeholder = 'nostr:' + caller.nostrPubkey.slice(0, 8);
        await prisma.profile.update({where:{userId:caller.id},data:{name:placeholder}});
        const originalFetch = globalThis.fetch;
        const profile = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
            input === 'https://app.buildinelsalvador.com/api/profiles/' + caller.nostrPubkey
                ? Promise.resolve(Response.json({name:'Diego Morales',user:{nostrPubkey:caller.nostrPubkey}}))
                : originalFetch(input, init));
        const id = randomUUID();
        try {
            expect((await call('/profiles/' + friend.id + '/follow', caller, {})).status).toBe(201);
            expect(push).toHaveBeenCalledWith(friend.id, expect.objectContaining({title:'Diego Morales started following you'}));
            await prisma.notification.create({data:{type:'FOLLOW', userId:friend.id, title:placeholder + ' started following you',
                body:'', data:JSON.stringify({followerId:caller.id})}});
            const notices = (await call('/notifications', friend)).data.data;
            expect(notices.filter((n:{type:string}) => n.type === 'FOLLOW').map((n:{title:string}) => n.title))
                .toEqual(['Diego Morales started following you', 'Diego Morales started following you']);
            await prisma.follow.create({data:{followerId:friend.id, followingId:caller.id}});
            const offer = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 ' + 'AB:'.repeat(31) + 'CD\r\n';
            expect((await call('/community/calls', caller, {id,peer:friend.nostrPubkey,offer})).status).toBe(200);
            expect((await call('/community/calls/current', friend)).data.call.name).toBe('Diego Morales');
            expect((await call('/community/calls/current', caller)).data.call.name).toBe('Sofia Castillo');
        } finally {
            profile.mockRestore();
            await prisma.audioCall.deleteMany({where:{id}});
            grant(alice,bob,carol);
            push.mockClear();
        }
    });
    it('restricts calls to mutual friends, protects the answer and closes both sessions',async()=>{
        const sender=await identity('Caller'), peer=await identity('Callee'), stranger=await identity('Observer');
        grant(alice,bob,carol,sender,peer,stranger);
        const path='/community/calls', id=randomUUID();
        const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 '+('AB:'.repeat(31))+'CD\r\n';
        try {
            const dial={id,peer:peer.nostrPubkey,offer};
            const ice=path+'/ice?peer='+peer.nostrPubkey;
            expect((await call(ice,sender)).status).toBe(403);
            expect((await call(path,sender,dial)).status).toBe(403);
            await prisma.follow.createMany({data:[{followerId:sender.id,followingId:peer.id},{followerId:peer.id,followingId:sender.id}]});
            expect((await call(ice,sender)).status).toBe(200);
            expect((await call(ice,guest)).status).toBe(403);
            expect((await call(path,sender,dial)).status).toBe(200);
            expect((await call(path,sender,dial)).status).toBe(200);
            expect((await call(path,sender,{...dial,id:randomUUID()})).status).toBe(409);
            expect((await call(path+'/current',stranger)).data.call).toBeNull();
            expect((await call(path+'/current',peer)).data.call).toMatchObject({id,outgoing:false,offer});
            expect((await call(path+'/'+id+'/answer',stranger,{answer:offer})).status).toBe(404);
            expect((await call(path+'/'+id+'/answer',peer,{answer:offer})).status).toBe(200);
            expect((await call(path+'/'+id+'/answer',peer,{answer:offer+'a=example\r\n'})).status).toBe(409);
            expect((await call(path+'/current',sender)).data.call.answer).toBe(offer);
            const prior=await prisma.audioCall.findUniqueOrThrow({where:{id}});
            const silentSince=new Date(Date.now()-75000);
            await prisma.audioCall.update({where:{id},data:{calleeSeenAt:silentSince}});
            expect((await call(path+'/'+id+'/keep',sender,{})).status).toBe(200);
            const kept=await prisma.audioCall.findUniqueOrThrow({where:{id}});
            expect(kept.expiresAt.getTime()).toBe(silentSince.getTime()+100000);
            expect(kept.expiresAt.getTime()).toBeLessThan(prior.expiresAt.getTime());
            expect((await call(path+'/'+id+'/answer',peer,{answer:offer})).status).toBe(200);
            expect((await prisma.audioCall.findUniqueOrThrow({where:{id}})).expiresAt).toEqual(kept.expiresAt);
            await call(path+'/'+id+'/end',stranger,{});
            expect((await call(path+'/current',peer)).data.call.id).toBe(id);
            await call(path+'/'+id+'/end',sender,{});
            expect((await call(path+'/current',peer)).data.call).toBeNull();
            const next=randomUUID();
            expect((await call(path,sender,{...dial,id:next})).status).toBe(200);
            expect((await call(path+'/'+next+'/answer',peer,{answer:offer})).status).toBe(200);
            await prisma.block.create({data:{blockerId:peer.id,blockedId:sender.id}});
            expect((await call(path+'/'+next+'/keep',sender,{})).status).toBe(404);
            expect((await call(ice,sender)).status).toBe(403);
            expect((await call(path+'/current',peer)).data.call).toBeNull();
        } finally {grant(alice,bob,carol);}
    });
    it('keeps optional course contacts and photos on the course and bookmarks per member', async () => {
        const details = {phone:'+503 2222 2222',website:'https://example.test',photos:['/uploads/course-cover.jpg']};
        const draft = await call('/courses',alice,{title:'Community workshop',listingDetails:details,nostrPublish:'none'});
        expect(draft.status).toBe(201);
        expect(draft.data.listingDetails).toMatchObject(details);
        const id=draft.data.id;
        const state = async (who:Person) => (await call('/community/discovery/state',who,{items:[{kind:'course',id}]})).data.items;
        expect(await state(bob)).toEqual({});
        await prisma.course.update({where:{id},data:{status:'active',isPublished:true}});
        expect((await call('/courses/'+id,bob)).data.listingDetails).toMatchObject(details);
        const saved = await fetch(url+'/community/discovery/mark',{method:'PUT',headers:{
            Authorization:'Bearer '+bob.token,'Content-Type':'application/json',
        },body:JSON.stringify({kind:'course',id,field:'saved',on:true})});
        expect(saved.status).toBe(200);
        expect((await state(bob))['course:'+id].saved).toBe(true);
        expect((await state(alice))['course:'+id].saved).toBe(false);
    });
    it('limits the roster and staff room, and allows members to create local events', async () => {
        expect((await call('/community/rooms')).status).toBe(401);
        expect((await call('/community/rooms',guest)).status).toBe(403);
        const {data}=await call('/community/rooms',alice);
        // Members, plus BIES admins (who have app access without a membership); never Guest.
        const admins=(await prisma.user.findMany({where:{isAdmin:true,deletedAt:null},select:{profile:{select:{name:true}}}})).map(u=>u.profile?.name);
        expect(data.people.map((p:{name:string})=>p.name).sort()).toEqual(['Alice','Bob','Carol',...admins].sort());
        expect(data.rooms.map((r:{id:string})=>r.id)).not.toContain('staff');
        expect((await call('/community/rooms/staff/send',alice,message('team'))).status).toBe(404);
        expect((await call('/events',guest,{})).status).toBe(403);
        expect((await call('/events/satlantis-42/rsvp',alice,{})).status).toBe(410);
        const created=await call('/events',alice,{title:'Community work day',description:'A shared workspace for members.',visibility:'DRAFT',nostrPublish:'none',category:'COWORK',
            startDate:'2029-04-17T18:00:00.000Z',location:'Santa Ana',galleryPhotos:['/uploads/workshop.jpg'],showHostedBy:false});
        expect(created.status,JSON.stringify(created.data)).toBe(201);
        const event=await call('/events/'+created.data.id,alice);
        expect(event.data).toMatchObject({category:'COWORK',galleryPhotos:['/uploads/workshop.jpg'],showHostedBy:false});
    });
    it('resolves an unfinished member to their public BIES name and photo without replacing saved fields', async () => {
        await prisma.profile.update({where:{userId:carol.id},data:{name:'nostr:'+carol.nostrPubkey.slice(0,8),avatar:'/uploads/public/saved-photo.png'}});
        const originalFetch = globalThis.fetch;
        const requested: string[] = [];
        const mocked = vi.spyOn(globalThis,'fetch').mockImplementation((input, init) => {
            const target = new URL(String(input));
            if (target.hostname !== 'app.buildinelsalvador.com') return originalFetch(input, init);
            requested.push(target.pathname.split('/').at(-1)!);
            return Promise.resolve(Response.json({user:{nostrPubkey:carol.nostrPubkey},name:'Carol Reyes',
                avatar:'/uploads/public/example.jpg',bio:'Her public bio',email:'hidden@example.test'}));
        });
        try {
            const result = await call('/community/rooms',alice);
            expect(result.data.people).toContainEqual({id:carol.nostrPubkey,userId:carol.id,name:'Carol Reyes',avatar:'/uploads/public/saved-photo.png',staff:false});
            const mine = (await call('/community/profile',carol)).data.profile;
            expect(mine).toMatchObject({name:'Carol Reyes',avatar:'https://app.buildinelsalvador.com/uploads/public/example.jpg',bio:'Her public bio'});
            expect(mine).not.toHaveProperty('email');
            expect(requested).toEqual([carol.nostrPubkey]);
            expect((await call('/community/profile',guest)).status).toBe(403);
            await prisma.profile.update({where:{userId:carol.id},data:{name:'Carol on BIES',avatar:''}});
            await prisma.profile.update({where:{userId:carol.id},data:{title:' Coffee grower ',location:'Santa Ana'}});
            expect((await call('/community/rooms',alice)).data.people).toContainEqual({id:carol.nostrPubkey,userId:carol.id,name:'Carol on BIES',avatar:'',staff:false,role:'Coffee grower',place:'Santa Ana'});
            // A location kept to "Only me" stays out of other members' lists, but not her own.
            await prisma.profile.update({where:{userId:carol.id},data:{privacy:JSON.stringify({location:'ONLY_ME'})}});
            expect((await call('/community/rooms',alice)).data.people).toContainEqual({id:carol.nostrPubkey,userId:carol.id,name:'Carol on BIES',avatar:'',staff:false,role:'Coffee grower'});
            expect((await call('/community/rooms',carol)).data.people).toContainEqual(expect.objectContaining({id:carol.nostrPubkey,place:'Santa Ana'}));
            // Who is staff shows only to staff; someone hidden from Members is marked unlisted to others.
            await prisma.user.update({where:{id:carol.id},data:{role:'MOD'}});
            await prisma.profile.update({where:{userId:carol.id},data:{isPublic:false}});
            expect((await call('/community/rooms',alice)).data.people).toContainEqual(expect.objectContaining({id:carol.nostrPubkey,staff:false,unlisted:true}));
            const own=(await call('/community/rooms',carol)).data.people.find((p:{id:string})=>p.id===carol.nostrPubkey);
            expect(own).toMatchObject({staff:true});
            expect(own).not.toHaveProperty('unlisted');
            expect((await call('/community/profile',carol)).data.profile).toBeNull();
        } finally {
            mocked.mockRestore();
            await prisma.user.update({where:{id:carol.id},data:{role:'MEMBER'}});
            await prisma.profile.update({where:{userId:carol.id},data:{name:'Carol',avatar:'',title:'',location:'',privacy:'{}',isPublic:true}});
        }
    });
    it('saves a hosted post and a personal-signer reply and deduplicates a retry',async()=>{
        const body=message('See you on Wednesday');
        const first=await call('/community/rooms/general-chat/send',alice,body);
        expect(first.status).toBe(200);
        expect((await call('/community/rooms/general-chat/send',alice,body)).data.id).toBe(first.data.id);
        const reply={...message('I will be there'),parent:first.data.id};
        const prepare=await call('/community/rooms/general-chat/prepare',carol,reply);
        expect(prepare.status).toBe(200);
        expect((await call('/community/rooms/general-chat/send',carol,{...reply,seal:finalizeEvent(prepare.data,carol.sk)})).status).toBe(200);
        const history=await call('/community/history?view=channels',bob);
        expect(history.data.messages).toHaveLength(2);
        expect(history.data.messages).toContainEqual(expect.objectContaining({content:reply.content,parent:first.data.id}));
        const row=await prisma.communityMessage.findUniqueOrThrow({where:{id:first.data.id}});
        expect(row.envelope).not.toContain(body.content);
    });
    it('allows DMs only between mutual follows, retains old private mail, and allows notes to self',async()=>{
        const direct='/community/direct';
        expect((await call('/messages',alice,{})).status).toBe(410);
        const outgoing={followerId:alice.id,followingId:bob.id};
        const incoming={followerId:bob.id,followingId:alice.id};
        const body={...message('A private message for Bob'),recipient:bob.nostrPubkey};
        expect((await call(direct,alice,body)).status).toBe(403);
        await prisma.follow.create({data:outgoing});
        expect((await call(direct,alice,body)).status).toBe(403);
        expect((await call(direct,bob,{...message('unsolicited'),recipient:alice.nostrPubkey})).status).toBe(403);
        expect((await call('/community/rooms?view=direct',alice)).data.people)
            .toContainEqual(expect.objectContaining({id:bob.nostrPubkey,userId:bob.id,following:true,followsYou:false}));
        await prisma.follow.create({data:incoming});
        const r=await call(direct,alice,body);
        expect(r.status).toBe(200);
        expect((await call(direct,alice,body)).data.id).toBe(r.data.id);
        const notices = await prisma.notification.findMany({where:{type:'NEW_MESSAGE'}});
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({userId:bob.id,isRead:false,title:alice.name});
        const preview = {ids:[r.data.id]};
        expect((await call('/community/direct/previews',bob,preview)).data.messages).toEqual([{id:r.data.id,content:body.content}]);
        expect((await call('/community/direct/previews',alice,preview)).data.messages).toEqual([]);
        expect((await call('/community/direct/previews',carol,preview)).data.messages).toEqual([]);
        expect(JSON.stringify(notices)).not.toContain(body.content);
        const link = '/messages?contact='+alice.id;
        expect(push.mock.calls).toEqual([[bob.id,expect.objectContaining({badge:1,url:link})]]);
        expect(JSON.stringify(push.mock.calls)).not.toContain(body.content);
        expect((await call('/community/history?view=direct',bob)).data.messages[0].unread).toBe(true);
        const read = {ids:[r.data.id]};
        expect((await call('/community/direct/read',alice,read)).data.read).toBe(0);
        expect((await call('/community/direct/read',guest,read)).status).toBe(403);
        expect((await call('/community/direct/read',bob,read)).data.read).toBe(1);
        expect((await call('/community/direct/read',bob,read)).data.read).toBe(0);
        expect(push.mock.calls.at(-1)).toEqual([bob.id,{badge:0}]);
        expect((await call('/community/history?view=direct',bob)).data.messages[0].unread).toBe(false);
        expect((await call(direct,alice,body)).data.id).toBe(r.data.id);
        expect(push).toHaveBeenCalledTimes(2);
        for (const who of [alice,bob]) {
            expect((await call('/community/history?view=direct',who)).data.messages[0].content).toBe(body.content);
        }
        expect((await call('/community/history?view=direct',carol)).data.messages).toHaveLength(0);
        const row=await prisma.communityMessage.findUniqueOrThrow({where:{id:r.data.id}});
        expect(row.envelope+row.senderCopy).not.toContain(body.content);
        await prisma.follow.deleteMany({where:incoming});
        expect((await call(direct,alice,{...message('after unfollow'),recipient:bob.nostrPubkey})).status).toBe(403);
        expect((await call('/community/history?view=direct',alice)).data.messages[0].content).toBe(body.content);
        await prisma.follow.create({data:incoming});
        await prisma.block.create({data:{blockerId:bob.id,blockedId:alice.id}});
        expect((await call(direct,alice,body)).status).toBe(403);
        expect((await call('/community/history?view=direct',alice)).data.messages).toHaveLength(0);
        expect((await call('/community/rooms?view=direct',bob)).data.people.map((p:{id:string})=>p.id)).not.toContain(alice.nostrPubkey);
        await prisma.block.deleteMany({where:{blockerId:bob.id,blockedId:alice.id}});
        await prisma.follow.deleteMany({where:{OR:[outgoing,incoming]}});
        expect((await call(direct,alice,{...message('My note'),recipient:alice.nostrPubkey})).status).toBe(200);
        expect((await call('/community/history?view=direct',alice)).data.messages[0].content).toBe('My note');
        expect(await prisma.notification.count({where:{userId:alice.id,type:'NEW_MESSAGE'}})).toBe(0);
        expect(push).toHaveBeenCalledTimes(2);
        expect((await call(direct,bob,{...message('hello'),recipient:guest.nostrPubkey})).status).toBe(403);
    });
    it('delivers a separately signed Nostr message without needing the sender key', async () => {
        const {nonce, ms, content} = message('Sent with a personal signer');
        const event = {kind:14, content, created_at: Math.floor(ms/1000), tags:[['p',bob.nostrPubkey],['client',nonce]]};
        const incoming = wrapEvent(event, carol.sk, bob.nostrPubkey);
        const outgoing = wrapEvent(event, carol.sk, carol.nostrPubkey);
        await prisma.follow.createMany({data:[{followerId:carol.id,followingId:bob.id},{followerId:bob.id,followingId:carol.id}]});
        const result = await call('/community/direct', carol, {nonce,ms,recipient:bob.nostrPubkey,incoming,outgoing});
        expect(result.status).toBe(200);
        const sender = (await call('/community/history?view=direct',carol)).data.messages[0];
        expect(sender.content).toBeUndefined();
        expect(unwrapEvent(sender.envelope,carol.sk).content).toBe(content);
        const receiver = (await call('/community/history?view=direct',bob)).data.messages[0];
        expect(receiver.content).toBe(content);
    });
    it('keeps a muted DM in the inbox and marks only messages the recipient opened', async () => {
        await prisma.userSettings.upsert({where:{userId:bob.id},create:{userId:bob.id,notifyMessages:false},update:{notifyMessages:false}});
        push.mockClear();
        const send = await call('/community/direct',carol,{...message('Muted private'),recipient:bob.nostrPubkey,
            content:undefined, incoming:wrapEvent({kind:14,content:'private',tags:[['p',bob.nostrPubkey]],created_at:1},carol.sk,bob.nostrPubkey),
            outgoing:wrapEvent({kind:14,content:'private',tags:[['p',bob.nostrPubkey]],created_at:1},carol.sk,carol.nostrPubkey)});
        expect(send.status).toBe(200);
        expect(push.mock.calls.filter(([,p])=>'title' in p)).toHaveLength(0);
        expect(await prisma.notification.count({where:{userId:bob.id,type:'NEW_MESSAGE',isRead:false}})).toBe(2);
        await call('/community/direct/read',bob,{ids:[send.data.id]});
        expect(push.mock.calls.at(-1)).toEqual([bob.id,{badge:1}]);
        await prisma.userSettings.update({where:{userId:bob.id},data:{notifyMessages:true}});
    });
    it('invites mutual friends and seals each group message only to the current joined roster', async()=>{
        const owner=await identity('Group owner');
        const first=await identity('Early friend',false);
        const later=await identity('Later friend',false);
        const outsider=await identity('Other member');
        grant(alice,bob,carol,owner,first,later,outsider);
        const path='/community/groups';
        const rooms='/community/rooms?view=direct&groups=1';
        const history='/community/history?view=direct&groups=1';
        const create={nonce:randomUUID(),name:'Saturday meetup',friends:[first.nostrPubkey,later.nostrPubkey]};
        try {
            expect((await call(path,owner,create)).status).toBe(403);
            for (const person of [first,later]) await prisma.follow.createMany({data:[
                {followerId:owner.id,followingId:person.id},{followerId:person.id,followingId:owner.id},
            ]});
            const result=await call(path,owner,create);
            expect(result.status).toBe(200);
            const {id}=result.data;
            const endpoint=path+'/'+id;
            expect((await call(path,owner,create)).data.id).toBe(id);
            expect((await call(rooms,first)).data.groups).toContainEqual(expect.objectContaining({id,state:'invited',canSend:false}));
            expect((await call(rooms,outsider)).data.groups).toHaveLength(0);
            expect((await call(endpoint+'/membership',outsider,{action:'join'})).status).toBe(404);
            expect((await call(endpoint+'/membership',first,{action:'join'})).status).toBe(200);
            const promote={person:first.nostrPubkey,role:'owner'};
            expect((await call(endpoint+'/role',first,promote)).status).toBe(403);
            expect((await call(endpoint+'/role',owner,{person:owner.nostrPubkey,role:'member'})).status).toBe(409);
            expect((await call(endpoint+'/invite',first,{friends:[outsider.nostrPubkey]})).status).toBe(403);
            expect((await call(endpoint+'/role',owner,promote)).status).toBe(200);
            expect(await prisma.privateChatMember.count({where:{groupId:id,role:'owner'}})).toBe(2);
            const keys=[owner.nostrPubkey,first.nostrPubkey].sort();
            const body={...message('Before the third person joins'),recipients:keys};
            expect((await call(endpoint+'/send',later,body)).status).toBe(403);
            expect((await call(endpoint+'/send',owner,body)).status).toBe(200);
            expect((await call(endpoint+'/send',owner,body)).status).toBe(200);
            const stored=await prisma.communityMessage.findMany({where:{channel:id}});
            expect(stored).toHaveLength(2);
            expect(JSON.stringify(stored)).not.toContain(body.content);
            const early=(await call(history,first)).data.messages[0];
            expect(early).toMatchObject({room:id,recipient:first.nostrPubkey,unread:true});
            expect(unwrapEvent(early.envelope,first.sk).content).toBe(body.content);
            expect(()=>unwrapEvent(early.envelope,later.sk)).toThrow();
            const firstInbox=(await call(history,first)).data.directory.inbox;
            expect(firstInbox[id]).toMatchObject({unread:1});
            expect((await call('/community/inbox/read',outsider,{room:id})).status).toBe(404);
            expect((await call('/community/inbox/read',first,{room:id})).data.read).toBe(1);
            expect((await call(history,first)).data.directory.inbox[id].unread).toBe(0);
            expect((await call(history,later)).data.messages).toHaveLength(0);
            expect((await call('/community/history?view=direct',first)).data.messages).toHaveLength(0);
            expect((await call(endpoint+'/membership',later,{action:'join'})).status).toBe(200);
            expect((await call(history,later)).data.messages).toHaveLength(0);
            expect((await call(endpoint+'/send',owner,{...body,nonce:randomUUID()})).status).toBe(409);
            const recipients=[...keys,later.nostrPubkey].sort();
            const rumor={kind:14,content:'Signed with my own key',created_at:1710000000,tags:[...recipients.map(k=>['p',k]),['group',id]]};
            const signed={nonce:randomUUID(),ms:Date.now(),recipients,copies:recipients.map(k=>wrapEvent(rumor,first.sk,k))};
            expect((await call(endpoint+'/send',first,{...signed,copies:[signed.copies[1],...signed.copies.slice(1)]})).status).toBe(400);
            expect((await call(endpoint+'/send',first,signed)).status).toBe(200);
            expect((await call(history,owner)).data.messages).toContainEqual(expect.objectContaining({room:id,content:rumor.content}));
            const received=(await call(history,later)).data.messages;
            expect(received).toHaveLength(1);
            expect(unwrapEvent(received[0].envelope,later.sk).content).toBe(rumor.content);
            expect((await call('/community/direct/read',later,{ids:[received[0].id]})).data.read).toBe(1);
            const notifications=await prisma.notification.findMany({where:{userId:later.id}});
            expect(notifications).toHaveLength(2);
            expect(JSON.stringify(notifications)).not.toContain(rumor.content);
            expect(notifications.every(n=>JSON.parse(n.data).link==='/messages?group='+id)).toBe(true);
            await prisma.block.create({data:{blockerId:later.id,blockedId:first.id}});
            // A block leaves the two out of each other's messages; the group keeps working for both.
            expect((await call(endpoint+'/send',first,{...signed,nonce:randomUUID()})).status).toBe(409);
            const apart=[owner.nostrPubkey,first.nostrPubkey].sort();
            expect((await call(rooms,first)).data.groups).toContainEqual(expect.objectContaining({id,recipients:apart,canSend:true}));
            const quiet={kind:14,content:'Only the owner gets this one',created_at:1710000100,tags:[...apart.map(k=>['p',k]),['group',id]]};
            expect((await call(endpoint+'/send',first,{nonce:randomUUID(),ms:Date.now(),recipients:apart,copies:apart.map(k=>wrapEvent(quiet,first.sk,k))})).status).toBe(200);
            expect((await call(history,owner)).data.messages).toContainEqual(expect.objectContaining({room:id,content:quiet.content}));
            expect((await call(history,later)).data.messages).toHaveLength(0);
            // An older block between two members doesn't stop the group inviting someone else.
            await prisma.follow.createMany({data:[{followerId:owner.id,followingId:outsider.id},{followerId:outsider.id,followingId:owner.id}]});
            expect((await call(endpoint+'/invite',owner,{friends:[outsider.nostrPubkey]})).status).toBe(200);
            expect((await call(endpoint+'/membership',later,{action:'leave'})).status).toBe(200);
            expect((await call(endpoint+'/membership',later,{action:'join'})).status).toBe(404);
            expect((await call(rooms,later)).data.groups).toHaveLength(0);
            expect((await call(endpoint+'/send',owner,{...body,nonce:randomUUID()})).status).toBe(200);
            expect((await call(history,later)).data.messages).toHaveLength(0);
            expect((await call(history,outsider)).data.messages).toHaveLength(0);
            // Owners can take people out: a member, and an invitation.
            expect((await call(endpoint+'/role',owner,{person:first.nostrPubkey,role:'member'})).status).toBe(200);
            expect((await call(endpoint+'/remove',first,{person:owner.nostrPubkey})).status).toBe(403);
            expect((await call(endpoint+'/remove',owner,{person:later.nostrPubkey})).status).toBe(404);
            expect((await call(endpoint+'/remove',owner,{person:outsider.nostrPubkey})).status).toBe(200);
            expect((await call(endpoint+'/remove',owner,{person:first.nostrPubkey})).status).toBe(200);
            expect((await call(rooms,first)).data.groups).toHaveLength(0);
            expect((await call(rooms,outsider)).data.groups).toHaveLength(0);
            expect((await call(endpoint+'/membership',first,{action:'join'})).status).toBe(404);
        } finally {grant(alice,bob,carol);}
    });
    it('lets community admins manage channels and moderators curate posts without granting access to private mail', async()=>{
        const elevated=[{pubkey:alice.nostrPubkey,kind:'granted',communityAdmin:true}, ...[bob,carol].map(p=>({pubkey:p.nostrPubkey,kind:'granted'}))];
        fs.writeFileSync(env.grants,JSON.stringify(elevated));
        await prisma.user.update({where:{id:carol.id},data:{role:'MOD'}});
        try {
            const manage='/community/manage/';
            const group={name:'Local groups',position:35};
            expect((await call(manage+'categories',bob,group)).status).toBe(403);
            expect((await call(manage+'categories',carol,group)).status).toBe(403);
            const category=await call(manage+'categories',alice,group);
            expect(category.status).toBe(201);
            const categoryId=category.data.id;
            const move=manage+'channels/business/move';
            const target={revision:0,categoryId,beforeId:null};
            expect((await call(move,bob,target)).status).toBe(403);
            expect((await call(move,carol,target)).status).toBe(403);
            expect((await call(move,alice,{...target,beforeId:'introductions'})).status).toBe(409);
            expect((await call(move,alice,target)).status).toBe(200);
            expect((await call(move,alice,target)).status).toBe(200);
            expect((await call(move,alice,{...target,categoryId:'topics'})).status).toBe(409);
            const moved=await prisma.communityChannel.findUniqueOrThrow({where:{id:'business'}});
            expect(moved.categoryId).toBe(categoryId);
            expect((await call(move,alice,{revision:moved.revision,categoryId:'topics',beforeId:'building-projects'})).status).toBe(200);
            const directory=(await call('/community/rooms',bob)).data;
            expect(directory.rooms.filter((r:{categoryId:string})=>r.categoryId==='topics').map((r:{id:string})=>r.id)).toEqual(['farms','business','building-projects']);
            expect((await call(manage+'categories/'+categoryId,alice,{...group,name:'Chapters',revision:0})).status).toBe(200);
            const fields={categoryId,position:1,name:'chapter-news',topic:'Chapter news',staffOnly:false,readOnly:true};
            expect((await call(manage+'channels',alice,{...fields,icon:'unknown'})).status).toBe(400);
            const created=await call(manage+'channels',alice,{...fields,icon:'book-club'});
            expect(created.data.icon).toBe('book-club');
            expect(created.status).toBe(201);
            const room=created.data.id, path='/community/rooms/'+room, edit=manage+'channels/'+room;
            expect((await call('/community/rooms',bob)).data.rooms).toContainEqual(expect.objectContaining({id:room,topic:'Chapter news',icon:'book-club'}));
            expect((await call(path+'/send',bob,message('denied'))).status).toBe(403);
            expect((await call(path+'/prepare',bob,message('denied'))).status).toBe(403);
            const root=(await call(path+'/send',alice,message('Meet at the entrance'))).data.id;
            const bytes=Buffer.from('opaque image bytes for a channel attachment');
            const upload=await fetch(url+'/community/attachments',{method:'POST',headers:{
                Authorization:'Bearer '+carol.token,'Content-Type':'application/octet-stream',
            },body:bytes});
            expect(upload.status).toBe(200);
            const file=await upload.json() as {id:string;url:string};
            const download=(who:Person)=>fetch(url+'/community/attachments/'+file.id,{headers:{Authorization:'Bearer '+who.token}});
            expect((await download(bob)).status).toBe(404);
            const description=['description','Meet at the front entrance'];
            const attachment={nonce:randomUUID(),ms:Date.now(),parent:root,attachmentId:file.id,fileTags:[
                ['x',file.id],['encryption-algorithm','aes-gcm'],['decryption-key','2'.repeat(64)],['decryption-nonce','3'.repeat(24)],
                ['file-type','image/jpeg'],['name','Entrance.jpg'],description,
            ]};
            expect((await call(path+'/send',bob,attachment)).status).toBe(403);
            expect((await call(path+'/send',alice,attachment)).status).toBe(409);
            const prepared=await call(path+'/prepare',carol,attachment);
            expect(prepared.status).toBe(200);
            const sent=await call(path+'/send',carol,{...attachment,seal:finalizeEvent(prepared.data,carol.sk)});
            expect(sent.status).toBe(200);
            const reply=sent.data.id;
            const history=(await call('/community/history?view=channels',bob)).data.messages;
            expect(history).toContainEqual(expect.objectContaining({
                id:reply,parent:root,attachmentId:file.id,fileTags:expect.arrayContaining([description]),
            }));
            expect(Buffer.from(await (await download(bob)).arrayBuffer())).toEqual(bytes);
            expect((await download(guest)).status).toBe(403);
            await prisma.block.create({data:{blockerId:bob.id,blockedId:carol.id}});
            try { expect((await download(bob)).status).toBe(404); }
            finally { await prisma.block.deleteMany({where:{blockerId:bob.id,blockedId:carol.id}}); }
            const moderate='/community/moderation/'+room+'/'+root;
            expect((await call(moderate,bob,{action:'remove'})).status).toBe(403);
            expect((await call(moderate,carol,{action:'pin'})).status).toBe(200);
            expect((await call(path+'/pins',bob)).data.messages[0].id).toBe(root);
            expect((await call(moderate,carol,{action:'unpin'})).status).toBe(200);
            expect((await call(path+'/pins',bob)).data.messages).toHaveLength(0);
            await call(moderate,alice,{action:'pin'});
            const changed={...fields,staffOnly:true,name:'private-announcements',archived:false,revision:0};
            expect((await call(edit,alice,changed)).status).toBe(200);
            expect((await prisma.communityChannel.findUniqueOrThrow({where:{id:room}})).icon).toBe('book-club');
            expect((await download(bob)).status).toBe(404);
            expect((await download(alice)).status).toBe(200);
            expect((await call('/community/attachments/'+file.id+'/received',alice,{messageId:reply})).status).toBe(404);
            await prisma.chatAttachment.update({where:{id:file.id},data:{expiresAt:new Date(Date.now()-1000)}});
            expect((await download(alice)).status).toBe(410);
            await sweepChatDelivery();
            expect((await prisma.chatAttachment.findUniqueOrThrow({where:{id:file.id}})).size).toBe(0);
            expect((await call(edit,alice,changed)).status).toBe(409);
            expect((await call(path+'/pins',bob)).status).toBe(404);
            expect((await call('/community/history',bob)).data.messages.map((m:{id:string})=>m.id)).not.toContain(root);
            expect((await call(path+'/send',bob,message('hidden'))).status).toBe(404);
            expect((await call(edit,alice,{...changed,revision:1,archived:true})).status).toBe(200);
            expect((await download(alice)).status).toBe(404);
            expect((await call(path+'/pins',alice)).status).toBe(404);
            expect((await call('/community/rooms',alice)).data.archivedRooms).toEqual(expect.arrayContaining([expect.objectContaining({id:room}), expect.objectContaining({id:'events'})]));
            expect((await call(edit,alice,{...changed,revision:2})).status).toBe(200);
            expect((await call(path+'/pins',alice)).data.messages[0].content).toBe('Meet at the entrance');
            expect((await call(moderate,carol,{action:'remove'})).status).toBe(200);
            expect((await download(alice)).status).toBe(404);
            expect((await call(path+'/pins',alice)).data.messages).toHaveLength(0);
            expect((await call('/community/history',alice)).data.messages.filter((m:{id:string})=>[root,reply].includes(m.id))).toHaveLength(0);
            expect((await call(path+'/send',alice,{...message('removed'),parent:root})).status).toBe(409);
            expect((await call('/community/moderation/direct/'+root,alice,{action:'remove'})).status).toBe(404);
            expect((await call('/community/rooms',carol)).data.permissions).toEqual({manage:false,moderate:true});
        } finally {await prisma.user.update({where:{id:carol.id},data:{role:'MEMBER'}}); grant(alice,bob,carol);}
    });
    it('appends categories, preserves tied legacy order on rename, and moves a category with its channels',async()=>{
        fs.writeFileSync(env.grants,JSON.stringify([{pubkey:alice.nostrPubkey,kind:'granted',communityAdmin:true},{pubkey:bob.nostrPubkey,kind:'granted'}]));
        const base='/community/manage/categories';
        const directory=async()=>(await call('/community/rooms',alice)).data.categories as {id:string;revision:number}[];
        const ids=async()=>(await directory()).map(c=>c.id);
        try {
            const added=await call(base,alice,{name:'Last group'});
            expect(added.status).toBe(201);
            const last=added.data.id;
            expect((await ids()).at(-1)).toBe(last);
            const tied=await call(base,alice,{name:'Adjacent group',position:added.data.position});
            const before=await ids();
            expect(before.at(-2)).toBe(tied.data.id);
            expect((await call(base+'/'+last,alice,{name:'A renamed group',revision:0})).status).toBe(200);
            expect(await ids()).toEqual(before);
            const move=base+'/general/move';
            const groups=await directory();
            const revision=groups.find(c=>c.id==='general')!.revision;
            const children=await prisma.communityChannel.findMany({where:{categoryId:'general'},orderBy:{id:'asc'}});
            const toEnd={revision,beforeId:null};
            expect((await call(move,bob,toEnd)).status).toBe(403);
            expect((await call(move,alice,{revision,beforeId:'missing'})).status).toBe(409);
            expect((await call(move,alice,toEnd)).status).toBe(200);
            expect((await call(move,alice,toEnd)).status).toBe(200);
            expect(await ids()).toEqual([...before.filter(id=>id!=='general'),'general']);
            expect((await call(move,alice,{revision,beforeId:before[1]})).status).toBe(409);
            expect(await prisma.communityChannel.findMany({where:{categoryId:'general'},orderBy:{id:'asc'}})).toEqual(children);
        } finally {grant(alice,bob,carol);}
    });
    it('enforces the independent channel, private message and wallet switches at their API entry points', async () => {
        try {
            await setFlags({ messages: false, wallet: false, community: true });
            expect((await call('/community/history?view=direct',alice)).status).toBe(404);
            expect((await call('/community/groups',alice,{})).status).toBe(404);
            expect((await call('/community/rooms',alice)).status).toBe(200);
            expect((await call('/satlantis-wallet/'+alice.nostrPubkey+'/history',alice)).status).toBe(404);
            await setFlags({ messages: true, community: false });
            expect((await call('/community/history',alice)).status).toBe(404);
            expect((await call('/community/rooms/general-chat/send?view=direct',alice,{})).status).toBe(404);
            const direct = await call('/community/rooms?view=direct',alice);
            expect(direct.status).toBe(200);
            expect(direct.data.rooms).toEqual([]);
        } finally { await setFlags({messages:true,wallet:true,community:true}); }
    });
    it('keeps a roster outage distinct from an authoritative membership denial', async () => {
        vi.stubEnv('SATLANTIS_ROSTER_KEY_FILE', '/fixture/unavailable');
        try {
            const response = await call('/community/rooms',guest);
            expect(response.status).toBe(503);
            expect(response.data.reason).toBe('membership_unavailable');
            expect((await call('/community/rooms',alice)).status).toBe(200);
        } finally { vi.unstubAllEnvs(); }
        expect((await call('/community/rooms',guest)).status).toBe(403);
    });
    it('checks current grants on an existing session and expires paid grants',async()=>{
        grant(alice,carol);
        expect((await call('/community/history?view=direct',bob)).status).toBe(403);
        const identity={nostrPubkey:bob.nostrPubkey};
        fs.writeFileSync(env.grants,JSON.stringify([{kind:'paid',pubkey:bob.nostrPubkey,until:'2027-01-01'}]));
        expect(hasMembership(identity,Date.parse('2026-12-01'))).toBe(true);
        expect(hasMembership(identity,Date.parse('2027-01-01'))).toBe(false);
        fs.writeFileSync(env.grants,JSON.stringify([{kind:'granted',pubkey:alice.nostrPubkey,email:'bob@example.test'}]));
        expect(hasMembership({...identity,email:'bob@example.test'})).toBe(false);
        expect(hasMembership({nostrPubkey:alice.nostrPubkey})).toBe(true);
        fs.writeFileSync(env.grants,'invalid');
        expect(hasMembership(identity)).toBe(false);
    });
    it('removes a deleted account’s posts and private copies', async () => {
        const suspended = await identity('Suspended co-owner');
        await prisma.user.update({where:{id:suspended.id},data:{isBanned:true}});
        const group = await prisma.privateChatGroup.create({ data: {
            id: 'delete-account-group', name: 'Planning', founder: bob.nostrPubkey, members: { create: [
                { userId: suspended.id, state: 'joined', role: 'owner' },
                { userId: bob.id, state: 'joined', role: 'owner' },
                { userId: alice.id, state: 'joined', role: 'admin', invitedBy: bob.nostrPubkey },
                { userId: carol.id, state: 'invited', invitedBy: bob.nostrPubkey },
            ] },
        } });
        await deleteAccount(bob.id, {notify:false, retract:false});
        const surviving = await prisma.privateChatGroup.findUniqueOrThrow({where:{id:group.id},include:{members:true}});
        expect(surviving.founder).toBe('');
        expect(surviving.members).toHaveLength(3);
        expect(surviving.members).toEqual(expect.arrayContaining([
            expect.objectContaining({userId:alice.id,role:'owner',invitedBy:null}),
            expect.objectContaining({userId:carol.id,state:'left',invitedBy:null}),
        ]));
        expect(await prisma.communityMessage.count({where:{ OR:[{author:bob.nostrPubkey},{recipient:bob.nostrPubkey}] }})).toBe(0);
        expect((await call('/community/rooms',bob)).status).toBe(401);
    });
});

describe('Satlantis personal wallet on the private build', () => {
    it('shares the verified receiving address with eligible mutual friends and respects profile privacy', async () => {
        const originalGrants = fs.readFileSync(env.grants, 'utf8');
        grant(alice,carol);
        const realFetch = globalThis.fetch;
        const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== 'https://api-dev.satlantis.io') return realFetch(input, init);
            if (url.pathname === '/login/nostr') {
                return Response.json({ token: 'test-token', account: { id: 19, pubKey: alice.nostrPubkey } });
            }
            if (url.pathname === '/secure/wallet') {
                return Response.json({ accountId:19, balance:0, lightningAddress:'alice@satlantis.io' });
            }
            throw new Error('The contact flow should never send funds.');
        });
        const aliceBase = '/satlantis-wallet/' + alice.nostrPubkey;
        const carolBase = '/satlantis-wallet/' + carol.nostrPubkey;
        try {
            const list = () => call(carolBase + '/contacts',carol);
            expect((await call('/satlantis-wallet/'+guest.nostrPubkey+'/contacts',guest)).status).toBe(403);
            expect((await call(aliceBase+'/contacts',carol)).status).toBe(403);
            expect((await call(aliceBase+'/contacts/sharing',alice,{enabled:true})).status).toBe(428);
            expect((await call(aliceBase+'/session',alice,{})).status).toBe(200);
            expect((await call(aliceBase+'/contacts/sharing',alice,{enabled:true,address:'wrong@example.com'})).data.enabled).toBe(true);
            await prisma.follow.create({data:{followerId:carol.id,followingId:alice.id}});
            expect((await list()).data.contacts).toEqual([]);
            await prisma.follow.create({data:{followerId:alice.id,followingId:carol.id}});
            expect((await list()).data.contacts).toEqual([{id:alice.id,name:'Alice',avatar:'',address:'alice@satlantis.io'}]);
            expect((await call(carolBase+'/contacts?id='+alice.id,carol)).data.contacts).toHaveLength(1);
            await prisma.block.create({data:{blockerId:alice.id,blockedId:carol.id}});
            expect((await list()).data.contacts).toEqual([]);
            await prisma.block.deleteMany({where:{blockerId:alice.id,blockedId:carol.id}});
            expect((await call(aliceBase+'/contacts/sharing',alice,{enabled:false})).data.enabled).toBe(false);
            expect((await list()).data.contacts).toEqual([]);
            await prisma.profile.update({where:{userId:alice.id},data:{lightningAddress:'alice@wallet.example',privacy:'{"links":"ONLY_ME"}'}});
            expect((await list()).data.contacts).toEqual([]);
            await prisma.profile.update({where:{userId:alice.id},data:{privacy:'{"links":"MEMBERS"}'}});
            expect((await list()).data.contacts[0].address).toBe('alice@wallet.example');
            await prisma.follow.deleteMany({where:{followerId:alice.id,followingId:carol.id}});
            expect((await list()).data.contacts).toEqual([]);
        } finally {
            provider.mockRestore();
            fs.writeFileSync(env.grants, originalGrants);
        }
    });
    it('binds the partner wallet to the logged-in key and submits an invoice only once', async () => {
        const realFetch = globalThis.fetch;
        let logins = 0, payments = 0;
        let pending = false, uncertain = false;
        let balanceUsd: number | null = 12.34;
        const pubkey = guest.nostrPubkey;
        const zeroHash = '0'.repeat(64);
        const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== 'https://api-dev.satlantis.io') return realFetch(input, init);
            if (url.pathname === '/login/nostr') {
                logins++;
                const signed = JSON.parse(String(init?.body));
                return Response.json({ token: 'test-token', account: { id: 18, pubKey: signed.pubkey } });
            }
            expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-token');
            if (url.pathname === '/secure/wallet') return Response.json({ accountId: 18, balance: 18000, balanceUsd });
            if (url.pathname === '/secure/wallet/send') {
                payments++;
                if (uncertain) return Response.json({error:'Provider could not confirm the result'},{status:409});
                return Response.json({ status: pending ? 'pending' : 'completed', paymentHash: zeroHash });
            }
            throw new Error('Unexpected wallet path');
        });
        try {
            const base = '/satlantis-wallet/' + pubkey;
            expect((await call(base + '/session', undefined, {})).status).toBe(401);
            expect((await call(base + '/session', alice, {})).status).toBe(403);
            // A signed-in guest with a BIES-managed Nostr key opens their own wallet automatically.
            expect((await call(base + '/session', guest, {})).data).toMatchObject({ balance: 18000, balanceUsd: 12.34 });
            balanceUsd = null;
            expect((await call(base + '/session', guest, {})).data).toMatchObject({ balance: 18000, balanceUsd: null });
            expect(logins).toBe(1);
            const fakeInvoice = (hashWords: string) => 'lnbc10n1' + 'q'.repeat(7) + 'pp5' + hashWords + 'q'.repeat(110);
            const invoice = fakeInvoice('q'.repeat(52));
            expect((await call(base + '/pay', guest, { invoice })).data.paid).toBe(true);
            expect((await call(base + '/pay', guest, { invoice })).data.paid).toBe(true);
            expect(payments).toBe(1);
            pending = true;
            const second = fakeInvoice('p' + 'q'.repeat(51));
            expect((await call(base + '/pay', guest, { invoice: second })).status).toBe(503);
            expect((await call(base + '/pay', guest, { invoice: second })).status).toBe(503);
            expect(payments).toBe(2);
            uncertain=true;
            const third=fakeInvoice('z'+'q'.repeat(51));
            expect((await call(base+'/pay',guest,{invoice:third})).status).toBe(503);
            expect((await call(base+'/pay',guest,{invoice:third})).status).toBe(503);
            expect(payments).toBe(3);
            // A self-managed account needs proof from the active signer.
            const own = '/satlantis-wallet/' + carol.nostrPubkey + '/session';
            expect((await call(own, carol, {})).status).toBe(428);
            const template = { kind: 27236, created_at: Math.floor(Date.now()/1000), tags: [['auth','satlantis']], content: '{}' };
            expect((await call(own, carol, { proof: finalizeEvent(template, bob.sk) })).status).toBe(403);
            expect((await call(own, carol, { proof: finalizeEvent(template, carol.sk) })).status).toBe(200);
        } finally { provider.mockRestore(); }
    });
});
