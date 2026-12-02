import { Router } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { categoryKey, roomKey } from '../shared/communityAlerts';
import { channelDirectory } from './communityManagement';
import { route } from './chatValidation';

const router=Router();
const patch=z.object({scope:z.string().min(1).max(100), alerts:z.enum(['','all','mentions','none']).optional(), muted:z.boolean().optional()})
    .strict().refine(p=>p.alerts!==undefined || p.muted!==undefined);
async function directory(user: Parameters<typeof channelDirectory>[0]) {
    const {rooms,categories}=await channelDirectory(user);
    const scopes=['default',...rooms.map(r=>roomKey(r.id)),...categories.map(c=>categoryKey(c.id))];
    return {rooms,categories,scopes};
}
router.get('/',route(async(req,res)=>{
    const user=req.user!;
    const {rooms,categories,scopes}=await directory(user);
    const rows=await prisma.communityAlertPreference.findMany({where:{userId:user.id,scope:{in:scopes}},select:{scope:true,alerts:true,muted:true}});
    res.json({rooms,categories,prefs:Object.fromEntries(rows.map(({scope,...v})=>[scope,v]))});
}));
router.post('/',route(async(req,res)=>{
    const parsed=patch.safeParse(req.body);
    if(!parsed.success){res.sendStatus(400);return;}
    const {scope,...change}=parsed.data;
    const {scopes}=await directory(req.user!);
    if(!scopes.includes(scope)){res.sendStatus(404);return;}
    const userId=req.user!.id;
    const result=await prisma.communityAlertPreference.upsert({where:{userId_scope:{userId,scope}},update:change,create:{userId,scope,...change},select:{alerts:true,muted:true}});
    res.json(result);
}));
// A device upgrading from local settings can seed its old choices, but never override a newer account setting.
router.post('/import',route(async(req,res)=>{
    const parsed=z.object({entries:z.array(patch).max(100)}).safeParse(req.body);
    if(!parsed.success){res.sendStatus(400);return;}
    const {scopes}=await directory(req.user!);
    const userId=req.user!.id;
    const items=parsed.data.entries.filter(p=>scopes.includes(p.scope) && p.scope!=='default');
    await prisma.$transaction(items.map(item=>prisma.communityAlertPreference.upsert({where:{userId_scope:{userId,scope:item.scope}},create:{userId,...item},update:{}})));
    res.json({saved:true});
}));
export default router;
