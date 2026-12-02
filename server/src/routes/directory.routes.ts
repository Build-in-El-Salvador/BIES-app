import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import { requireTerms, screenContent } from '../middleware/contentRules';
import { validate } from '../middleware/validate';
import {
    listListings,
    listRecommendedBy,
    listSimilar,
    getListing,
    createListing,
    createDirectoryListingSchema,
    updateListing,
    updateDirectoryListingSchema,
    deleteListing,
    endorseListing,
    endorseSchema,
    removeEndorsement,
    saveListing,
    unsaveListing,
    listingSectionOpen,
} from '../controllers/directory.controller';
import {
    claimListing,
    claimSchema,
    offerListing,
    offerSchema,
    acceptTransfer,
    declineTransfer,
    cancelTransfer,
} from '../controllers/listingTransfer.controller';
import {
    listRepresented,
    addTeamMember,
    addTeamMemberSchema,
    removeTeamMember,
} from '../controllers/listingTeam.controller';

const router = Router();

const LISTING_TEXT = ['name', 'hours', 'about', 'location', 'instagram', 'website', 'languages', 'products', 'skills', 'bestFor', 'pricing', 'comment', 'review'];

// Members only, like the rest of the app: a listing's phone, WhatsApp and
// the members behind it aren't for anyone signed out. Signed out, a shared
// listing's teaser comes from /api/preview.
router.get('/', authenticate, listListings);
// What a member recommends (their profile): members only, like the reviews.
router.get('/recommended-by/:userId', authenticate, listRecommendedBy);
router.get('/similar', authenticate, listSimilar);
// The businesses and farms I can act for (host events as).
router.get('/represented', authenticate, listRepresented);
router.get('/:id', authenticate, getListing);

// Everything on one listing below follows its section's switch (Services,
// Dining, Farms) as GET /:id does: listingSectionOpen.

// Handing a listing to the member who runs it
router.post('/transfers/:transferId/accept', authenticate, acceptTransfer);
router.post('/transfers/:transferId/decline', authenticate, declineTransfer);
router.post('/transfers/:transferId/cancel', authenticate, cancelTransfer);
router.post('/:id/claim', authenticate, listingSectionOpen, requireTerms, validate(claimSchema), screenContent(['message']), claimListing);
router.post('/:id/transfer', authenticate, listingSectionOpen, requireTerms, validate(offerSchema), screenContent(['message']), offerListing);

// Its team: members who represent it beside the member who runs it
router.post('/:id/team', authenticate, listingSectionOpen, requireTerms, validate(addTeamMemberSchema), addTeamMember);
router.delete('/:id/team/:userId', authenticate, listingSectionOpen, removeTeamMember);

// Member routes
router.post('/', authenticate, requireTerms, validate(createDirectoryListingSchema), screenContent(LISTING_TEXT), createListing);
router.put('/:id', authenticate, listingSectionOpen, requireTerms, validate(updateDirectoryListingSchema), screenContent(LISTING_TEXT), updateListing);
router.delete('/:id', authenticate, listingSectionOpen, deleteListing);
router.post('/:id/endorse', authenticate, listingSectionOpen, requireTerms, validate(endorseSchema), screenContent(['comment']), endorseListing);
router.delete('/:id/endorse', authenticate, listingSectionOpen, removeEndorsement);
router.post('/:id/save', authenticate, listingSectionOpen, saveListing);
router.delete('/:id/save', authenticate, listingSectionOpen, unsaveListing);

export default router;
