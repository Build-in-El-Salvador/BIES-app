import express, { Router, type RequestHandler } from 'express';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { config } from '../config';
import { directVisibility, hasMembership } from '../services/memberAccess';
import { pickupWindow, stageCiphertext, openCiphertext, removeCiphertext, releaseRetired, retireDelivered } from '../services/chatDelivery';
import { requireTerms } from '../middleware/contentRules';
import rateLimit from 'express-rate-limit';
import { hex, route } from './chatValidation';
import { visibleChannels } from './communityManagement';

import { getFlags, type FeatureFlags } from '../services/featureFlags.service';

const router = Router();
router.use(async (_req, res, next) => {
    try {
        const flags = await getFlags();
        if (!flags.messages && !flags.community) { res.sendStatus(404); return; }
        res.locals.chatFlags = flags;
        next();
    } catch (error) { next(error); }
});
const limit = 8 * 1024 * 1024 + 16;
// Space for files waiting to be picked up (30 days at most), per member and in
// all. Settings, sized for the server: CHAT_ATTACHMENT_MEMBER_MB, CHAT_ATTACHMENT_TOTAL_MB.
const mib = (name: string, fallback: number) => Math.max(16, Number(process.env[name]) || fallback) * 1024 * 1024;
const memberQuota = mib('CHAT_ATTACHMENT_MEMBER_MB', 256);
const totalQuota = mib('CHAT_ATTACHMENT_TOTAL_MB', 4096); // AES-GCM's authentication tag follows the encrypted file.


// Keep simultaneous raw bodies within the staging container's memory budget.
const activeUploads = new Map<string,number>();
let totalUploads = 0;
const reserveUpload:RequestHandler = (req,res,next)=>{
    const owner=req.user!.id;
    const active=activeUploads.get(owner) || 0;
    if (active>=2 || totalUploads>=4) {
        res.set('Retry-After','3').status(429).json({error:'An upload is in progress. Try again in a moment.'});
        return;
    }
    activeUploads.set(owner,active+1);
    totalUploads++;
    res.once('close',()=>{
        totalUploads--;
        const left=(activeUploads.get(owner) || 1)-1;
        if (left) activeUploads.set(owner,left);
        else activeUploads.delete(owner);
    });
    next();
};
export const fileFields = {
    attachmentId:hex.optional(),
    fileTags:z.array(z.tuple([z.string().max(30),z.string().max(180)])).max(12).optional(),
};
export function fileUrl(id:string) {
    return config.appPublicUrl+'/api/community/attachments/'+id;
}
// Only the uploader may attach this ciphertext to a new message. Check within the message transaction.
export async function requireOwnedAttachment(tx:Prisma.TransactionClient, ownerId:string, id?:string) {
    if (id && !await tx.chatAttachment.count({where:{id,ownerId,size:{gt:0},expiresAt:{gt:new Date()}}})) {
        throw Object.assign(new Error('Attachment unavailable. Select the file again.'),{statusCode:409});
    }
}
export function hostedFileTags(id:string, entries:string[][] | undefined) {
    const tags=new Map(entries?.map(([key,value])=>[key,value]));
    if (tags.size !== entries?.length || tags.get('x')!==id || tags.get('encryption-algorithm')!=='aes-gcm' ||
        !hex.safeParse(tags.get('decryption-key')).success || !/^[a-f0-9]{24}$/.test(tags.get('decryption-nonce')||'') ||
        !tags.get('file-type')) throw Object.assign(new Error('Invalid file details'),{statusCode:400});
    return (entries || []).filter(([k])=>['x','encryption-algorithm','decryption-key','decryption-nonce','file-type','size','name','bies-media','description','duration','waveform'].includes(k));
}
router.post('/', requireTerms, rateLimit({windowMs:60000,max:15,keyGenerator:req=>req.user!.id}), reserveUpload, express.raw({type:'application/octet-stream',inflate:false,limit}), route(async(req,res)=>{
    const bytes=req.body;
    if (!Buffer.isBuffer(bytes) || bytes.length<=16) {res.status(400).json({error:'An encrypted file is required.'});return;}
    const id=createHash('sha256').update(bytes).digest('hex'), ownerId=req.user!.id;
    const key = await stageCiphertext(bytes);
    let usedFile = false;
    try {
        usedFile = await prisma.$transaction(async tx => {
            const existing = await tx.chatAttachment.findUnique({where:{id},select:{ownerId:true,size:true,expiresAt:true}});
            if (existing) {
                if (existing.ownerId === ownerId && existing.size > 0 && existing.expiresAt && +existing.expiresAt > Date.now()) return false;
                throw Object.assign(Error('Select the file again.'), {statusCode:409});
            }
            const used = await tx.chatAttachment.aggregate({where:{ownerId},_sum:{size:true}});
            const total = await tx.chatAttachment.aggregate({_sum:{size:true}});
            if ((used._sum.size || 0)+bytes.length>memberQuota || (total._sum.size || 0)+bytes.length>totalQuota)
                throw Object.assign(Error('Temporary attachment storage is full.'), {statusCode:507});
            if ((total._sum.size || 0)+bytes.length>totalQuota*0.8) console.warn('[Attachments] Chat attachment storage is over 80% full');
            await tx.chatAttachment.create({data:{id,ownerId,size:bytes.length,bytes:Buffer.alloc(0),
                spoolKey:key,expiresAt:new Date(Date.now()+pickupWindow)},select:{id:true}});
            return true;
        });
    } catch (error) {
        // Resolve an uncertain commit before removing the staged body.
        if (!await prisma.chatAttachment.count({where:{spoolKey:key}})) await removeCiphertext(key);
        throw error;
    }
    if (!usedFile) await removeCiphertext(key);
    res.json({id,url:fileUrl(id)});
}));

// Resolve only participants and rooms for this attachment. All reads and
// acknowledgements still go through the same current membership and block rules.
async function visibleMessages(tx:Prisma.TransactionClient, me:NonNullable<express.Request['user']>, id:string, flags: FeatureFlags) {
    const candidates = await tx.communityMessage.findMany({where:{attachmentId:id,removedAt:null,
        ...(!flags.messages ? {recipient:null} : !flags.community ? {recipient:{not:null}} : {}),OR:[
        {recipient:me.nostrPubkey},{recipient:null},{author:me.nostrPubkey,channel:'direct'},
    ]},select:{id:true,channel:true,author:true,recipient:true}});
    const keys = [...new Set(candidates.flatMap(m=>m.recipient ? [m.author,m.recipient] : [m.author]))];
    const rooms = [...new Set(candidates.map(m=>m.channel))];
    const people = await tx.user.findMany({where:{nostrPubkey:{in:keys},isBanned:false,deletedAt:null,...directVisibility(me.id)},
        select:{email:true,nostrPubkey:true}});
    const allowed = new Set(people.filter(p=>hasMembership(p)).map(p=>p.nostrPubkey));
    const channels = await tx.communityChannel.findMany({where:{id:{in:rooms},...visibleChannels(me)},select:{id:true}});
    const groups = await tx.privateChatMember.findMany({where:{userId:me.id,state:'joined',groupId:{in:rooms}},select:{groupId:true}});
    return candidates.filter(m=>allowed.has(m.author) && (m.recipient === null ? channels.some(c=>c.id===m.channel)
        : m.channel === 'direct' ? allowed.has(m.recipient) : groups.some(g=>g.groupId===m.channel)));
}

router.use((_req,res,next)=>{ res.set('Cache-Control','private, no-store'); next(); });
router.get('/:id',route(async(req,res)=>{
    const id = req.params.id;
    if (!hex.safeParse(id).success) {res.sendStatus(404);return;}
    const file = await prisma.$transaction(async tx=>{
        if (!(await visibleMessages(tx,req.user!,id,res.locals.chatFlags)).length) return null;
        return tx.chatAttachment.findUnique({where:{id},select:{size:true,expiresAt:true,spoolKey:true,bytes:true}});
    });
    if (!file) {res.sendStatus(404);return;}
    if (!file.size || !file.expiresAt || +file.expiresAt <= Date.now()) {res.sendStatus(410);return;}
    try {
        res.type('application/octet-stream').set('X-Accel-Buffering','no').set('Content-Disposition','attachment');
        if (file.spoolKey) {
            const handle = await openCiphertext(file.spoolKey);
            res.set('Content-Length',String(file.size));
            await pipeline(handle.createReadStream(),res);
        } else {
            res.send(Buffer.from(file.bytes));
        }
    } catch (error) {
        if (res.destroyed) return;
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        res.sendStatus(410);
    }
}));
router.post('/:id/received',route(async(req,res)=>{
    const id=req.params.id, message=req.body?.messageId, me=req.user!;
    if (!hex.safeParse(id).success || !hex.safeParse(message).success) {res.sendStatus(404);return;}
    if (!req.sessionId || !await prisma.session.count({where:{id:req.sessionId,userId:me.id,client:'native',revokedAt:null}})) {res.sendStatus(403);return;}
    const saved = await prisma.$transaction(async tx=>{
        const visible = await visibleMessages(tx,me,id,res.locals.chatFlags);
        if (!visible.some(m=>m.id===message && m.recipient===me.nostrPubkey)) return false;
        await tx.communityMessage.updateMany({where:{id:message,attachmentSavedAt:null},data:{attachmentSavedAt:new Date()}});
        await retireDelivered(tx,id);
        return true;
    });
    if (!saved) {res.sendStatus(404);return;}
    await releaseRetired(id);
    res.json({received:true});
}));
export default router;
