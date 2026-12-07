// What the store app (iOS and Android) offers. Runtime flags can switch a
// feature off anywhere, but in the app they can't switch on anything outside
// this list: features ship to the app with an app update, which goes through
// App Review. The website keeps every feature its flags allow.
//
// v1.0 (Oct 2026): the Feed (the BIES private relay only), Members, the Farm
// Directory and BIES Trusted, BIES Talents, Opportunities, Profile, Settings,
// notifications, and Report / Feedback for testers and members (Mike,
// 2026-10-22). Features without a slug (Feed, Members, Profile, Settings)
// are always on. Events joined in Oct 2026: tickets open the host's own page
// (Luma, pretix) in the browser, as App Review asks of tickets to real-world
// events; paying in sats needs `zaps`, which the app leaves out.
import { FEATURE_SLUGS } from './featureSlugs.js';

export const APP_FEATURES = ['directory', 'hub', 'members', 'notifications', 'feed', 'directories', 'services', 'dining', 'health', 'farms', 'talent', 'projects', 'feedback', 'events'];

// Opportunities the app leaves out (the website shows them; the app never asks
// for them, links to one show "not found", and it can't post one). None since
// 2026-10-19: the `investment` type became Projects, a member's project and
// who they'd like to meet, with no raise, terms or amounts. Investment offers
// would come back here (Apple 3.2.1(viii) and 5.1.1(ix) want those from a
// licensed company's developer account, and BIES's is a person's).
export const APP_HIDDEN_OPPORTUNITY_TYPES = [];

// Kinds of opportunity the app leaves out of its form, cards and pages, by
// type: a Project "looking for investors", with the pitch deck that goes
// with it (deck upload, requests and answers: OpportunityForm, DeckPanel,
// the "Opportunities" notification switch). Mike, 2026-11-02. The website
// shows them; an older project of that kind still opens in the app, without
// saying so.
export const APP_HIDDEN_OPPORTUNITY_KINDS = { investment: ['investors'] };

/**
 * The flags the app runs with: the runtime flags, with everything outside
 * APP_FEATURES off when running as the native app. Pure.
 * @param {Record<string, boolean>} flags - runtime flags (missing ⇒ on)
 * @param {boolean} native - running inside the iOS/Android app
 */
export function scopeFlags(flags, native, memberBuild = false) {
    if (!native) return flags;
    const scoped = { ...flags };
    for (const slug of FEATURE_SLUGS) {
        if (!APP_FEATURES.includes(slug) && !(memberBuild && ['wallet','marketplace','community','messages','courses','points','dashboard'].includes(slug))) scoped[slug] = false;
    }
    return scoped;
}
