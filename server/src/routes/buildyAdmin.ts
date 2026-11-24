import { Router } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { memberTestServer } from '../services/memberAccess';
import jobs from './buildyJobs';
import { buildyDirectory } from '../services/buildyPolicy';
import { route } from './chatValidation';

const router = Router();
router.use((_req,res,next) => {
    res.set('Cache-Control','private, no-store');
    if (memberTestServer()) next(); else res.sendStatus(404);
});
router.use('/jobs', jobs);
router.get('/', route(async (_req,res) => {
    res.json(await buildyDirectory(prisma));
}));

const policyInput = z.object({
    scope:z.string().min(1).max(100), revision:z.number().int().nonnegative(),
    welcomeEn:z.string().trim().max(1000), welcomeEs:z.string().trim().max(1000),
    instructions:z.string().trim().max(2000), destination:z.string().max(80).optional(),
}).strict();
router.post('/',route(async(req,res) => {
    const parsed = policyInput.safeParse(req.body);
    if (!parsed.success) { res.sendStatus(400); return; }
    const {scope,revision,destination,...text} = parsed.data;
    const status = await prisma.$transaction(async tx => {
        const [type,id] = scope.split(':');
        if (type === 'category' && scope === 'category:'+id) {
            if (!await tx.communityCategory.count({where:{id}})) return 404;
            if (destination && !await tx.communityChannel.count({where:{
                id:destination,categoryId:id,archived:false,staffOnly:false,readOnly:false,
            }})) return 400;
        } else {
            if (destination !== undefined) return 400;
            if (type === 'room' && scope === 'room:'+id) {
                if (!await tx.communityChannel.count({where:{id,archived:false}})) return 404;
            } else if (scope !== 'default') return 404;
        }
        const current = await tx.buildyPolicy.findUnique({where:{scope}});
        if ((current?.revision ?? 0) !== revision) return 409;
        const data = {...text,...(destination !== undefined && {destination})};
        await tx.buildyPolicy.upsert({where:{scope},create:{scope,...data},update:{...data,revision:{increment:1}}});
        await tx.auditLog.create({data:{action:'BUILDY_POLICY_UPDATE',resource:scope,userId:req.user!.id,
            metadata:JSON.stringify({revision:revision+1})}});
        return 200;
    });
    if (status !== 200) { res.sendStatus(status); return; }
    res.json(await buildyDirectory(prisma));
}));
export default router;
