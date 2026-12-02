import { Router, type Request } from 'express';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { getEventHash, type Event } from 'nostr-tools/pure';
import prisma from '../lib/prisma';
import { hasMembership, mutualFriend } from '../services/memberAccess';
import { hash, hostedDM, hostedKey, validWrap } from '../services/communityChat';
import { deliverNotification, notificationsRead } from '../services/notification.service';
import { validate } from '../middleware/validate';
import { objectionableField, objectionableResponse } from '../services/contentFilter';
import { base, hex, route, wrapSchema } from './chatValidation';

import { fileFields, fileUrl, hostedFileTags, requireOwnedAttachment } from './chatAttachments';

const router = Router();
const maxMembers = 12; // One encrypted envelope per member, within the API's 1 MB request limit.
type Me = NonNullable<Request['user']>;
type DB = Prisma.TransactionClient;
const selectUser = {id:true, nostrPubkey:true, email:true, isBanned:true, deletedAt:true} as const;
const withMembers = {members:{where:{state:{not:'left'}},include:{user:{select:selectUser}}}} as const;
type Group = Prisma.PrivateChatGroupGetPayload<{include:typeof withMembers}>;

function eligible(user: Group['members'][number]['user']) {
    return !user.isBanned && !user.deletedAt && hasMembership(user);
}
function blocked(db:DB, ids:string[]) {
    return db.block.count({where:{blockerId:{in:ids},blockedId:{in:ids}}});
}
/** A block between someone joining (or invited) and anyone in the group; older blocks between members don't count. */
function blocksNewcomers(db:DB, newcomers:string[], everyone:string[]) {
    return db.block.count({where:{OR:[{blockerId:{in:newcomers},blockedId:{in:everyone}},{blockedId:{in:newcomers},blockerId:{in:everyone}}]}});
}
/** Who this member blocked or was blocked by: they're left out of each other's group delivery. */
async function apartFrom(db:DB|typeof prisma, userId:string) {
    const blocks=await db.block.findMany({where:{OR:[{blockerId:userId},{blockedId:userId}]},select:{blockerId:true,blockedId:true}});
    return new Set(blocks.map(b=>b.blockerId===userId?b.blockedId:b.blockerId));
}
function joined(group:Group) {
    return group.members.filter(m=>m.state==='joined' && eligible(m.user));
}
function sameKeys(a:string[], b:string[]) {
    return a.length===b.length && [...a].sort().every((key,i)=>key===b[i]);
}
function viewGroup(db:DB, id:string, userId:string) {
    return db.privateChatGroup.findFirst({where:{id,members:{some:{userId,state:{not:'left'}}}},include:withMembers});
}
export async function groupDirectory(me:Me, people:{id:string;following?:boolean;followsYou?:boolean}[]) {
    const rooms = await prisma.privateChatGroup.findMany({
        where:{members:{some:{userId:me.id,state:{not:'left'}}}}, include:withMembers,
    });
    const roster = new Map(people.map(p=>[p.id,p]));
    const apart = await apartFrom(prisma, me.id);
    return rooms.flatMap(g=>{
        const mine = g.members.find(m=>m.userId===me.id)!;
        const state = mine.state;
        const visible = g.members.filter(m=>roster.has(m.user.nostrPubkey));
        const inviter = roster.get(mine.invitedBy || g.founder);
        if (state==='invited' && (!inviter?.following || !inviter?.followsYou || visible.length!==g.members.length)) return [];
        // Members with a block between them and me don't get my messages (nor I theirs).
        const audience = joined(g).filter(m=>!apart.has(m.userId));
        const keys = audience.filter(m=>roster.has(m.user.nostrPubkey)).map(m=>m.user.nostrPubkey).sort();
        return [{id:g.id,name:g.name,group:true,state,founder:roster.has(g.founder) ? g.founder : undefined,role:mine.role,participants:visible.map(m=>({id:m.user.nostrPubkey,state:m.state,role:m.role})),
            recipients:keys,canSend:state==='joined' && keys.length===audience.length && keys.length>=2}];
    });
}
function groupNotice(id:string, userId:string, senderId:string, group:string, invite=false) {
    return {id:'dm-'+id,userId,type:'NEW_MESSAGE',title:invite?'Private group invitation':'New group message',
        body:invite?'A friend invited you to a private group.':'You have a new private group message.',
        data:JSON.stringify({senderId, link:'/messages?group='+group})};
}
const inviteId = (group:string, pubkey:string)=>hash(group+':invite:'+pubkey);
async function deliver(notices:Awaited<ReturnType<typeof prisma.notification.create>>[]) {
    await Promise.all(notices.map(n=>deliverNotification(n).catch(e=>console.error('[Community] Group notification delivery failed:',e))));
}
const create = z.object({nonce:z.string().uuid(), name:z.string().trim().min(1).max(64),
    friends:z.array(hex).min(1).max(maxMembers-1)});
router.post('/', validate(create), route(async(req,res)=>{
    const me=req.user!, {nonce,name,friends}=req.body as z.infer<typeof create>;
    const id='g-'+hash(me.nostrPubkey+':group:'+nonce);
    if (new Set(friends).size!==friends.length || friends.includes(me.nostrPubkey)) {res.sendStatus(400);return;}
    // The group's name shows in members' invitations and lists: the same word rules as everything else.
    const rejected=objectionableField({name});
    if (rejected) {res.status(422).json(objectionableResponse(rejected));return;}
    const notices=await prisma.$transaction(async tx=>{
        if (await tx.privateChatGroup.findUnique({where:{id}})) return [];
        const invited=await tx.user.findMany({where:{nostrPubkey:{in:friends},...mutualFriend(me.id)},select:selectUser});
        if (invited.length!==friends.length || !invited.every(eligible) || await blocked(tx,[me.id,...invited.map(u=>u.id)])) return null;
        await tx.privateChatGroup.create({data:{id,founder:me.nostrPubkey,name,members:{create:[
            {userId:me.id,state:'joined',role:'owner'},...invited.map(u=>({userId:u.id,state:'invited',invitedBy:me.nostrPubkey})),
        ]}}});
        return Promise.all(invited.map(u=>tx.notification.create({data:groupNotice(inviteId(id,u.nostrPubkey),u.id,me.id,id,true)})));
    });
    if (!notices) {res.status(403).json({error:'Some selected members cannot be invited to this group.'});return;}
    await deliver(notices);
    res.json({id});
}));

router.post('/:id/membership', validate(z.object({action:z.enum(['join','leave'])})), route(async(req,res)=>{
    const me=req.user!, id=req.params.id;
    const result=await prisma.$transaction(async tx=>{
        const group=await viewGroup(tx,id,me.id);
        if (!group) return {status:404,updated:[]};
        const mine=group.members.find(m=>m.userId===me.id)!;
        const joining=req.body.action==='join';
        if (!joining && mine.role==='owner' && group.members.some(m=>m.userId!==me.id && m.state==='joined') &&
            !group.members.some(m=>m.userId!==me.id && m.state==='joined' && m.role==='owner')) {
            return {status:409,updated:[]};
        }
        if (joining && mine.state==='joined') return {status:200,updated:[]};
        if (joining) {
            const inviter=await tx.user.findFirst({where:{nostrPubkey:mine.invitedBy || group.founder,...mutualFriend(me.id)},select:selectUser});
            const ids=group.members.map(m=>m.userId);
            if (!inviter || !eligible(inviter) || !group.members.some(m=>m.userId===inviter.id && m.state==='joined')
                || await blocksNewcomers(tx,[me.id],ids)) return {status:403,updated:[]};
        }
        await tx.privateChatMember.update({where:{groupId_userId:{groupId:id,userId:me.id}},data:{state:joining?'joined':'left'}});
        const updated=[me.id];
        if (!joining) {
            const invited = group.members.filter(m => m.state === 'invited' && (m.invitedBy || group.founder) === me.nostrPubkey);
            if (invited.length) {
                await tx.privateChatMember.updateMany({where:{groupId:id,userId:{in:invited.map(m=>m.userId)}},data:{state:'left'}});
                updated.push(...invited.map(m=>m.userId));
                await tx.notification.updateMany({where:{id:{in:invited.map(m=>'dm-'+inviteId(id,m.user.nostrPubkey))},isRead:false},data:{isRead:true,readAt:new Date()}});
            }
        }
        const where=joining ? {id:'dm-'+inviteId(id,me.nostrPubkey)} : {data:{contains:JSON.stringify('/messages?group='+id)}};
        await tx.notification.updateMany({where:{userId:me.id,type:'NEW_MESSAGE',isRead:false,...where},data:{isRead:true,readAt:new Date()}});
        return {status:200,updated};
    });
    if (result.status!==200) {res.status(result.status).json({error:result.status===409?'Choose another owner before leaving.':'This invitation is no longer available.'});return;}
    await Promise.all(result.updated.map(notificationsRead));
    res.json({saved:true});
}));

const roles = z.enum(['owner','admin','member']);
router.post('/:id/role', validate(z.object({person:hex,role:roles})), route(async(req,res)=>{
    const id = req.params.id;
    const result = await prisma.$transaction(async tx => {
        const group = await viewGroup(tx,id,req.user!.id);
        const actor = group?.members.find(m=>m.userId === req.user!.id);
        if (!group || actor?.state !== 'joined' || actor.role !== 'owner') return 403;
        const target = group.members.find(m=>m.user.nostrPubkey===req.body.person && m.state==='joined');
        if (!target) return 404;
        if (target.role==='owner' && req.body.role!=='owner' && !group.members.some(m=>m.userId!==target.userId && m.role==='owner' && m.state==='joined')) return 409;
        await tx.privateChatMember.update({where:{groupId_userId:{groupId:id,userId:target.userId}},data:{role:req.body.role}});
        return 200;
    });
    if (result!==200) {res.status(result).json({error:result===409?'Choose another owner first.':'Role change unavailable.'});return;}
    res.json({saved:true});
}));
router.post('/:id/invite', validate(z.object({friends:z.array(hex).min(1).max(maxMembers-1)})), route(async(req,res)=>{
    const id=req.params.id, me=req.user!, friends=[...new Set<string>(req.body.friends)];
    const notices=await prisma.$transaction(async tx=>{
        const group=await viewGroup(tx,id,me.id);
        const actor=group?.members.find(m=>m.userId===me.id);
        if (!group || actor?.state!=='joined' || !['owner','admin'].includes(actor.role)) return null;
        const keys=friends.filter(k=>!group.members.some(m=>m.user.nostrPubkey===k));
        if (keys.length+group.members.length > maxMembers) return null;
        const invited=await tx.user.findMany({where:{nostrPubkey:{in:keys},...mutualFriend(me.id)},select:selectUser});
        const newcomers=invited.map(u=>u.id);
        if(invited.length!==keys.length || !invited.every(eligible) || await blocksNewcomers(tx,newcomers,[...group.members.map(m=>m.userId),...newcomers])) return null;
        for (const user of invited) {
            const data={state:'invited',role:'member',invitedBy:me.nostrPubkey};
            await tx.privateChatMember.upsert({where:{groupId_userId:{groupId:id,userId:user.id}},create:{groupId:id,userId:user.id,...data},update:data});
        }
        return Promise.all(invited.map(u=>{
            const data=groupNotice(inviteId(id,u.nostrPubkey),u.id,me.id,id,true);
            return tx.notification.upsert({where:{id:data.id},create:data,update:{...data,isRead:false,readAt:null}});
        }));
    });
    if (!notices) {res.status(403).json({error:'These members cannot be invited to this group.'});return;}
    await deliver(notices);res.json({saved:true});
}));

// An owner takes someone out of the group (a member, an admin or another owner,
// or an invitation). Invitations they sent and haven't been answered go too.
router.post('/:id/remove', validate(z.object({person:hex})), route(async(req,res)=>{
    const id=req.params.id, me=req.user!;
    const result=await prisma.$transaction(async tx=>{
        const group=await viewGroup(tx,id,me.id);
        const actor=group?.members.find(m=>m.userId===me.id);
        if (!group || actor?.state!=='joined' || actor.role!=='owner') return {status:403,updated:[] as string[]};
        const target=group.members.find(m=>m.user.nostrPubkey===req.body.person && m.userId!==me.id);
        if (!target) return {status:404,updated:[] as string[]};
        const pending=group.members.filter(m=>m.state==='invited' && m.invitedBy===target.user.nostrPubkey);
        const gone=[target,...pending];
        await tx.privateChatMember.updateMany({where:{groupId:id,userId:{in:gone.map(m=>m.userId)}},data:{state:'left'}});
        await tx.notification.updateMany({where:{userId:{in:gone.map(m=>m.userId)},type:'NEW_MESSAGE',isRead:false,
            data:{contains:JSON.stringify('/messages?group='+id)}},data:{isRead:true,readAt:new Date()}});
        return {status:200,updated:gone.map(m=>m.userId)};
    });
    if (result.status!==200) {res.status(result.status).json({error:'Removing this member is unavailable.'});return;}
    await Promise.all(result.updated.map(notificationsRead));
    res.json({saved:true});
}));

const groupPost=z.object({...base,...fileFields,recipients:z.array(hex).min(2).max(maxMembers),
    content:z.string().trim().min(1).max(2500).optional(),copies:z.array(wrapSchema).min(2).max(maxMembers).optional()});
router.post('/:id/send', validate(groupPost), route(async(req,res)=>{
    const me=req.user!, groupId=req.params.id;
    const {nonce,ms,recipients,content,copies,attachmentId,fileTags}=req.body as z.infer<typeof groupPost>;
    const keys=[...recipients].sort();
    const copyId=(pk:string)=>hash(groupId+':'+me.nostrPubkey+':'+nonce+':'+pk);
    async function audience(db:DB) {
        const group=await viewGroup(db,groupId,me.id);
        if (!group || !group.members.some(m=>m.userId===me.id && m.state==='joined')) return null;
        // A block between me and a member leaves them out of this message, rather than stopping it.
        const apart=await apartFrom(db,me.id);
        return joined(group).filter(m=>!apart.has(m.userId));
    }
    const stale=()=>res.status(409).json({error:'The group membership changed. Review the members and send again.'});
    const initial=await audience(prisma);
    if (!initial) {res.sendStatus(403);return;}
    if (await prisma.communityMessage.count({where:{id:copyId(me.nostrPubkey)}})) {res.json({id:copyId(me.nostrPubkey)});return;}
    if (!sameKeys(initial.map(m=>m.user.nostrPubkey),keys)) {stale();return;}
    let envelopes:Event[]|undefined=copies;
    if (content!==undefined || fileTags!==undefined) {
        const sk=await hostedKey(me.id);
        if (!sk) {res.sendStatus(403);return;}
        try {
            const inner={kind:attachmentId?15:14,pubkey:me.nostrPubkey,created_at:Math.floor(ms/1000),content:attachmentId?fileUrl(attachmentId):content!,
                tags:[...keys.map(k=>['p',k]),['group',groupId],['client',nonce],...(attachmentId?hostedFileTags(attachmentId,fileTags):[])]};
            const rumor={...inner,id:getEventHash(inner)};
            envelopes=[];
            for (const k of keys) envelopes.push(await hostedDM(sk,me.id,rumor,k));
        } finally {sk.fill(0);}
    }
    if (!envelopes || envelopes.length!==keys.length || !envelopes.every((e,i)=>validWrap(e,keys[i]))) {
        res.status(400).json({error:'Each group member needs their own encrypted copy.'});return;
    }
    const byKey=new Map(keys.map((k,i)=>[k,JSON.stringify(envelopes![i])]));
    const saved=await prisma.$transaction(async tx=>{
        const current=await audience(tx);
        if (!current) return null;
        if (await tx.communityMessage.count({where:{id:copyId(me.nostrPubkey)}})) return [];
        if (!sameKeys(current.map(m=>m.user.nostrPubkey),keys)) return null;
        await requireOwnedAttachment(tx,me.id,attachmentId);
        const notices=[];
        for (const {user} of current) {
            const id=copyId(user.nostrPubkey);
            await tx.communityMessage.create({data:{id,attachmentId,channel:groupId,author:me.nostrPubkey,recipient:user.nostrPubkey,envelope:byKey.get(user.nostrPubkey)!}});
            if (user.id!==me.id) notices.push(await tx.notification.create({data:groupNotice(id,user.id,me.id,groupId)}));
        }
        return notices;
    });
    if (!saved) {stale();return;}
    await deliver(saved);
    res.json({id:copyId(me.nostrPubkey)});
}));
export default router;
