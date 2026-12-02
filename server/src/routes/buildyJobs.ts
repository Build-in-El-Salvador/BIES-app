import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { route } from './chatValidation';
import { buildyTimeZone, nextBuildyRun, normalizedPhrase } from '../services/buildyJobs';
import { communityBot } from '../services/buildyPost';
import { findObjectionable } from '../services/contentFilter';

const router = Router();
const fields = {
    name:z.string().trim().min(1).max(80), body:z.string().trim().min(1).max(2000),
    scope:z.string().max(100).regex(/^(default|(room|category):[A-Za-z0-9_-]{1,80})$/), enabled:z.boolean(),
};
const input = z.discriminatedUnion('kind',[
    z.object({...fields,kind:z.literal('scheduled'),cron:z.string().trim().min(1).max(100)}).strict(),
    z.object({...fields,kind:z.literal('reply'),phrase:z.string().trim().min(1).max(100)}).strict(),
    z.object({...fields,kind:z.literal('moderation')}).strict(),
]);
const revision = z.number().int().positive();
router.get('/',route(async (_req,res) => {
    res.json({jobs:await prisma.buildyJob.findMany({orderBy:[{name:'asc'},{id:'asc'}]}),timeZone:buildyTimeZone,canPost:!!communityBot()});
}));

async function target(tx: Prisma.TransactionClient, scope:string, kind:string) {
    if (scope.startsWith('room:')) {
        return tx.communityChannel.findFirst({where:{id:scope.slice(5),archived:false},select:{staffOnly:true}});
    }
    if (kind !== 'moderation') return null;
    if (scope === 'default' || await tx.communityCategory.count({where:{id:scope.slice(9)}})) return {staffOnly:false};
    return null;
}
router.post('/save',route(async (req,res) => {
    const result = z.object({id:z.string().uuid(),revision:z.number().int().nonnegative(),job:input}).strict().safeParse(req.body);
    if (!result.success) {res.status(400).json({reason:'invalid'});return;}
    const {id,revision,job}=result.data;
    let next:Date|null = null;
    if (job.kind === 'scheduled') {
        try { next = nextBuildyRun(job.cron,new Date()); }
        catch { res.status(400).json({reason:'cron'});return; }
    }
    if (job.kind === 'reply' && !normalizedPhrase(job.phrase)) {res.status(400).json({reason:'phrase'});return;}
    if (job.kind !== 'moderation' && findObjectionable(job.body)) {res.status(422).json({reason:'content'});return;}
    const status = await prisma.$transaction(async tx => {
        const current = await tx.buildyJob.findUnique({where:{id}});
        const channel = await target(tx,job.scope,job.kind);
        if (!channel) return 422;
        const data = {name:job.name,kind:job.kind,body:job.body,enabled:job.enabled,scope:job.scope,staffOnly:channel.staffOnly,
            phrase:job.kind==='reply' ? job.phrase : null, cron:job.kind==='scheduled' ? job.cron : null};
        if (current && revision===0 && Object.entries(data).every(([k,v])=>current[k as keyof typeof current]===v)) return 200;
        if ((!current && revision) || (current && current.revision!==revision)) return 409;
        const keepTime = current?.enabled && current.cron===data.cron && current.scope===data.scope;
        const nextRunAt = job.enabled && job.kind==='scheduled' ? (keepTime ? current.nextRunAt : next) : null;
        await tx.buildyJob.upsert({where:{id},create:{id,...data,nextRunAt},update:{...data,nextRunAt,pausedReason:null,revision:{increment:1}}});
        await tx.buildyReply.deleteMany({where:{jobId:id}});
        await tx.auditLog.create({data:{userId:req.user!.id,action:current?'BUILDY_JOB_UPDATE':'BUILDY_JOB_CREATE',resource:id}});
        return 200;
    });
    res.status(status).json(status===200 ? {id} : {reason:status===409?'conflict':'destination'});
}));
router.post('/:id/delete',route(async(req,res)=>{
    const parsed=z.object({revision}).strict().safeParse(req.body);
    if(!parsed.success){res.sendStatus(400);return;}
    const removed=await prisma.$transaction(async tx=>{
        const result=await tx.buildyJob.deleteMany({where:{id:req.params.id,revision:parsed.data.revision}});
        if(result.count) await tx.auditLog.create({data:{userId:req.user!.id,action:'BUILDY_JOB_DELETE',resource:req.params.id}});
        return result.count;
    });
    res.status(removed?200:409).json(removed?{deleted:true}:{reason:'conflict'});
}));
export default router;
