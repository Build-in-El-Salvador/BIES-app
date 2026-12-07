import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { authLimiter } from '../middleware/rateLimit';
import { requireKnownOrigin } from '../services/session.service';
import {
    appleLogin,
    appleLoginSchema,
    startEmailLogin,
    emailStartSchema,
    verifyEmailLogin,
    emailVerifySchema,
    nostrLogin,
    getNostrChallenge,
    getMe,
    refresh,
    logout,
    logoutOthers,
} from '../controllers/auth.controller';

import { membershipIdentity } from '../controllers/membershipIdentity.controller';

import { membershipProspect } from '../controllers/membershipProspect.controller';

const router = Router();
router.post('/membership-prospect', membershipProspect);
router.post('/membership-identity', requireKnownOrigin, authenticate, membershipIdentity);

// Public routes. Every POST here refuses other sites (requireKnownOrigin):
// a form elsewhere must not sign a visitor into someone else's account or
// clear their session cookie.
router.post('/email/start', requireKnownOrigin, authLimiter, validate(emailStartSchema), startEmailLogin);
router.post('/email/verify', requireKnownOrigin, authLimiter, validate(emailVerifySchema), verifyEmailLogin);
// Sign in with Apple (the iOS app): Apple's identity token for the app's nonce.
router.post('/apple', requireKnownOrigin, authLimiter, validate(appleLoginSchema), appleLogin);
router.get('/nostr-challenge', authLimiter, getNostrChallenge);
router.post('/nostr-login', requireKnownOrigin, authLimiter, nostrLogin);

// Session renewal and sign-out. Neither needs a live access token: refresh
// runs because it has just expired, and logout must work regardless. The
// general limiter covers them, keyed per account (utils/rateLimitKey.ts),
// because refreshing is routine and authLimiter would lock out a room on one
// Wi-Fi. A refresh token can't be guessed.
router.post('/refresh', requireKnownOrigin, refresh);
router.post('/logout', requireKnownOrigin, logout);

// Protected routes
router.get('/me', authenticate, getMe);
// Sign out every other device (a lost phone, a shared computer): this one stays.
router.post('/end-other-sessions', requireKnownOrigin, authenticate, logoutOthers);

export default router;
