import { Router, type Request } from 'express';
import { z } from 'zod';
import { getEventHash, type Event } from 'nostr-tools/pure';
import prisma from '../lib/prisma';
import { Prisma } from '@prisma/client';
import { directVisibility, grantedDisplayName, hasMembership, mutualFriend } from '../services/memberAccess';
import { hasProfileName, memberContactProfile, memberPreviewProfile, memberSenderName } from '../services/memberPreviewProfile';
import management, { channelDirectory, visibleChannels, permissions } from './communityManagement';
import { hash, roomRumor, roomSeal, roomWrap, readRoom, validRoomSeal, readDM } from '../services/communityChat';
import { openAsHostedUser, signAsHostedUser, wrapAsHostedUser } from '../services/hostedSigner.service';
import { parseEnvelope, validWrap } from '../utils/giftWrap';
import { deliverNotification, notificationsRead } from '../services/notification.service';
import { hiddenFromIds } from '../services/moderation.service';
import { privacyOf } from '../services/profilePrivacy';
import { releaseRetired, retireDelivered } from '../services/chatDelivery';
import { requireTerms, screenContent } from '../middleware/contentRules';
import { objectionableField, objectionableResponse } from '../services/contentFilter';
import { validate } from '../middleware/validate';
import { featureGate } from '../middleware/featureGate';
import { isEnabled } from '../services/featureFlags.service';
import rateLimit from 'express-rate-limit';

import { base, hex, wrapSchema, route } from './chatValidation';
import { directNotificationPreviews } from '../services/directNotification';
import { directInbox } from '../services/directInbox';
import groupRouter, { groupDirectory } from './privateGroups';

import attachmentRouter, { fileFields, fileUrl, hostedFileTags, requireOwnedAttachment } from './chatAttachments';
import callRouter from './audioCalls';

import communityAlertsRouter from './communityAlertPreferences';
import { queueBuildyReply } from '../services/buildyJobs';
import { channelNotices } from '../services/communityAlerts';
import { communityBot } from '../services/buildyWelcome';

const router = Router();
const postingLimit = rateLimit({
    windowMs: 60_000, max: 60, keyGenerator: req => req.user!.id,
    standardHeaders: true, legacyHeaders: false, message: { error: 'Please wait a moment before posting again' },
});
const roomPost = z.object({...base, ...fileFields, content:z.string().trim().min(1).max(2500).optional(),
    parent:hex.optional(), seal:wrapSchema.optional()}).refine(body=>
    body.attachmentId ? !!body.fileTags && body.content === undefined : !!body.content && !body.fileTags);
const dmPost = z.object({...base, ...fileFields, recipient:hex, content:z.string().trim().min(1).max(2500).optional(),
    incoming:wrapSchema.optional(), outgoing:wrapSchema.optional()});
async function directRecipient(db: Prisma.TransactionClient, senderId: string, pubkey: string) {
    const recipient = await db.user.findFirst({
        where: { nostrPubkey: pubkey, isBanned: false, deletedAt: null, ...directVisibility(senderId),
            OR: [{ id: senderId }, mutualFriend(senderId)],
        },
        select: { id: true, nostrPubkey: true, email: true },
    });
    return recipient && hasMembership(recipient) ? recipient : null;
}

type Person = { id: string; name: string; avatar: string; staff: boolean; userId?: string; bot?: boolean; unlisted?: boolean;
    role?: string; place?: string; following?: boolean; followsYou?: boolean };
const readPeople = async (me: NonNullable<Request['user']>, loadProfiles = false, direct = false) => {
    // A block hides both ways in channels too (moderation.service.ts), so a
    // member never sees posts they couldn't report. Staff still see everyone.
    const hidden = direct ? [] : await hiddenFromIds(me.id, { staff: permissions(me).moderate });
    const people = await prisma.user.findMany({
        where: { isBanned: false, deletedAt: null, ...(direct ? directVisibility(me.id) : { id: { notIn: hidden } }) },
        select: {
            id: true, email: true, nostrPubkey: true, isAdmin: true, role: true, profile: { select: { name: true, avatar: true, title: true, location: true, privacy: true, isPublic: true } },
            ...(direct && {
                followers: { where: { followerId: me.id }, select: { followerId: true } },
                following: { where: { followingId: me.id }, select: { followingId: true } },
            }),
        },
    });
    // Who is staff is for staff to know (profilePrivacy.ts): to other members they're members.
    const staffViewer = permissions(me).moderate;
    const list: Person[] = await Promise.all(people.filter(person => hasMembership(person)).map(async person => {
        // What they do and where, as on their profile, for member and contact rows.
        // The place follows their Settings → Privacy choice for location.
        const role = person.profile?.title.trim();
        const place = person.id === me.id || privacyOf(person.profile?.privacy).location === 'MEMBERS' ? person.profile?.location.trim() : '';
        return {
            id: person.nostrPubkey,
            ...await memberContactProfile(person, loadProfiles, person.id === me.id ? 'You' : 'BIES member'),
            staff: staffViewer && permissions(person).moderate,
            userId: person.id,
            // Hidden from Members: their posts still carry their name, but member lists leave them out.
            ...(person.id !== me.id && person.profile?.isPublic === false && { unlisted: true }),
            ...(role && { role }),
            ...(place && { place }),
            ...(direct && {
                following: Boolean(person.followers?.length),
                followsYou: Boolean(person.following?.length),
            }),
        };
    }));
    const bot = !direct && communityBot();
    if (bot) list.push(bot);
    return list;
};
/**
 * The people list as a member receives it. Someone hidden from Members
 * (unlisted) comes with only what puts their name on their posts (and the
 * staff badge, which only staff see): not what they do, where they are, or
 * their account. In Messages, someone the viewer follows or is followed by
 * keeps their account and follows too, so the chat with them opens and they
 * can be followed back.
 */
function shownPeople(people: Person[]) {
    return people.map((p) => {
        if (!p.unlisted) return p;
        const connected = p.following || p.followsYou;
        return { id: p.id, name: p.name, avatar: p.avatar, staff: p.staff, unlisted: true,
            ...(connected && { userId: p.userId, following: p.following, followsYou: p.followsYou }) };
    });
}
router.use((_req,res,next) => {res.set('Cache-Control','private, no-store'); next();});
const communityEnabled = featureGate('community');
const messagesEnabled = featureGate('messages');
// Channel alert settings (/alerts) are Community's too.
router.use(['/manage', '/moderation', '/alerts'], communityEnabled);
router.use(['/direct', '/inbox', '/groups'], messagesEnabled);
router.use('/calls', (req, res, next) => {
    if (req.method === 'POST' && /^\/[^/]+\/end\/?$/i.test(req.path)) return next();
    return messagesEnabled(req, res, next);
});
router.use(['/rooms', '/history'], (req, res, next) => {
    const direct = req.method === 'GET' && req.path === '/' && req.query.view === 'direct';
    return (direct ? messagesEnabled : communityEnabled)(req, res, next);
});
router.use('/alerts',communityAlertsRouter);
router.use('/attachments',attachmentRouter);
router.use('/calls',callRouter);
router.use('/manage', management);
router.use('/groups',postingLimit,requireTerms,groupRouter);
router.get('/profile', route(async (req,res) => {
    const user = req.user!;
    const profile = await prisma.profile.findUnique({where:{userId:user.id},select:{name:true}});
    if (hasProfileName(profile?.name)) { res.json({profile:null}); return; }
    const publicProfile = await memberPreviewProfile(user.nostrPubkey, true);
    const name = grantedDisplayName(user);
    res.json({profile:publicProfile || (name ? {name} : null)});
}));
router.get('/rooms', route(async (req,res) => {
    const people = await readPeople(req.user!, true, req.query.view === 'direct');
    const groups = req.query.groups === '1' && req.query.view === 'direct' ? await groupDirectory(req.user!, people) : [];
    const channels = req.query.view !== 'direct' || await isEnabled('community')
        ? await channelDirectory(req.user!) : { rooms: [], categories: [], permissions: { manage: false, moderate: false } };
    res.json({ ...channels, people: shownPeople(people), groups });
}));
router.post('/rooms/:room/:action', postingLimit, requireTerms, validate(roomPost), screenContent(['content']), route(async(req,res)=>{
    const me=req.user!, room=req.params.room;
    const channel = await prisma.communityChannel.findFirst({where:{id:room,...visibleChannels(me)}});
    if (!channel || !['prepare','send'].includes(req.params.action)) {res.sendStatus(404);return;}
    if (channel.readOnly && !permissions(me).moderate) {res.status(403).json({error:'Only staff can post here.'});return;}
    const {content,nonce,ms,seal,attachmentId,fileTags}=req.body as z.infer<typeof roomPost>;
    const tags=attachmentId ? hostedFileTags(attachmentId,fileTags) : undefined;
    const description=tags?.find(([key])=>key==='description')?.[1];
    const name=tags?.find(([key])=>key==='name')?.[1];
    const rejected=objectionableField({description,name});
    if(rejected) {res.status(422).json(objectionableResponse(rejected));return;}
    const parent=req.body.parent ? await prisma.communityMessage.findUnique({where:{id:req.body.parent}}) : null;
    if(req.body.parent && (!parent || parent.channel!==room || parent.removedAt || parent.parent)) {res.status(409).json({error:'The thread is unavailable'});return;}
    const rumor=roomRumor(room,me.nostrPubkey,attachmentId ? fileUrl(attachmentId) : content!,ms,nonce,parent || undefined,tags);
    const template=roomSeal(room,rumor);
    if(req.params.action==='prepare') {res.json(template);return;}
    const signed=seal || await signAsHostedUser(me.id,template,'server');
    if(!signed || !validRoomSeal(room,rumor,signed)) {res.status(403).json({error:'A signature from this account is required'});return;}
    const envelope = JSON.stringify(roomWrap(room,signed));
    const posted = await prisma.$transaction(async tx => {
        const current = await tx.communityChannel.findFirst({where:{id:room,revision:channel.revision,...visibleChannels(me)}});
        if (!current || (current.readOnly && !permissions(me).moderate) ||
            (parent && !await tx.communityMessage.count({where:{id:parent.id,removedAt:null}}))) return false;
        if (await tx.communityMessage.count({where:{id:rumor.id}})) return [];
        await requireOwnedAttachment(tx,me.id,attachmentId);
        await tx.communityMessage.upsert({where:{id:rumor.id},update:{},create:{id:rumor.id,channel:room,author:me.nostrPubkey,parent:parent?.id,envelope,attachmentId}});
        if (!parent && !attachmentId && content) await queueBuildyReply(tx,current,rumor.id,content);
        return channelNotices(tx,current,{id:rumor.id,author:me.nostrPubkey,senderId:me.id,text:content || ''});
    });
    if (!posted) {res.status(409).json({error:'This channel or thread changed. Refresh and try again.'});return;}
    await Promise.all(posted.map(notice=>deliverNotification(notice).catch(()=>console.warn('[Community] Channel notification delivery failed'))));
    res.json({id:rumor.id});
}));
// Opening a channel post means verifying three signatures and two decryptions.
// A stored post never changes, so each is opened once and kept (newest 5,000).
const openedPosts = new Map<string, ReturnType<typeof openChannelPost>>();
function readChannelPost(row: {id?:string; channel:string; envelope:string; attachmentId:string | null}) {
    if (!row.id) return openChannelPost(row);
    const key = row.id + ':' + row.channel;
    const kept = openedPosts.get(key);
    if (kept) { openedPosts.delete(key); openedPosts.set(key, kept); return kept; }
    const opened = openChannelPost(row);
    openedPosts.set(key, opened);
    if (openedPosts.size > 5000) openedPosts.delete(openedPosts.keys().next().value!);
    return opened;
}
function openChannelPost(row: {channel:string; envelope:string; attachmentId:string | null}) {
    try {
        const {content,tags}=readRoom(row.channel,row.envelope);
        if (row.attachmentId) {
            const label=tags.some(([key,value])=>key==='bies-media' && value==='voice') ? 'Voice message' : 'Attachment';
            return {content:label,fileTags:tags,attachmentId:row.attachmentId};
        }
        // A deleted attachment can leave the signed message behind.
        return {content:tags.some(([key])=>key==='bies-media') ? 'Attachment unavailable' : content};
    } catch { return {content:'This message could not be opened.'}; }
}
router.get('/rooms/:room/pins', route(async(req,res)=>{
    const me=req.user!, room=req.params.room;
    if (!await prisma.communityChannel.count({where:{id:room,...visibleChannels(me)}})) {res.sendStatus(404);return;}
    const people=await readPeople(me);
    const pins=await prisma.communityMessage.findMany({where:{channel:room,removedAt:null,pinnedAt:{not:null},author:{in:people.map(p=>p.id)}},orderBy:{pinnedAt:'desc'}});
    res.json({messages:pins.map(p=>({id:p.id,room,name:people.find(a=>a.id===p.author)?.name,content:readChannelPost(p).content}))});
}));
router.post('/moderation/:room/:id', postingLimit, requireTerms, route(async(req,res)=>{
    const me=req.user!, {room,id}=req.params;
    if (!permissions(me).moderate) {res.sendStatus(403);return;}
    const action=z.enum(['pin','unpin','remove']).safeParse(req.body?.action);
    if (!action.success || !hex.safeParse(id).success) {res.sendStatus(400);return;}
    const files:string[]=[];
    const result=await prisma.$transaction(async tx=>{
        if (!await tx.communityChannel.count({where:{id:room,...visibleChannels(me)}})) return 404;
        const post=await tx.communityMessage.findFirst({where:{id,channel:room,removedAt:null}});
        if (!post) return 404;
        if (action.data==='remove') {
            const removed=await tx.communityMessage.findMany({where:{channel:room,OR:[{id},{parent:id}],removedAt:null,attachmentId:{not:null}},select:{attachmentId:true}});
            await tx.communityMessage.updateMany({where:{channel:room,OR:[{id},{parent:id}],removedAt:null},data:{removedAt:new Date(),pinnedAt:null}});
            // A removed post's file stops taking space now, not after 30 days.
            for (const {attachmentId} of removed) if (attachmentId) { await retireDelivered(tx,attachmentId); files.push(attachmentId); }
        } else {
            if (post.parent) return 400;
            if (action.data==='pin' && !post.pinnedAt && await tx.communityMessage.count({where:{channel:room,pinnedAt:{not:null},removedAt:null}})>=50) return 409;
            await tx.communityMessage.update({where:{id},data:{pinnedAt:action.data==='pin' ? post.pinnedAt || new Date() : null}});
        }
        return 200;
    });
    if (result===409) {res.status(409).json({error:'This channel already has 50 pinned messages.'});return;}
    if (result!==200) {res.sendStatus(result);return;}
    for (const file of files) await releaseRetired(file).catch(()=>console.warn('[Community] Removed attachment will be released by the sweep'));
    await prisma.auditLog.create({data:{userId:me.id,action:'CHANNEL_POST_'+action.data.toUpperCase(),resource:'channel:'+room,
        metadata:JSON.stringify({messageId:id})}}).catch(()=>console.warn('[Community] Moderation audit entry failed'));
    res.json({saved:true});
}));
router.post('/direct',postingLimit,requireTerms,validate(dmPost),route(async(req,res)=>{
    const me=req.user!, {recipient, content, incoming, outgoing, nonce, ms, attachmentId, fileTags}=req.body as z.infer<typeof dmPost>;
    const friendshipRequired = () => res.status(403).json({ error: 'You can only message members who follow you back.' });
    if (!await directRecipient(prisma, me.id, recipient)) { friendshipRequired(); return; }
    const id=hash(me.nostrPubkey+':dm:'+nonce);
    let received=incoming, sent=outgoing;
    if(content!==undefined || fileTags!==undefined){
        const data={kind:attachmentId?15:14,pubkey:me.nostrPubkey,content:attachmentId?fileUrl(attachmentId):content!,created_at:Math.floor(ms/1000),
            tags:[['p',recipient],['client',nonce],...(attachmentId?hostedFileTags(attachmentId,fileTags):[])]};
        const rumor={...data,id:getEventHash(data)};
        const wraps=await wrapAsHostedUser(me.id,rumor,recipient===me.nostrPubkey?[recipient]:[recipient,me.nostrPubkey]);
        if(!wraps){res.sendStatus(403);return;}
        received=wraps[0];
        sent=wraps[wraps.length-1];
    }
    if(!received || !sent || !validWrap(received,recipient) || !validWrap(sent,me.nostrPubkey)){res.status(400).json({error:'Invalid message envelope'});return;}
    const senderName = await memberSenderName(me.id);
    const saved = await prisma.$transaction(async tx => {
        const friend = await directRecipient(tx, me.id, recipient);
        if (!friend) return null;
        // A retry can arrive after delivery or after the recipient cleared the alert.
        if (await tx.communityMessage.findUnique({where:{id},select:{id:true}})) return {};
        await requireOwnedAttachment(tx,me.id,attachmentId);
        await tx.communityMessage.create({data:{id,attachmentId,channel:'direct',author:me.nostrPubkey,recipient,envelope:JSON.stringify(received),senderCopy:JSON.stringify(sent)}});
        if (friend.id === me.id) return {};
        const notification = await tx.notification.create({data:{
            id:directNoticeId(id), userId:friend.id, type:'NEW_MESSAGE', title:senderName,
            body:attachmentId ? 'Sent an attachment.' : 'Sent you a message.',
            data:JSON.stringify({senderId:me.id, link:'/messages?contact='+encodeURIComponent(me.id)}),
        }});
        return {notification};
    });
    if (!saved) { friendshipRequired(); return; }
    if (saved.notification) await deliverNotification(saved.notification).catch(err => console.error('[Community] DM notification delivery failed:',err));
    res.json({id});
}));
function directNoticeId(id: string) { return 'dm-' + id; }

router.post('/direct/previews', validate(z.object({ids:z.array(hex).min(1).max(50)})), route(async(req,res)=>{
    res.json({messages:await directNotificationPreviews(req.user!,req.body.ids)});
}));

router.post('/direct/read', validate(z.object({ids:z.array(hex).min(1).max(250)})), route(async(req,res)=>{
    const userId = req.user!.id;
    const result = await prisma.notification.updateMany({
        where:{userId,type:'NEW_MESSAGE',isRead:false,id:{in:req.body.ids.map(directNoticeId)}},
        data:{isRead:true,readAt:new Date()},
    });
    if (result.count) await notificationsRead(userId);
    res.json({read:result.count});
}));
router.post('/inbox/read', validate(z.object({room:z.union([hex,z.string().regex(/^g-[a-f0-9]{64}$/)])})), route(async(req,res)=>{
    const {room}=req.body, me=req.user!;
    let link:string;
    if (room.startsWith('g-')) {
        if (!await prisma.privateChatMember.count({where:{groupId:room,userId:me.id,state:{not:'left'}}})) {res.sendStatus(404);return;}
        link='/messages?group='+room;
    } else {
        const peer=await prisma.user.findFirst({where:{nostrPubkey:room,...directVisibility(me.id)},select:{id:true}});
        if (!peer) {res.sendStatus(404);return;}
        link='/messages?contact='+peer.id;
    }
    const result=await prisma.notification.updateMany({where:{userId:me.id,isRead:false,type:'NEW_MESSAGE',data:{contains:JSON.stringify(link)}},data:{isRead:true,readAt:new Date()}});
    if (result.count) await notificationsRead(me.id);
    res.json({read:result.count});
}));
router.get('/history',route(async(req,res)=>{
    const me=req.user!, directOnly=req.query.view==='direct';
    const people=await readPeople(me, false, directOnly);
    const authors=people.map(p=>p.id);
    const directory=directOnly ? null : await channelDirectory(me);
    const channels=directory?.rooms.map(r=>r.id) || [];
    const groups = directOnly && req.query.groups === '1' ? await groupDirectory(me,people) : [];
    const joined = groups.filter(g=>g.state==='joined').map(g=>g.id);
    const visible:Prisma.CommunityMessageWhereInput={
        removedAt:null, author:{in:authors}, ...(directOnly ? {OR:[
            {channel:'direct',OR:[{recipient:me.nostrPubkey},{author:me.nostrPubkey,recipient:{in:authors}}]},
            {channel:{in:joined},recipient:me.nostrPubkey},
        ]} : {channel:{in:channels}}),
    };
    const latest=(where:Prisma.CommunityMessageWhereInput)=>prisma.communityMessage.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:250});
    // The open conversation (?room=) also gets its own newest 250, so a quiet
    // channel or chat isn't crowded out of the shared 250 by busier ones.
    const selected=typeof req.query.room==='string' ? req.query.room : '';
    const selection:Prisma.CommunityMessageWhereInput|undefined=!directOnly ? (channels.includes(selected) ? {channel:selected} : undefined)
        : joined.includes(selected) ? {channel:selected} : authors.includes(selected)
        ? {channel:'direct',OR:[{author:me.nostrPubkey,recipient:selected},{author:selected,recipient:me.nostrPubkey}]} : undefined;
    // Earlier messages of the open conversation (?before=<ms>:<id>, its oldest shown): that page only.
    const cursor=typeof req.query.before==='string' ? /^(\d{1,15}):([A-Za-z0-9_-]{1,200})$/.exec(req.query.before) : null;
    if (req.query.before!==undefined && (!cursor || !selection)) {res.status(400).json({error:'Earlier messages need an open conversation.'});return;}
    const at=cursor ? new Date(Number(cursor[1])) : null;
    const older:Prisma.CommunityMessageWhereInput[]=at ? [{OR:[{createdAt:{lt:at}},{createdAt:at,id:{lt:cursor![2]}}]}] : [];
    const [recent,thread,inbox]=await Promise.all([
        at ? [] : latest(visible),selection ? latest({AND:[visible,selection,...older]}) : [],
        !at && directOnly && req.query.groups==='1' ? directInbox(me.id,me.nostrPubkey,people,groups.map(g=>g.id)) : undefined,
    ]);
    res.set('Cache-Control','private, no-store');
    const rows=[...new Map([...recent,...thread].map(row=>[row.id,row])).values()];
    const unread = new Set(directOnly ? (await prisma.notification.findMany({
        where:{userId:me.id,isRead:false,id:{in:rows.filter(r=>r.recipient===me.nostrPubkey).map(r=>directNoticeId(r.id))}},
        select:{id:true},
    })).map(n=>n.id) : []);
    const isOwn=(row:typeof rows[number])=>row.channel==='direct' && row.author===me.nostrPubkey;
    const envelopes=directOnly ? rows.map(row=>parseEnvelope(isOwn(row)?row.senderCopy!:row.envelope)) : [];
    // Null for a member who keeps their own key: their app opens the envelopes.
    const opened=envelopes.length ? await openAsHostedUser(me.id,envelopes) : null;
    const messages=rows.flatMap<Record<string, unknown>>((row,i)=>{
        const info={id:row.id,room:row.channel,author:row.author,time:row.createdAt.getTime(),parent:row.parent,
            name:people.find(p=>p.id===row.author)?.name || row.author.slice(0,12)};
        if(!directOnly) return [{...info,pinned:!!row.pinnedAt,...readChannelPost(row)}];
        const group=row.channel!=='direct' ? row.channel : undefined;
        const room=group || (isOwn(row)?row.recipient!:row.author);
        const envelope=envelopes[i];
        if(envelope===undefined) return [];
        // Invalid ciphertext from a participant must not make the rest of the inbox unavailable.
        try {
            return [{...info,room,group,attachmentId:row.attachmentId || undefined,recipient:row.recipient,attachmentSaved:!!row.attachmentSavedAt,unread:unread.has(directNoticeId(row.id)), ...(opened ? readDM(opened[i],row.author,row.recipient!,group) : {envelope})}];}
        catch {return [];}
    });
    // `more`: the open conversation has earlier messages than these.
    res.json({messages,directory:{...directory,people:shownPeople(people),groups,inbox},more:thread.length===250});
}));
export default router;
