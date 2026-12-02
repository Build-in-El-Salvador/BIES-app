/**
 * Who sees what on a member's profile (Settings → Privacy).
 *
 * Name, profile photo, cover photo and headline (title and company) are
 * public, as on Facebook. The bio is public unless the member makes it
 * members-only. Location, links, details and the network are for members,
 * or for the member alone. Applied per viewer after the shared profile
 * cache (profile.controller.ts), so one cached profile serves everyone.
 */

import { isClaimedNip05, nip05Address } from './nip05';
import { hiddenSectionsOf, rolesOf } from './profileFields';

export type Viewer = 'self' | 'member' | 'public';

export const PRIVACY_CHOICES = {
    bio: ['PUBLIC', 'MEMBERS'],
    location: ['MEMBERS', 'ONLY_ME'],
    links: ['MEMBERS', 'ONLY_ME'],
    details: ['MEMBERS', 'ONLY_ME'],
    network: ['MEMBERS', 'ONLY_ME'],
    emailLookup: ['MEMBERS', 'ONLY_ME'],
} as const;

export type PrivacyKey = keyof typeof PRIVACY_CHOICES;
export type Privacy = { [K in PrivacyKey]: (typeof PRIVACY_CHOICES)[K][number] };

export const PRIVACY_DEFAULTS: Privacy = {
    bio: 'PUBLIC',
    location: 'MEMBERS',
    links: 'MEMBERS',
    details: 'MEMBERS',
    network: 'MEMBERS',
    // Finding someone by their email address is opt-in (Settings → Privacy).
    emailLookup: 'ONLY_ME',
};

/** The stored JSON as settings: unknown or invalid values take the default. */
export function privacyOf(raw: unknown): Privacy {
    let stored: Record<string, unknown> = {};
    if (typeof raw === 'string') {
        try { stored = JSON.parse(raw || '{}'); } catch { stored = {}; }
    } else if (raw && typeof raw === 'object') {
        stored = raw as Record<string, unknown>;
    }
    const out = { ...PRIVACY_DEFAULTS } as Record<PrivacyKey, string>;
    for (const key of Object.keys(PRIVACY_CHOICES) as PrivacyKey[]) {
        const value = stored[key];
        if (typeof value === 'string' && (PRIVACY_CHOICES[key] as readonly string[]).includes(value)) out[key] = value;
    }
    return out as Privacy;
}

// The fields each setting covers, with what they read as when hidden.
const HIDDEN_AS: Record<'location' | 'links' | 'details', Record<string, unknown>> = {
    location: { location: '' },
    links: { website: '', twitter: '', linkedin: '', github: '', instagram: '', customLinks: [], lightningAddress: '', bolt12Offer: '', coinosUsername: null, nip05Name: null },
    details: {
        experience: [], customSections: [], biesProjects: [], skills: [], tags: [], lookingFor: [],
        investmentFocus: [], investmentStage: [], minTicket: null, maxTicket: null, portfolioCount: 0,
    },
};

// Edit profile sections switched off: to everyone else, as if empty. Links
// & Social leaves the BIES address alone (Settings → Nostr has it).
const SECTION_HIDDEN_AS: Record<'links' | 'projects' | 'custom' | 'tags', Record<string, unknown>> = {
    links: { website: '', twitter: '', linkedin: '', github: '', instagram: '', customLinks: [], lightningAddress: '', bolt12Offer: '' },
    projects: { biesProjects: [] },
    custom: { customSections: [] },
    tags: { tags: [] },
};

// All a signed-out visitor gets, at most. Of the roles, only the first (the headline, as title and company).
const PUBLIC_FIELDS = ['id', 'userId', 'name', 'firstName', 'lastName', 'avatar', 'banner', 'coverFrame', 'title', 'company', 'roles', 'bio', 'isPublic', 'createdAt'];

/** Who is looking at a member's profile: themselves, another member, or anyone. */
export function viewerFor(viewerId: string | null | undefined, memberId: string | null | undefined): Viewer {
    if (!viewerId) return 'public';
    return viewerId === memberId ? 'self' : 'member';
}

/**
 * A member's profile as it appears inside something else (a listing's
 * member, a course's author, a project's owner): select its \`privacy\` too,
 * and this applies the member's settings as on their own profile page.
 */
export function nestedProfileForViewer<T extends { id?: string; profile?: Record<string, any> | null }>(user: T | null | undefined, viewerId: string | null | undefined): T | null | undefined {
    if (!user?.profile) return user;
    return { ...user, profile: profileForViewer(user.profile, viewerFor(viewerId, user.id)) };
}

/** Whether this viewer may see the member's followers and following. */
export function canSeeNetwork(privacy: Privacy, viewer: Viewer): boolean {
    return viewer === 'self' || (viewer === 'member' && privacy.network === 'MEMBERS');
}

/**
 * A profile (parsed, as the profile routes send it) as this viewer may see
 * it. `networkHidden` tells the app the follower lists are private.
 * `verified`: the member claimed a BIES address (services/nip05.ts), shown
 * to everyone, even when the address itself is in their hidden links (when
 * they claimed it is theirs alone).
 */
export function profileForViewer<T extends Record<string, any>>(profile: T, viewer: Viewer): Record<string, any> {
    const privacy = privacyOf(profile.privacy);
    const verified = isClaimedNip05(profile);
    if (viewer === 'self') return { ...profile, privacy, verified };

    if (viewer === 'public') {
        const out: Record<string, any> = { verified };
        for (const field of PUBLIC_FIELDS) if (field in profile) out[field] = profile[field];
        // The headline only (Settings → Privacy says so): other roles are for members.
        if ('roles' in profile) out.roles = rolesOf(profile).slice(0, 1);
        if (privacy.bio !== 'PUBLIC') out.bio = '';
        if (profile.user) out.user = { id: profile.user.id, nostrPubkey: profile.user.nostrPubkey };
        out.networkHidden = true;
        return out;
    }

    const out: Record<string, any> = { ...profile, verified };
    // Who is staff (a moderator or an admin) is for staff to know: to other
    // members they're members. A member's own profile still says.
    if (out.user && typeof out.user === 'object') {
        const { isAdmin: _isAdmin, ...user } = out.user;
        out.user = user.role === 'ADMIN' || user.role === 'MOD' ? { ...user, role: 'MEMBER' } : user;
    }
    delete out.privacy;
    delete out.publicNostr;
    delete out.nip05ClaimedAt;
    delete out.hiddenSections; // which sections are switched off is the member's business
    for (const key of ['location', 'links', 'details'] as const) {
        if (privacy[key] === 'ONLY_ME') Object.assign(out, HIDDEN_AS[key]);
    }
    for (const section of hiddenSectionsOf(profile.hiddenSections)) Object.assign(out, SECTION_HIDDEN_AS[section]);
    if (profile.showExperience === false) out.experience = [];
    out.networkHidden = !canSeeNetwork(privacy, viewer);
    return out;
}

/**
 * Whether a search term matches what this viewer can see of the profile, so
 * a search can't find a member by a hidden location or bio.
 */
export function matchesVisibly(profile: Record<string, any>, term: string, viewer: Viewer): boolean {
    const shown = profileForViewer(profile, viewer);
    const roles = rolesOf(shown).flatMap((r) => [r.title, r.company]);
    const text = [shown.name, shown.title, shown.company, ...roles, shown.bio, shown.location]
        .filter((v) => typeof v === 'string')
        .join(' ')
        .toLowerCase();
    return text.includes(term.toLowerCase());
}

/**
 * The fields of the member's Nostr profile (kind 0) that BIES publishes for
 * them on its members' relay (nostr.service.ts publishProfileUpdate). Other
 * members can read that relay, so "Links: Only me" leaves the website,
 * Lightning, Bolt12 and NIP-05 fields out, as the API does.
 */
export function nostrProfileFor(profile: {
    name?: string | null; bio?: string | null; avatar?: string | null; banner?: string | null;
    website?: string | null; nip05Name?: string | null; lightningAddress?: string | null; bolt12Offer?: string | null;
    hiddenSections?: unknown;
}, privacy: Privacy) {
    // Links & Social switched off in Edit profile leaves the links out too,
    // but not the BIES address.
    const shownLinks = privacy.links !== 'ONLY_ME';
    const links = shownLinks && !hiddenSectionsOf(profile.hiddenSections).has('links');
    const isLnurl = !!profile.lightningAddress?.toLowerCase().startsWith('lnurl1');
    return {
        name: profile.name || '',
        about: profile.bio || '',
        picture: profile.avatar || '',
        banner: profile.banner || '',
        website: links ? profile.website || '' : '',
        nip05: shownLinks && profile.nip05Name ? nip05Address(profile.nip05Name) : '',
        lud16: links && !isLnurl ? profile.lightningAddress || '' : '',
        lud06: links && isLnurl ? profile.lightningAddress || '' : '',
        bolt12: links ? profile.bolt12Offer || '' : '',
    };
}

