import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth';
import { featureGate } from '../middleware/featureGate';
import {
    getBuilderDashboard,
    getInvestorDashboard,
    getProjectAnalytics,
    getPlatformStats,
    getMemberAnalytics,
} from '../controllers/analytics.controller';

const router = Router();

// Protected analytics
// A member's own pages (the dashboard's Analytics): any member, while the dashboard is on.
router.get('/me', authenticate, featureGate('dashboard'), getMemberAnalytics);
router.get('/dashboard', authenticate, requireRole('BUILDER'), getBuilderDashboard);
router.get('/investor-dashboard', authenticate, requireRole('INVESTOR'), getInvestorDashboard);
router.get('/project/:id', authenticate, getProjectAnalytics);
router.get('/platform', authenticate, requireRole('ADMIN'), getPlatformStats);

export default router;
