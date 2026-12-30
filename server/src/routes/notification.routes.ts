import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../middleware/auth';
import { rateLimitKey } from '../utils/rateLimitKey';
import { validate } from '../middleware/validate';
import { featureGate } from '../middleware/featureGate';
import {
    listNotifications,
    getUnreadCount,
    markRead,
    markAllRead,
    markSeen,
    deleteNotification,
    feedInteraction,
    getVapidPublicKey,
    subscribePush,
    unsubscribePush,
    registerDeviceToken,
    unregisterDeviceToken,
    registerDeviceTokenSchema,
} from '../controllers/notification.controller';

const router = Router();

router.use(authenticate);

// Push subscription routes (must be before /:id param routes)
router.get('/push/vapid-key', getVapidPublicKey);
router.post('/push/subscribe', subscribePush);
router.delete('/push/subscribe', unsubscribePush);

// Native push (APNs) device token routes
router.post('/device-token', validate(registerDeviceTokenSchema), registerDeviceToken);
router.delete('/device-token', unregisterDeviceToken);

// The list and its count follow the Notifications switch; push registration
// stays, because chat and calls push through it too.
const notificationsOn = featureGate('notifications');
router.get('/', notificationsOn, listNotifications);
router.get('/count', notificationsOn, getUnreadCount);
// A like, repost or reply notifies the post's author (and their phone):
// 60 an hour per member is plenty for real use. Only while the Feed is on.
const feedInteractionLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateLimitKey,
    message: { error: 'Too many notifications, please try again later' },
});
router.post('/feed-interaction', featureGate('feed'), feedInteractionLimiter, feedInteraction);
router.put('/read-all', notificationsOn, markAllRead);
// They opened the list: the app icon's badge starts again from zero.
router.put('/seen', notificationsOn, markSeen);
router.put('/:id/read', notificationsOn, markRead);
router.delete('/:id', notificationsOn, deleteNotification);

export default router;
