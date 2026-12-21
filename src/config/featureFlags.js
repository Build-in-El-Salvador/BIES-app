// Feature flags — flip these to enable/disable features without removing code.
export const LIVE_MEMBERS = import.meta.env?.VITE_MEMBER_LIVE === '1';
export const MEMBER_TEST = LIVE_MEMBERS || import.meta.env?.VITE_MEMBER_TEST === '1';
export const hasCommunityAccess = user => Boolean(user && (!MEMBER_TEST || user.communityAccess === true));
export const PASSKEY_ENABLED = true;
export const NIP46_ENABLED = true;
export const AMBER_NIP55_ENABLED = true; // "Sign in with Amber (app)" via nostrsigner: intents (Android only)
export const COINOS_SIGNUP_WALLET = false; // Auto-provision Coinos custodial wallet on signup
export const COINOS_ENABLED = LIVE_MEMBERS || !MEMBER_TEST;        // Built-in wallet switch — Coinos custodial wallet (create/connect) in Settings + /wallet
export const COWORK_ENABLED = true; // Cowork check-in page (/cowork)
export const CUSTOM_BOTTOM_NAV_ENABLED = true; // Customizable mobile bottom navbar
export const COURSES_ENABLED = true; // Courses/LMS (catalog, authoring, enrollment)
export const MARKETPLACE_ENABLED = true; // Shopstr-compatible NIP-99 marketplace (/market)
export const BOUNTIES_ENABLED = true; // Bounty board (/bounties)
// Native push on Android (FCM): on only in builds made with the Firebase app
// file (android/ship.sh sets VITE_ANDROID_PUSH=1 when it copies
// google-services.json in). Registering without Firebase crashes the app.
export const ANDROID_PUSH_ENABLED = import.meta.env?.VITE_ANDROID_PUSH === '1';

// The simulator chat prototype has its own build mode and disposable data.
export const CHAT_PILOT_ENABLED = import.meta.env?.MODE === 'chat-pilot';
