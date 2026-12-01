// What the app makes of GET /api/flags (context/FeatureFlagsContext.jsx).
import { DEFAULT_FLAGS, FEATURE_SLUGS, RETIRED_SLUGS } from './featureSlugs.js';

// Every feature off: before the first answer, with nothing remembered.
export const CLOSED_FLAGS = Object.freeze(Object.fromEntries(FEATURE_SLUGS.map((slug) => [slug, false])));

/** The known switches in an answer, true/false only; null when there are none. */
export function cleanFlags(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const out = {};
    for (const slug of FEATURE_SLUGS) if (typeof data[slug] === 'boolean') out[slug] = data[slug];
    return Object.keys(out).length ? out : null;
}

/** The switches the app runs with: the answer over the defaults, retired ones always off. */
export function flagsFrom(known) {
    if (!known) return CLOSED_FLAGS;
    const flags = { ...DEFAULT_FLAGS, ...known };
    for (const slug of RETIRED_SLUGS) flags[slug] = false;
    return flags;
}
