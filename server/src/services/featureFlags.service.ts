/**
 * Runtime feature toggles.
 *
 * Admin-controlled flags stored as a JSON column on the SiteSettings
 * singleton (`site_settings.feature_flags`). Semantics:
 *
 *   - Missing settings use the release defaults. Hub starts hidden.
 *   - Unknown slugs found in storage are ignored on read.
 *   - Reads are cached (TTL.FEATURE_FLAGS); writes invalidate the cache, so
 *     the toggling admin sees the change immediately and other instances
 *     converge within the TTL.
 *   - A missing settings row has the normal defaults. A storage outage
 *     leaves rollout state unknown until a cached or stored value is available.
 *
 * The canonical slug list lives here (server) and is mirrored in
 * `src/config/featureSlugs.js` (client) — keep both in sync. See
 * `docs/feature-toggles.md`.
 */

import prisma from '../lib/prisma';
import { cache, TTL, cacheKey } from './redis.service';

// ─── Canonical slugs ─────────────────────────────────────────────────────────

export const FEATURE_SLUGS = [
    'directory', 'hub', 'community', 'feed', 'members', 'notifications', 'wallet',
    'services', 'dining', 'health', 'farms',
    'directories', // farm + certified provider directories
    'talent',      // BIES Talents: members' skills and services, with proof of work
    'points',      // leaderboard, profile points UI, scorer, NIP-58 badges
    'events',      // ecosystem events
    'media',       // media page (YouTube/Substack feeds)
    'news',        // news page content + Twitter/news refresh loop
    'messages',    // direct messages
    'zaps',        // zap buttons + Coinos wallet
    'feedback',    // bug/feedback tracker
    'investors',   // investor features + vetting (investors/investments APIs)
    'projects',    // Opportunities: investments, businesses for sale, jobs, partnerships, programs (the API is /api/projects)
    'cowork',      // Cowork check-in page (client-side Nostr — UI gate only)
    'marketplace', // Shopstr-compatible NIP-99 marketplace (also build-time MARKETPLACE_ENABLED)
    'bounties',    // bounty board + escrow/maintenance loop (also build-time BOUNTIES_ENABLED)
    'dashboard',   // personal dashboard (client-side only — UI gate)
    'courses',     // courses catalog and player (UI gate only; /api/courses stays open)
] as const;

export type FeatureSlug = (typeof FEATURE_SLUGS)[number];
/**
 * Retired on 1 Dec 2026 (Mike): always off, and can't be switched on. Kept in
 * the list so older apps, which treat a missing switch as on, read them as off.
 */
export const RETIRED_SLUGS: ReadonlySet<FeatureSlug> = new Set(['media', 'news', 'cowork', 'bounties', 'investors']);
export type FeatureFlags = Record<FeatureSlug, boolean>;

const SLUG_SET: ReadonlySet<string> = new Set(FEATURE_SLUGS);

// ─── Pure core (unit-tested) ─────────────────────────────────────────────────

/** Release defaults for a new installation or a newly added slug. */
export function defaultFlags(): FeatureFlags {
    const flags = {} as FeatureFlags;
    for (const slug of FEATURE_SLUGS) flags[slug] = slug !== 'hub' && !RETIRED_SLUGS.has(slug);
    return flags;
}

export function isValidSlug(slug: string): slug is FeatureSlug {
    return SLUG_SET.has(slug);
}

/**
 * Missing slugs keep their release defaults. Malformed stored settings
 * disable the affected features until an admin saves valid values.
 */
export function parseStoredFlags(raw: string | null | undefined): FeatureFlags {
    const flags = defaultFlags();
    if (!raw) return flags;
    let stored: Record<string, unknown> | undefined;
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed;
    } catch { /* The map is unreadable. No enabled feature can be inferred. */ }
    for (const slug of FEATURE_SLUGS) {
        if (!stored || Object.prototype.hasOwnProperty.call(stored, slug)) flags[slug] = stored?.[slug] === true;
    }
    for (const slug of RETIRED_SLUGS) flags[slug] = false;
    return flags;
}

/**
 * Merge a partial update into a full flag map. Throws on unknown slugs or
 * non-boolean values — route-level Zod validation should make this
 * unreachable from the API, but the service defends itself for other callers.
 */
export function mergeFlags(current: FeatureFlags, partial: Partial<FeatureFlags>): FeatureFlags {
    const merged = { ...current };
    for (const [key, value] of Object.entries(partial)) {
        if (!isValidSlug(key)) throw new Error(`Unknown feature slug: ${key}`);
        if (typeof value !== 'boolean') throw new Error(`Flag "${key}" must be a boolean`);
        merged[key] = value && !RETIRED_SLUGS.has(key);
    }
    return merged;
}

// ─── Service ─────────────────────────────────────────────────────────────────

/** Read the cached or stored rollout state, using release defaults for a missing row. */
export async function getFlags(): Promise<FeatureFlags> {
    const cached = await cache.getJson<Partial<FeatureFlags>>(cacheKey.featureFlags());
    if (cached) return { ...defaultFlags(), ...cached };

    const row = await prisma.siteSettings.findUnique({
        where: { id: 'default' },
        select: { featureFlags: true },
    });
    const flags = parseStoredFlags(row?.featureFlags);
    await cache.setJson(cacheKey.featureFlags(), flags, TTL.FEATURE_FLAGS);
    return flags;
}

/** Cheap cached check used by the gate middleware and background services. */
export async function isEnabled(slug: FeatureSlug): Promise<boolean> {
    try {
        return (await getFlags())[slug] !== false;
    } catch (error) {
        console.error('[Flags] Unable to confirm feature availability', error);
        return false;
    }
}

/**
 * Apply a partial flag update (admin-only at the route layer). Validates
 * slugs, merges over the stored map, persists, and invalidates the cache.
 */
export async function setFlags(partial: Partial<FeatureFlags>): Promise<FeatureFlags> {
    const row = await prisma.siteSettings.findUnique({
        where: { id: 'default' },
        select: { featureFlags: true },
    });
    const merged = mergeFlags(parseStoredFlags(row?.featureFlags), partial);
    const json = JSON.stringify(merged);

    await prisma.siteSettings.upsert({
        where: { id: 'default' },
        update: { featureFlags: json },
        create: { id: 'default', featureFlags: json },
    });

    await cache.del(cacheKey.featureFlags());
    return merged;
}
