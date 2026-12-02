import { Router } from 'express';
import { optionalAuth } from '../middleware/auth';
import { getEventCard, getPreview, getPreviewOG } from '../controllers/preview.controller';

const router = Router();

// No sign-in: a shared link's preview, and its link card for crawlers. A
// member signed in sees a little more (getPreview).
router.get('/:section/:id', optionalAuth, getPreview);
router.get('/:section/:id/og', getPreviewOG);
// The picture on a shared event's link card.
router.get('/events/:id/card.jpg', getEventCard);

export default router;
