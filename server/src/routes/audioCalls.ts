import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { validate } from '../middleware/validate';
import { requireTerms } from '../middleware/contentRules';
import { hasMembership, mutualFriend } from '../services/memberAccess';
import { sendToUser } from '../services/websocket.service';
import { memberContactProfile } from '../services/memberPreviewProfile';
import { notifyIncomingCall, notifyCallEnded } from '../services/apns.service';
import { hex, route } from './chatValidation';

const router=Router();
const peerFields={id:true,nostrPubkey:true,email:true,profile:{select:{name:true,avatar:true}}} as const;
const now=()=>new Date();
const ringMs=50_000, leaseMs=100_000;
const sdp=z.string().min(16).max(32000).refine(value=>{
    const media=value.split(/\r?\n/).filter(line=>line.startsWith('m='));
    return value.startsWith('v=0') && media.length===1 && media[0].startsWith('m=audio ') && /^a=fingerprint:sha-256 /m.test(value);
}, 'Expected a secure audio session');
const parties=(id:string)=>({OR:[{callerId:id},{calleeId:id}]});
const starts=rateLimit({windowMs:60000,max:6,keyGenerator:req=>req.user!.id});
const friend=(userId:string)=>({...mutualFriend(userId),isBanned:false,deletedAt:null});
const iceLimit=rateLimit({windowMs:60000,max:12,keyGenerator:req=>req.user!.id});
router.post('/device',validate(z.object({token:z.string().regex(/^[a-f0-9]{32,200}$/)})),route(async(req,res)=>{
    if (!req.sessionId) {res.sendStatus(401);return;}
    const {token}=req.body;
    await prisma.$transaction([
        prisma.voipRegistration.deleteMany({where:{sessionId:req.sessionId,token:{not:token}}}),
        prisma.voipRegistration.upsert({where:{token},create:{token,sessionId:req.sessionId},update:{sessionId:req.sessionId}}),
    ]);
    res.json({ok:true});
}));
router.get('/ice',iceLimit,route(async(req,res)=>{
    const peer=hex.safeParse(req.query.peer);
    if (!peer.success) {res.status(400).json({error:'Choose a friend to call.'});return;}
    const other=await prisma.user.findFirst({where:{nostrPubkey:peer.data,...friend(req.user!.id)},select:peerFields});
    if (!other || other.id===req.user!.id || !hasMembership(other)) {res.sendStatus(403);return;}
    const urls=(process.env.BIES_TURN_URLS || '').split(',').map(u=>u.trim()).filter(u=>/^turns?:/i.test(u));
    const secret=process.env.BIES_TURN_SECRET;
    const servers:object[]=[];
    if (urls.length && secret) {
        const account=createHmac('sha256',secret).update(req.user!.id).digest('hex').slice(0,20);
        const username=(Math.floor(Date.now()/3600000)*3600+7200)+':'+account;
        servers.push({urls,username,credential:createHmac('sha1',secret).update(username).digest('base64')});
    }
    const stun=(process.env.BIES_STUN_URLS || '').split(',').map(u=>u.trim()).filter(u=>/^stun:/i.test(u));
    if (stun.length) servers.push({urls:stun});
    res.json({iceServers:servers});
}));
/**
 * Rings nobody answered in time: gone, and the phones still ringing for
 * them stop. Runs when each ring is due, and with the other sweeps (a
 * restart loses the timers).
 */
export async function endExpiredRings() {
    const rings=await prisma.audioCall.findMany({where:{answer:null,expiresAt:{lte:now()}},select:{id:true,callerId:true,calleeId:true}});
    for (const ring of rings) {
        // Answered meanwhile (its time is extended then), or taken by another sweep.
        const {count}=await prisma.audioCall.deleteMany({where:{id:ring.id,answer:null,expiresAt:{lte:now()}}});
        if (!count) continue;
        sendToUser(ring.callerId,{type:'audio_call'});
        sendToUser(ring.calleeId,{type:'audio_call'});
        void notifyCallEnded(ring.calleeId,ring.id).catch(()=>console.error('[Calls] Call ended push failed'));
    }
}
router.post('/',starts,requireTerms,validate(z.object({id:z.string().uuid(),peer:hex,offer:sdp})),route(async(req,res)=>{
    const me=req.user!, {id,peer,offer}=req.body;
    if (peer===me.nostrPubkey) {res.sendStatus(400);return;}
    await endExpiredRings();
    const result=await prisma.$transaction(async tx=>{
        await tx.audioCall.deleteMany({where:{expiresAt:{lte:now()}}});
        const other=await tx.user.findFirst({where:{nostrPubkey:peer,...friend(me.id)},select:peerFields});
        if (!other || !hasMembership(other)) return {status:403};
        const previous=await tx.audioCall.findUnique({where:{id}});
        if (previous) return {status:previous.callerId===me.id && previous.calleeId===other.id && previous.offer===offer?200:409};
        if (await tx.audioCall.count({where:{OR:[...parties(me.id).OR,...parties(other.id).OR]}})) return {status:409};
        await tx.audioCall.create({data:{id,callerId:me.id,calleeId:other.id,offer,expiresAt:new Date(Date.now()+ringMs)}});
        return {status:200,callee:other.id};
    });
    if (result.status!==200) {res.status(result.status).json({error:result.status===409?'A call is already in progress.':'You can call mutual friends only.'});return;}
    if (result.callee) sendToUser(result.callee,{type:'audio_call'});
    if (result.callee) void notifyIncomingCall(result.callee,id,me.id).catch(()=>console.error('[Calls] Incoming call push failed'));
    if (result.callee) setTimeout(()=>void endExpiredRings().catch(()=>console.error('[Calls] Ring expiry failed')),ringMs+1000).unref();
    res.json({id});
}));
let nextExpirySweep=0;
router.get('/current',route(async(req,res)=>{
    if (Date.now()>=nextExpirySweep) {
        nextExpirySweep=Date.now()+60000;
        await endExpiredRings();
        await prisma.audioCall.deleteMany({where:{expiresAt:{lte:now()}}});
    }
    const me=req.user!, call=await prisma.audioCall.findFirst({where:{...parties(me.id),expiresAt:{gt:now()}},include:{
        caller:{select:peerFields},callee:{select:peerFields},
    }});
    if (!call) {res.json({call:null});return;}
    const outgoing=call.callerId===me.id, other=outgoing?call.callee:call.caller;
    if (!hasMembership(other) || !await prisma.user.count({where:{id:other.id,...friend(me.id)}})) {
        await prisma.audioCall.deleteMany({where:{id:call.id}});res.json({call:null});return;
    }
    res.json({call:{id:call.id,outgoing,peer:other.nostrPubkey,...await memberContactProfile(other,true),
        offer:outgoing?undefined:call.offer,answer:call.answer,expiresAt:call.expiresAt,validForMs:Math.max(0,call.expiresAt.getTime()-Date.now())}});
}));
router.post('/:id/answer',requireTerms,validate(z.object({answer:sdp})),route(async(req,res)=>{
    const me=req.user!;
    const result=await prisma.$transaction(async tx=>{
        const time=now();
        const call=await tx.audioCall.findFirst({where:{id:req.params.id,calleeId:me.id,expiresAt:{gt:time},caller:friend(me.id)},include:{caller:{select:peerFields}}});
        if (!call || !hasMembership(call.caller)) return {status:404};
        if (call.answer!==null) return {status:call.answer===req.body.answer?200:409};
        await tx.audioCall.update({where:{id:call.id},data:{answer:req.body.answer,callerSeenAt:time,calleeSeenAt:time,expiresAt:new Date(time.getTime()+leaseMs)}});
        return {status:200,notify:call.callerId};
    });
    if (result.notify) {
        sendToUser(result.notify,{type:'audio_call'});
        // Answered here: the member's other phones stop ringing (not this one, now in the call).
        void notifyCallEnded(me.id,req.params.id,req.sessionId).catch(()=>console.error('[Calls] Call ended push failed'));
    }
    res.status(result.status).json({ok:result.status===200});
}));
router.post('/:id/keep',route(async(req,res)=>{
    const me=req.user!;
    const kept=await prisma.$transaction(async tx=>{
        const time=now();
        const call=await tx.audioCall.findFirst({where:{id:req.params.id,...parties(me.id),answer:{not:null},expiresAt:{gt:time}}});
        if (!call) return false;
        const outgoing=call.callerId===me.id;
        const peer=await tx.user.findFirst({where:{id:outgoing?call.calleeId:call.callerId,...friend(me.id)},select:peerFields});
        if (!peer || !hasMembership(peer)) {
            await tx.audioCall.delete({where:{id:call.id}});
            return false;
        }
        // Neither participant can keep the other busy after their last check-in expires.
        const otherSeen=outgoing?call.calleeSeenAt:call.callerSeenAt;
        const expiry=otherSeen ? Math.min(time.getTime(),otherSeen.getTime())+leaseMs : call.expiresAt.getTime();
        await tx.audioCall.update({where:{id:call.id},data:{[outgoing?'callerSeenAt':'calleeSeenAt']:time,expiresAt:new Date(expiry)}});
        return true;
    });
    res.status(kept?200:404).json({ok:kept});
}));
router.post('/:id/end',route(async(req,res)=>{
    const call=await prisma.audioCall.findFirst({where:{id:req.params.id,...parties(req.user!.id)}});
    if (call) {
        await prisma.audioCall.deleteMany({where:{id:call.id}});
        sendToUser(call.callerId===req.user!.id?call.calleeId:call.callerId,{type:'audio_call'});
        // A locked phone still ringing would otherwise ring on until its own
        // timeout: every one of the callee's when the caller hangs up first,
        // their others when they decline on one.
        if (call.answer===null) {
            const declined=call.calleeId===req.user!.id;
            void notifyCallEnded(call.calleeId,call.id,declined ? req.sessionId : undefined).catch(()=>console.error('[Calls] Call ended push failed'));
        }
    }
    res.json({ok:true});
}));
export default router;

