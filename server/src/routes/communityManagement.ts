import { Router, type Request, type Response, type NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { communityPermissions as permissions, visibleChannels, type CommunityMember as Member } from '../services/memberAccess';
import channelIcons from '../shared/channelIcons.json';
import { requireTerms } from '../middleware/contentRules';

export { permissions, visibleChannels };
export const channelOrder = [{ position: 'asc' }, { name: 'asc' }] satisfies Prisma.CommunityChannelOrderByWithRelationInput[];

export async function channelDirectory(user: Member) {
    const rights = permissions(user);
    const groups = await prisma.communityCategory.findMany({ orderBy: channelOrder,
        include: { channels: { where: rights.manage ? {} : visibleChannels(user), orderBy: channelOrder } } });
    const rooms = groups.flatMap(g => g.channels);
    return { permissions: rights, rooms: rooms.filter(r => !r.archived),
        archivedRooms: rights.manage ? rooms.filter(r => r.archived) : [],
        categories: groups.filter(g => rights.manage || g.channels.length).map(({channels, ...category}) => category) };
}

const row = { id: z.string().min(1).max(80), revision: z.number().int().min(0) };
const order = z.number().int().min(0).max(9999);
const category = z.object({ name: z.string().trim().min(1).max(48), position: order.optional() });
const channelIconIds = new Set(Object.values(channelIcons).flatMap(group => Object.keys(group)));
// Letters and numbers first; then also spaces, _ - & and apostrophes, as in
// the seeded "Welcome & guide" and "Women’s group".
const channel = z.object({ name: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}][\p{L}\p{N}_ &'’-]*$/u),
    icon: z.string().refine(id => channelIconIds.has(id)).nullable().optional(),
    topic: z.string().trim().max(500), categoryId: row.id, position: order, staffOnly: z.boolean(), readOnly: z.boolean() });
function action(handler: (req: Request, res: Response) => Promise<void>) {
    return (req: Request, res: Response, next: NextFunction) => handler(req,res).catch(err => {
        if (err instanceof z.ZodError) { res.status(400).json({error:'Check the details and try again.'}); return; }
        if (err instanceof Prisma.PrismaClientKnownRequestError && ['P2002','P2003'].includes(err.code)) {
            res.status(409).json({error:err.code === 'P2002' ? 'That name is already in use.' : 'Choose an existing category.'}); return;
        }
        next(err);
    });
}
const router = Router();
router.use(requireTerms, (req,res,next) => { if (permissions(req.user!).manage) next(); else res.sendStatus(403); });
const conflict = (res:Response) => res.status(409).json({error:'This item changed. Close and reopen it to edit the latest version.'});
/** Who changed which channel or category, and how: in the audit log, as pins and removals are. */
async function audit(req:Request, action:string, resource:string, change:Record<string, unknown>) {
    await prisma.auditLog.create({data:{userId:req.user!.id,action,resource,metadata:JSON.stringify(change)}})
        .catch(()=>console.warn('[Community] Channel audit entry failed'));
}

type CategoryPosition = {id:string; position:number};
async function saveCategoryOrder(tx:Prisma.TransactionClient, categories:CategoryPosition[], movedId?:string) {
    for (const [position, item] of categories.entries()) {
        if (item.position !== position || item.id===movedId) {
            await tx.communityCategory.update({where:{id:item.id},data:{position,revision:{increment:1}}});
        }
    }
}

router.post('/categories', action(async(req,res) => {
    const {name,position}=category.parse(req.body);
    const created=await prisma.$transaction(async tx=>{
        if (position !== undefined) return tx.communityCategory.create({data:{name,position}});
        const last=await tx.communityCategory.aggregate({_max:{position:true}});
        return tx.communityCategory.create({data:{name,position:(last._max.position ?? -1)+1}});
    });
    await audit(req,'CHANNEL_CATEGORY_CREATE','category:'+created.id,{name,position:created.position});
    res.status(201).json(created);
}));
router.post('/categories/:id/move', action(async(req,res) => {
    const {revision,beforeId}=z.object({revision:row.revision,beforeId:row.id.nullable()}).parse(req.body);
    const saved=await prisma.$transaction(async tx=>{
        const current=await tx.communityCategory.findMany({orderBy:channelOrder});
        const from=current.findIndex(c=>c.id===req.params.id);
        const to=beforeId===null ? current.length : current.findIndex(c=>c.id===beforeId);
        if (from<0 || to<0 || from===to) return false;
        if (from+1===to) return true;
        const [moving]=current.splice(from,1);
        if (moving.revision!==revision) return false;
        current.splice(from<to ? to-1 : to,0,moving);
        await saveCategoryOrder(tx,current,moving.id);
        return true;
    });
    if (!saved) { conflict(res); return; }
    await audit(req,'CHANNEL_CATEGORY_MOVE','category:'+req.params.id,{beforeId});
    res.json({saved:true});
}));
router.post('/categories/:id', action(async(req,res) => {
    const {revision,name,position}=category.extend({revision:row.revision}).parse(req.body);
    const saved=await prisma.$transaction(async tx=>{
        const item=await tx.communityCategory.findUnique({where:{id:req.params.id}});
        if (!item || item.revision!==revision) return false;
        // Older builds allowed ties. Preserve their visible order before a rename changes the alphabetical tiebreaker.
        if (position===undefined && item.name!==name && await tx.communityCategory.count({where:{position:item.position}})>1) {
            await saveCategoryOrder(tx,await tx.communityCategory.findMany({orderBy:channelOrder}));
        }
        await tx.communityCategory.update({where:{id:item.id},data:{name,position,revision:{increment:1}}});
        return true;
    });
    if (!saved) { conflict(res); return; }
    await audit(req,'CHANNEL_CATEGORY_UPDATE','category:'+req.params.id,{name,position});
    res.json({saved:true});
}));
router.post('/channels', action(async(req,res) => {
    const created=await prisma.communityChannel.create({data:channel.parse(req.body)});
    const {name,icon,topic,categoryId,position,staffOnly,readOnly}=created;
    await audit(req,'CHANNEL_CREATE','channel:'+created.id,{name,icon,topic,categoryId,position,staffOnly,readOnly});
    res.status(201).json(created);
}));
router.post('/channels/:id/move', action(async(req,res) => {
    const { categoryId, beforeId, revision } = z.object({
        categoryId: row.id, beforeId: row.id.nullable(), revision: row.revision,
    }).parse(req.body);
    const saved = await prisma.$transaction(async tx => {
        const moving = await tx.communityChannel.findUnique({where:{id:req.params.id}});
        if (!moving || moving.archived || beforeId === moving.id) return false;
        if (!await tx.communityCategory.count({where:{id:categoryId}})) return false;
        const current = await tx.communityChannel.findMany({where:{categoryId,archived:false},orderBy:channelOrder});
        const siblings = current.filter(room=>room.id !== moving.id);
        const index = beforeId === null ? siblings.length : siblings.findIndex(room=>room.id === beforeId);
        if (index < 0) return false;
        siblings.splice(index,0,moving);
        if (current.length === siblings.length && current.every((room,i)=>room.id === siblings[i].id)) return true;
        if (moving.revision !== revision) return false;
        for (const [position,room] of siblings.entries()) {
            if (room.position !== position || room.categoryId !== categoryId) {
                await tx.communityChannel.update({where:{id:room.id}, data:{categoryId,position,revision:{increment:1}}});
            }
        }
        return true;
    });
    if (!saved) { res.status(409).json({error:'The channel list changed. Try the move again.'}); return; }
    await audit(req,'CHANNEL_MOVE','channel:'+req.params.id,{categoryId,beforeId});
    res.json({saved:true});
}));
router.post('/channels/:id', action(async(req,res) => {
    const {revision,...data}=channel.extend({revision:row.revision,archived:z.boolean()}).parse(req.body);
    if (req.params.id === 'staff' && !data.staffOnly) {res.status(400).json({error:'The staff channel is private.'});return;}
    const result=await prisma.communityChannel.updateMany({where:{id:req.params.id,revision},data:{...data,revision:{increment:1}}});
    if (!result.count) { conflict(res); return; }
    await audit(req,'CHANNEL_UPDATE','channel:'+req.params.id,data);
    res.json({saved:true});
}));
export default router;
