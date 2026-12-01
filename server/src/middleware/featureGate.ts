import { Request, Response, NextFunction } from 'express';
import { FeatureSlug, getFlags } from '../services/featureFlags.service';

/**
 * Per-prefix runtime feature gate. When the flag is off every request under
 * the prefix gets 404 `{ error: 'Feature disabled' }` — indistinguishable
 * from a route that never existed.
 *
 * A storage outage returns 503 so an unpublished feature stays unavailable.
 *
 * Admin routes (`/api/admin/*`) and the flags endpoints are never gated:
 * admins must always be able to re-enable a feature.
 */
export function featureGate(slug: FeatureSlug) {
    return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            if ((await getFlags())[slug]) {
                next();
                return;
            }
            res.status(404).json({ error: 'Feature disabled' });
        } catch (error) {
            console.error(`[Flags] Could not verify feature ${slug}`, error);
            res.status(503).json({ error: 'Feature availability is temporarily unavailable' });
        }
    };
}
