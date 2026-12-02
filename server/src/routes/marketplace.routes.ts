import { z } from 'zod';
import prisma from '../lib/prisma';
import { route } from './chatValidation';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate, requireRole } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { requireTerms, screenContent } from '../middleware/contentRules';
import {
    publishListing,
    publishListingSchema,
    deleteListing,
    deleteListingSchema,
    getBlocklist,
    addBlock,
    blockSchema,
    removeBlock,
} from '../controllers/marketplace.controller';

const router = Router();

// Publish/delete sign with the custodial key and broadcast to PUBLIC relays —
// throttle so a compromised account can't spam the wider Nostr network.
// 30/hour covers create + edit + mark-sold flows comfortably.
const publishLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 30,
    message: { error: 'Too many publish requests, please try again later' },
});

const address = z.string().max(2048).regex(/^naddr1[023456789acdefghjklmnpqrstuvwxyz]+$/);
router.get('/bookmark',authenticate,route(async(req,res)=>{
    const key=address.safeParse(req.query.naddr);
    if (!key.success) {res.sendStatus(400);return;}
    const saved=await prisma.discoveryMark.findFirst({where:{userId:req.user!.id,kind:'marketplace',target:key.data,field:'saved'},select:{target:true}});
    res.json({saved:!!saved});
}));
// The member's saved listings (their addresses), for the marketplace's Saved tab.
router.get('/bookmarks', authenticate, route(async (req, res) => {
    const marks = await prisma.discoveryMark.findMany({
        where: { userId: req.user!.id, kind: 'marketplace', field: 'saved' },
        take: 500, select: { target: true },
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ saved: marks.map((m) => m.target) });
}));
router.put('/bookmark',authenticate,validate(z.object({naddr:address,saved:z.boolean()})),route(async(req,res)=>{
    const key={userId:req.user!.id,kind:'marketplace',target:req.body.naddr,field:'saved'};
    if(req.body.saved) await prisma.discoveryMark.upsert({where:{userId_kind_target_field:key},create:key,update:{}});
    else await prisma.discoveryMark.deleteMany({where:key});
    res.json({saved:req.body.saved});
}));

// Public routes
router.get('/blocklist', getBlocklist);

// Member routes (custodial-key publish; Nostr-native users sign client-side,
// and the relay's proxy screens their listings the same way). A listing is
// published content like any other: the terms first, and no words the
// community rules don't allow.
const LISTING_TEXT = ['title', 'summary', 'description', 'location', 'categories'];
router.post('/publish', publishLimiter, authenticate, requireTerms, validate(publishListingSchema), screenContent(LISTING_TEXT), publishListing);
router.post('/delete', publishLimiter, authenticate, validate(deleteListingSchema), deleteListing);

// Moderation routes (MOD or admin)
router.post('/blocklist', authenticate, requireRole('MOD'), validate(blockSchema), addBlock);
router.delete('/blocklist/:id', authenticate, requireRole('MOD'), removeBlock);

export default router;
