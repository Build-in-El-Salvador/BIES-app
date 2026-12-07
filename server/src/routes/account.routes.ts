import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import { validate } from '../middleware/validate';
import {
    confirmDeletion,
    confirmStartSchema,
    deleteConfirmSchema,
    exportKeyHandler,
    keyExportSchema,
    keyReleaseSchema,
    releaseKeyHandler,
    remoteLogin, remoteLoginStartSchema, remoteLoginSchema,
    startDeletion,
    startKeyExport,
} from '../controllers/account.controller';
import { acceptTerms, termsSchema } from '../controllers/moderation.controller';

const router = Router();

router.use(authenticate);

// Delete the account (email code, Nostr signature or Sign in with Apple, then gone for good).
router.post('/delete/start', validate(confirmStartSchema), startDeletion);
router.post('/delete', validate(deleteConfirmSchema), confirmDeletion);

// Take your key (email accounts): code, key, proof it was saved, release.
router.post('/key/start', validate(confirmStartSchema), startKeyExport);
router.post('/key/export', validate(keyExportSchema), exportKeyHandler);
router.post('/key/release', validate(keyReleaseSchema), releaseKeyHandler);

router.post('/remote-login/start', validate(remoteLoginStartSchema), remoteLogin);
router.post('/remote-login/sign', validate(remoteLoginSchema), remoteLogin);

// Accept the terms of use (shown on the first sign-in and when they change).
router.post('/terms', validate(termsSchema), acceptTerms);

export default router;
