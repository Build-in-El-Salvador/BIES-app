// Runtime feature-toggle slugs — client-side mirror of the canonical list in
// server/src/services/featureFlags.service.ts (keep both in sync; see
// docs/feature-toggles.md). Distinct from src/config/featureFlags.js, which
// holds BUILD-TIME dev flags — these are flipped by admins at runtime.
export const FEATURE_SLUGS = [
    'directory', 'hub', 'community', 'feed', 'members', 'notifications', 'wallet',
    'services', 'dining', 'health', 'farms',
    'directories', // farm + certified provider directories
    'talent',      // BIES Talents: members' skills and services, with proof of work
    'points',      // leaderboard, profile points UI, gamification toasts
    'events',      // ecosystem events
    'media',       // media page
    'news',        // news page
    'messages',    // direct messages
    'zaps',        // zap buttons + wallet
    'feedback',    // bug/feedback tracker
    'investors',   // investor features + vetting
    'projects',    // Opportunities: investments, businesses for sale, jobs, partnerships, programs
    'cowork',      // Cowork check-in page
    'marketplace', // Shopstr-compatible NIP-99 marketplace
    'bounties',    // bounty board (sats/points escrow)
    'dashboard',   // personal dashboard (UI gate only)
    'courses',     // courses catalog and player (UI gate only)
];

// Retired on 1 Dec 2026 (the server keeps them off too): never on, never listed in Admin → Features.
export const RETIRED_SLUGS = ['media', 'news', 'investors', 'cowork', 'bounties'];

// Every feature on, except Hub and the retired ones: what a switch missing
// from the server's answer reads as (config/flagValues.js). Before any answer
// is known, features are off instead (CLOSED_FLAGS there).
export const DEFAULT_FLAGS = Object.freeze(
    Object.fromEntries(FEATURE_SLUGS.map((slug) => [slug, slug !== 'hub' && !RETIRED_SLUGS.includes(slug)]))
);
