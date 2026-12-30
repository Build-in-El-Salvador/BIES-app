import { membershipPairRequest } from '../utils/membershipPair.js';
/**
 * BIES API Client
 *
 * Centralised HTTP client for all backend communication.
 *
 * Features:
 *  - The session's access token on every request, renewed before it expires
 *    and once more if the server says it has (services/session.js)
 *  - Signs out when the server says the session is over
 *  - Consistent error format
 *  - All API methods co-located here for easy maintenance
 */

import {
    API_BASE as BASE_URL,
    endSession,
    getAccessToken,
    freshAccessToken,
    isSessionOver,
    refreshSession,
    sessionGeneration,
    waitForLogout,
} from './session.js';
import { retryAfterMs } from '../utils/recoveringPoll.js';
import { MEMBER_TEST } from '../config/featureFlags.js';
import { listCalendarEvents, getCalendarEvent } from './satlantisCatalog.js';
import { isNativePlatform } from '../utils/platform.js';
import { forgetInvite, inviteStorage, rememberedInvite } from '../utils/inviteCode.js';

// The phone app sends API calls through its own networking (nativeHttp.js:
// no CORS check before each new address), loaded only there.
let nativeHttp = null;
const loadNativeHttp = () => (nativeHttp ??= import('./nativeHttp.js'));

// ─── Core fetch wrapper ───────────────────────────────────────────────────────

// Sign-in endpoints answer 401 for a wrong code or signature, which says
// nothing about the session this device already has.
const isSignInPath = (path) => /^\/auth\/(email\/|nostr-|refresh|logout)/.test(path);

// What a caller sees when a refresh couldn't reach the server: try again
// later, not "signed out".
const unreachable = () => new Response(
    JSON.stringify({ error: 'Could not reach the server. Please try again.' }),
    { status: 503, headers: { 'Content-Type': 'application/json' } },
);

/**
 * Fetch with the current access token. If the server says the token has
 * expired, refresh once and resend: a 401 from `authenticate` means nothing
 * was done. If it says the session is over, sign out.
 */
async function sendAuthorized(path, init) {
    const send = async (token) => {
        const options = {
            ...init,
            // X-BIES-Client: this client knows the dining ("luma") and health
            // categories (server index.ts), and "Not yet" and media leads in
            // the inbox and the CRM (server staffShared.ts).
            headers: { 'X-BIES-Client': 'luma health notyet media', ...init.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        };
        if (isNativePlatform()) {
            const { canSendNatively, nativeFetch } = await loadNativeHttp();
            if (!init.binaryResponse && canSendNatively(options.body)) return nativeFetch(`${BASE_URL}${path}`, options);
        }
        return fetch(`${BASE_URL}${path}`, options);
    };

    // Signing in needs no token, and must wait for a logout still being sent.
    if (isSignInPath(path)) {
        await waitForLogout();
        return send(null);
    }

    const startedIn = sessionGeneration();
    const sentToken = await freshAccessToken();
    if (startedIn !== sessionGeneration()) return unreachable();
    let res = await send(sentToken);
    if (res.status === 401) {
        let { reason } = await res.clone().json().catch(() => ({}));
        if (startedIn !== sessionGeneration()) return res;
        if (reason === 'token_expired') {
            let token;
            try {
                token = getAccessToken() !== sentToken ? await freshAccessToken() : await refreshSession();
            } catch {
                return unreachable();
            }
            if (startedIn !== sessionGeneration() && token) return unreachable();
            if (!token) return res; // the session is over; refreshSession signed out
            res = await send(token);
            if (res.status !== 401) return res;
            ({ reason } = await res.clone().json().catch(() => ({})));
        }
        // The server has just said this session is over: sign out even if
        // another tab already cleared the shared storage. A missing token
        // only means this request went out signed out. Not when this device
        // has signed out since the request went out: that session is gone
        // here already, and one signed in since stays.
        if (isSessionOver(reason) && startedIn === sessionGeneration()) endSession({ force: reason !== 'missing_token' });
    }
    return res;
}

async function request(method, path, body = null, options = {}) {
    const generation = sessionGeneration();
    const res = await sendAuthorized(path, {
        method,
        headers: { 'Content-Type': 'application/json', ...options.headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const data = await res.json().catch(() => ({ error: 'Invalid response from server' }));

    if (!res.ok) {
        // Publishing needs the current terms accepted: AuthContext shows them.
        if (res.status === 403 && data.reason === 'terms_required' && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('bies:terms-required', { detail: { termsVersion: data.termsVersion } }));
        }
        if (generation === sessionGeneration() && res.status === 403 && data.reason === 'membership_required' && typeof window !== 'undefined') {
            window.dispatchEvent(new Event('bies:membership-required'));
        }
        const error = new Error(data.error || `Request failed (${res.status})`);
        error.status = res.status;
        error.retryAfterMs = retryAfterMs(res.headers.get('Retry-After'));
        error.data = data;
        throw error;
    }

    return data;
}

const get = (path, params = {}) => {
    const qs = Object.keys(params)
        .filter((k) => params[k] !== undefined && params[k] !== '' && params[k] !== null)
        .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
        .join('&');
    return request('GET', qs ? `${path}?${qs}` : path);
};
const post = (path, body) => request('POST', path, body);
const put = (path, body) => request('PUT', path, body);
const del = (path) => request('DELETE', path);

// ─── Form-data upload helper (for files) ─────────────────────────────────────

async function uploadFile(path, formData) {
    const generation = sessionGeneration();
    const res = await sendAuthorized(path, {
        method: 'POST',
        headers: {},
        body: formData, // Let browser set Content-Type with boundary
    });

    const data = await res.json().catch(() => ({ error: 'Upload failed' }));
    if (!res.ok) {
        if (generation === sessionGeneration() && res.status === 403 && data.reason === 'membership_required' && typeof window !== 'undefined') {
            window.dispatchEvent(new Event('bies:membership-required'));
        }
        const error = new Error(data.error || 'Upload failed');
        error.status = res.status;
        error.retryAfterMs = retryAfterMs(res.headers.get('Retry-After'));
        error.data = data; // reason: 'too_long', a video over its length
        throw error;
    }
    return data;
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

// Onboarding voucher attribution (single choke point): if the visitor arrived
// via a /join/:code invite link, the code is stashed in localStorage and
// attached to the initial sign-in request, then cleared once
// the server accepts the request.
const withVoucherCode = (body) => {
    const voucherCode = localStorage.getItem('bies_onboarding_code') || undefined;
    return voucherCode ? { ...body, voucherCode } : body;
};

const clearVoucherCode = (data) => {
    localStorage.removeItem('bies_onboarding_code');
    return data;
};

// Invite-only sign-up: the invite code this device checked (Invite.jsx) goes
// with every sign-in that could make an account. The server uses it only if
// it does make one; once signed in, the device forgets it.
const withInviteCode = (body) => {
    const kept = rememberedInvite(inviteStorage());
    return kept && !body.inviteCode ? { ...body, inviteCode: kept.code } : body;
};

const signedIn = (data) => {
    clearVoucherCode(data);
    forgetInvite(inviteStorage());
    return data;
};

export const membershipApi = {
    me: () => get('/membership/me'),
    organizerStatus: () => get('/membership/organizer/status'),
    disconnect: () => post('/membership/organizer/disconnect'),
    startEmail: (organizer = false) => post(organizer ? '/membership/organizer/email' : '/membership/email'),
    verifyEmail: (challenge, code, organizer = false) => post(organizer ? '/membership/organizer/email/verify' : '/membership/email/verify', { challenge, code }),
    verifyKey: (proof, organizer = false) => post(organizer ? '/membership/organizer/nostr' : '/membership/nostr', { proof }),
};

export const authApi = {
    membershipIdentity: (request) => post('/auth/membership-identity', request),
    // Email sign-in: a 6-digit code by email, then a session. The first
    // sign-in creates the account, with a key BIES holds.
    emailStart: (email, lang) => post('/auth/email/start', { email, lang }),

    emailVerify: (email, code) =>
        post('/auth/email/verify', withInviteCode(withVoucherCode({ email, code })))
            .then(signedIn),

    // A new account while sign-up is invite-only: the signup ticket the
    // email code earned (no second email code), and an invite code.
    emailSignupWithInvite: (email, signupTicket, inviteCode) =>
        post('/auth/email/verify', withVoucherCode({ email, signupTicket, inviteCode }))
            .then(signedIn),

    nostrChallenge: (pubkey) =>
        get('/auth/nostr-challenge', { pubkey }),

    nostrLogin: (pubkey, signedEvent) =>
        post('/auth/nostr-login', withInviteCode(withVoucherCode({ pubkey, signedEvent,
            ...(membershipPairRequest() || (globalThis.location?.pathname?.endsWith('/login/nostr') && new URLSearchParams(globalThis.location.search).get('membership') === '1')
                ? { membershipApplicant: true } : {}) })))
            .then(signedIn),

    me: () => get('/auth/me'),

    // Sign out every other device; this one stays signed in. Resolves { ended }.
    logoutOthers: () => post('/auth/end-other-sessions', {}),

    updateRole: (role) => put('/auth/role', { role }),
};

// ─── Hosted signer (email accounts) ──────────────────────────────────────────
// BIES holds the key: the server signs and returns the event.

// ─── Account: delete it, or take its key ─────────────────────────────────────

export const accountApi = {
    // Email accounts get a code ({ method: 'email', email }), Nostr accounts
    // a challenge to sign ({ method: 'nostr', challenge }).
    startDeletion: (lang) => post('/account/delete/start', { lang }),
    // { code } or { signedEvent }; the account is gone when this resolves.
    confirmDeletion: (proof, lang) => post('/account/delete', { ...proof, lang }),

    // Take your key (email accounts): a code, then the key and a challenge,
    // then the challenge signed with the saved key.
    startKeyExport: (lang) => post('/account/key/start', { lang }),
    exportKey: (code) => post('/account/key/export', { code }),
    releaseKey: (signedEvent, lang) => post('/account/key/release', { signedEvent, lang }),

    // Accept the terms of use; resolves to { user }.
    acceptTerms: (version) => post('/account/terms', { version }),
};

// Report and Block (terms of use §6).
export const moderationApi = {
    // { targetType: user|listing|endorsement|event|note, targetId, targetPubkey?, reason, details? }
    report: (data) => post('/reports', data),
    blocks: () => get('/blocks'),
    // { userId } or { pubkey }. A pubkey of someone who isn't a member: 404 not_member.
    block: (target) => post('/blocks', target),
    unblock: (userId) => del(`/blocks/${userId}`),
};

export const signerApi = {
    startRemoteLogin: (eventId, lang) => post('/account/remote-login/start', {eventId,lang}),
    signRemoteLogin: (event, code) => post('/account/remote-login/sign', {event,code}).then(data => data.event),
    sign: (event) => post('/signer/sign', { event }).then((data) => data.event),
    // hide: kinds to leave out, e.g. [22242, 24242]
    log: (limit, hide = [], before = null) => get('/signer/log', { limit, ...(hide.length ? { hide: hide.join(',') } : {}), ...(before ? { before } : {}) }),
};

// ─── Profiles ────────────────────────────────────────────────────────────────

export const profilesApi = {
    list: (params = {}) => {
        if (!params.search?.includes('@')) return get('/profiles', params);
        // Keep typed email addresses out of request URLs and access logs.
        const { search, ...filters } = params;
        return post('/profiles/search?' + new URLSearchParams(filters), { search });
    },
    // params: { role, location, search, page, limit }

    get: (id) => get(`/profiles/${id}`),

    me: () => get('/profiles/me'),

    update: (data) => put('/profiles/me', data),

    // NIP-05 availability check
    checkNip05: (name) => get('/profiles/check-nip05', { name }),

    // Members' BIES names and photos by Nostr key (up to 100): { data: { [pubkey]: { name, avatar } } }
    lookup: (pubkeys) => post('/profiles/lookup', { pubkeys }),

    // Follow system
    follow: (id) => post(`/profiles/${id}/follow`),
    unfollow: (id) => del(`/profiles/${id}/follow`),
    getFollowing: (id, params = {}) => get(`/profiles/${id}/following`, params),
    // Everyone I follow, as ids: { ids } (use myFollowingIds in utils/myFollowing).
    getMyFollowingIds: () => get('/profiles/me/following-ids'),
    getFollowers: (id, params = {}) => get(`/profiles/${id}/followers`, params),
};

// ─── Projects ────────────────────────────────────────────────────────────────

// Opportunities: the API keeps the name it had when they were all projects.
export const projectsApi = {
    list: (params = {}) => get('/projects', params),
    // params: { type, kind, category, stage, search, btc, remote, minAmount, maxAmount, ownerId, saved, page, limit }

    get: (id) => get(`/projects/${id}`),

    create: (data) => post('/projects', data),

    update: (id, data) => put(`/projects/${id}`, data),

    delete: (id) => del(`/projects/${id}`),

    getDeck: (id) => get(`/projects/${id}/deck`),

    requestDeck: (id, data) => post(`/projects/${id}/deck/request`, data),

    getDeckRequests: (id) => get(`/projects/${id}/deck/requests`),

    reviewDeckRequest: (projectId, requestId, status) =>
        put(`/projects/${projectId}/deck/requests/${requestId}`, { status }),
};

// ─── Directory (Farms & Certified Providers) ─────────────────────────────────

export const directoryApi = {
    list: (params = {}) => get('/directory', params),
    // params: { type, search, certified, btc, language, sort, page, limit, ownerId, saved, runBy, worksAt }
    // runBy / worksAt: a member's "Runs" and "Works at" (their profile).

    // The businesses and farms a member recommends, newest first (their profile).
    recommendedBy: (userId, params = {}) => get(`/directory/recommended-by/${encodeURIComponent(userId)}`, params),

    // Listings with a name like this one (a typo, a missing space…), for "Did you mean…?".
    similar: (name) => get('/directory/similar', { name }),

    get: (id) => get(`/directory/${id}`),

    create: (data) => post('/directory', data),

    update: (id, data) => put(`/directory/${id}`, data),

    delete: (id) => del(`/directory/${id}`),

    // A review: vote 1 vouches, -1 doesn't recommend (and needs a comment).
    endorse: (id, { vote = 1, comment = '' } = {}) => post(`/directory/${id}/endorse`, { vote, comment }),

    // Keep a listing for later (answers { saved }).
    save: (id) => post(`/directory/${id}/save`),
    unsave: (id) => del(`/directory/${id}/save`),

    unendorse: (id) => del(`/directory/${id}/endorse`),

    // Handing a listing to the member who runs it: their claim, the owner's
    // offer, and the answers (accept / decline / cancel).
    claim: (id, message = '') => post(`/directory/${id}/claim`, { message }),
    offer: (id, toUserId, message = '') => post(`/directory/${id}/transfer`, { toUserId, message }),
    acceptTransfer: (transferId) => post(`/directory/transfers/${transferId}/accept`, {}),
    declineTransfer: (transferId) => post(`/directory/transfers/${transferId}/decline`, {}),
    cancelTransfer: (transferId) => post(`/directory/transfers/${transferId}/cancel`, {}),

    // Its team: members who represent it, and host events as it
    represented: () => get('/directory/represented'),
    addTeamMember: (id, userId) => post(`/directory/${id}/team`, { userId }),
    removeTeamMember: (id, userId) => del(`/directory/${id}/team/${userId}`),
};

// ─── Marketplace (Shopstr / NIP-99) ──────────────────────────────────────────

export const marketplaceApi = {
    saved: naddr => get('/marketplace/bookmark',{naddr}),
    savedList: () => get('/marketplace/bookmarks'), // { saved: [naddr…] }: the Saved tab
    bookmark: (naddr,saved) => put('/marketplace/bookmark',{naddr,saved}),
    // Custodial-key publish/delete — Nostr-native users sign client-side
    // via nostrService.publishMarketplaceListing / deleteMarketplaceListing.
    publish: (data) => post('/marketplace/publish', data),

    remove: (data) => post('/marketplace/delete', data),

    // Moderation blocklist (GET is public; block/unblock are MOD-only)
    blocklist: () => get('/marketplace/blocklist'),

    block: (data) => post('/marketplace/blocklist', data),

    unblock: (id) => del(`/marketplace/blocklist/${id}`),
};

// ─── Upload ───────────────────────────────────────────────────────────────────

export const uploadApi = {
    // shared: a GIF for the shared library, which deleting a post leaves.
    // poster: for a video, a still from it too (the answer's `poster`).
    // A video takes a while: the server makes it smaller first.
    media: (file, { shared = false, poster = false } = {}) => {
        const fd = new FormData();
        fd.append('file', file);
        const query = [shared && 'shared=1', poster && 'poster=1'].filter(Boolean).join('&');
        return uploadFile(query ? `/upload/media?${query}` : '/upload/media', fd);
    },

    deck: (file, projectId) => {
        const fd = new FormData();
        fd.append('file', file);
        return uploadFile(`/upload/deck?projectId=${projectId}`, fd);
    },

    // Delete my own uploads behind these links (a deleted post's photos).
    discard: (urls) => post('/upload/discard', { urls }),
};

// ─── Messages ────────────────────────────────────────────────────────────────

export const communityApi = {
    read: (path, params) => get('/community/' + path, params),
    write: (path, body) => post('/community/' + path, body),
    async uploadAttachment(bytes) {
        const res=await sendAuthorized('/community/attachments',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes});
        const result=await res.json().catch(()=>({}));
        if (!res.ok) throw Error(result.error || 'Could not upload the attachment.');
        return result;
    },
    async downloadAttachment(id) {
        if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid attachment');
        const res=await sendAuthorized('/community/attachments/'+id,{method:'GET',cache:'no-store',binaryResponse:true});
        if (!res.ok) throw Object.assign(Error(res.status === 410 ? 'The temporary copy has been removed. Ask the sender to share the file again.' : 'This attachment is unavailable.'), {status:res.status});
        return res.arrayBuffer();
    },
};

export const messagesApi = {
    conversations: () => get('/messages/conversations'),

    thread: (partnerId, params = {}) =>
        get(`/messages/${partnerId}`, params),

    send: (recipientId, content, isEncrypted = true, nostrEventId = null) =>
        post('/messages', { recipientId, content, isEncrypted, nostrEventId }),

    delete: (id) => del(`/messages/${id}`),

    unreadCount: () => get('/messages/unread-count'),
};

// ─── Watchlist ────────────────────────────────────────────────────────────────

export const watchlistApi = {
    list: () => get('/watchlist'),

    add: (projectId, note = '') => post('/watchlist', { projectId, note }),

    remove: (projectId) => del(`/watchlist/${projectId}`),

    updateNote: (projectId, note) => put(`/watchlist/${projectId}/note`, { note }),

    check: (projectId) => get(`/watchlist/check/${projectId}`),
};

// ─── Investments ──────────────────────────────────────────────────────────────

export const investmentsApi = {
    list: (params = {}) => get('/investments', params),
    // params: { status, projectId, page, limit }

    get: (id) => get(`/investments/${id}`),

    create: (projectId, amount, currency = 'USD', terms = '', notes = '') =>
        post('/investments', { projectId, amount, currency, terms, notes }),

    update: (id, data) => put(`/investments/${id}`, data),

    fundingStats: (projectId) => get(`/investments/stats/${projectId}`),
};

// ─── Zaps ─────────────────────────────────────────────────────────────────────

export const zapsApi = {
    projectZaps: (projectId, params = {}) => get(`/zaps/project/${projectId}`, params),
    // params: { page, limit }

    userZaps: (pubkey, params = {}) => get(`/zaps/user/${pubkey}`, params),
    // params: { page, limit }

    projectZapStats: (projectId) => get(`/zaps/stats/${projectId}`),
};

// ─── Points & Gamification ────────────────────────────────────────────────────

export const pointsApi = {
    leaderboard: (params = {}) => get('/points/leaderboard', params),
    // params: { scope: 'monthly'|'lifetime', limit }

    me: () => get('/points/me'),

    user: (pubkey) => get(`/points/user/${pubkey}`),

    badges: () => get('/points/badges'),

    month: (m) => get(`/points/months/${m}`),
};

// ─── Bounties ─────────────────────────────────────────────────────────────────

export const bountiesApi = {
    list: (params = {}) => get('/bounties', params),
    // params: { status, rewardType, featured, mine, posterId, page, limit }

    get: (id) => get(`/bounties/${id}`),

    create: (data) => post('/bounties', data),
    // data: { title, description, rewardType, amount, deadline? }

    submit: (id, content) => post(`/bounties/${id}/submissions`, { content }),

    updateSubmission: (id, content) => put(`/bounties/${id}/submissions`, { content }),

    award: (id, submissionId) => post(`/bounties/${id}/award`, { submissionId }),

    unaward: (id) => post(`/bounties/${id}/unaward`, {}),

    markPaid: (id, via) => post(`/bounties/${id}/mark-paid`, { via }),
    // via: 'WALLET' | 'MANUAL'

    cancel: (id) => post(`/bounties/${id}/cancel`, {}),

    mirror: (id, eventId) => post(`/bounties/${id}/mirror`, eventId !== undefined ? { eventId } : {}),
};

// ─── Notifications ────────────────────────────────────────────────────────────

export const notificationsApi = {
    list: (params = {}) => get('/notifications', params),
    // params: { unread, page, limit }

    count: () => get('/notifications/count'),

    markRead: (id) => put(`/notifications/${id}/read`, {}),

    markAllRead: () => put('/notifications/read-all', {}),

    // They opened the list, showing those up to `upTo` (the newest): the badge starts again from zero.
    seen: (upTo) => put('/notifications/seen', upTo ? { upTo } : {}),

    delete: (id) => del(`/notifications/${id}`),

    /**
     * Notify a BIES user about a feed interaction (comment, like, reply).
     * Fire-and-forget — errors are silently ignored.
     */
    feedInteraction: (data) => post('/notifications/feed-interaction', data).catch(() => {}),

    // Push subscription management
    getVapidKey: () => get('/notifications/push/vapid-key'),
    pushSubscribe: (subscription) => post('/notifications/push/subscribe', subscription.toJSON()),
    pushUnsubscribe: (endpoint) => request('DELETE', '/notifications/push/subscribe', { endpoint }),

    // Native push (APNs) device token management
    deviceTokenRegister: (token, platform) => post('/notifications/device-token', { token, platform }),
    deviceTokenUnregister: (token) => request('DELETE', '/notifications/device-token', { token }),
};

// ─── Events ───────────────────────────────────────────────────────────────────

async function memberEvents(params) {
    if (!getAccessToken()) return listCalendarEvents(params);
    const sources = await Promise.allSettled([get('/events', params), listCalendarEvents(params)]);
    const available = sources.filter(result => result.status === 'fulfilled').map(result => result.value);
    if (!available.length) throw sources[0].reason;
    const byId = new Map();
    const tickets = new Set();
    for (const source of available) for (const event of source.data || []) {
        if (byId.has(event.id) || (event.ticketUrl && tickets.has(event.ticketUrl + '|' + event.startDate))) continue;
        byId.set(event.id, event);
        if (event.ticketUrl) tickets.add(event.ticketUrl + '|' + event.startDate);
    }
    const order = params.past ? -1 : 1;
    const sorted = [...byId.values()].sort((a,b) => order * (Date.parse(a.startDate) - Date.parse(b.startDate)));
    return { data: sorted.slice(0, Number(params.limit) || 50), total: sorted.length, stale: available.some(source => source.stale) };
}

// The member app joins the two calendars once, including each page of the member API.
async function discoveryEvents({past, active}) {
    const params=past?{past:'true'}:{upcoming:'true'};
    const local=async () => {
        const data=[];
        for(let page=1; active(); page++){
            const result=await get('/events',{...params,discovery:'true',page,limit:50});
            data.push(...result.data);
            if(page >= (result.pagination?.totalPages || 1))break;
        }
        return {data};
    };
    const sources=await Promise.allSettled([local(),listCalendarEvents({...params,limit:Number.MAX_SAFE_INTEGER})]);
    const available=sources.filter(s=>s.status==='fulfilled').map(s=>s.value);
    if(!available.length)throw sources[0].reason;
    const ids=new Set(),tickets=new Set(),data=[];
    for(const source of available)for(const event of source.data){
        const ticket=event.ticketUrl && event.ticketUrl+'|'+Date.parse(event.startDate);
        if(ids.has(event.id)||(ticket&&tickets.has(ticket)))continue;
        ids.add(event.id);if(ticket)tickets.add(ticket);
        data.push(event);
    }
    data.sort((a,b)=>(past?-1:1)*(Date.parse(a.startDate)-Date.parse(b.startDate)));
    return {data,stale:available.length!==sources.length||available.some(s=>s.stale)};
}
export const discoveryApi = {
    state: items => post('/community/discovery/state',{items}),
    mark: (kind,id,field,on) => put('/community/discovery/mark',{kind,id,field,on}),
};

export const eventsApi = {
    discoveryList: discoveryEvents,
    list: (params = {}) => MEMBER_TEST ? memberEvents(params) : get('/events', params),
    // params: { category, upcoming, search, isOfficial, isEndorsed, hostId, page, limit }

    listMine: (params = {}) => get('/events/my', params),
    listAttending: (params = {}) => get('/events/attending', params),

    get: (id) => (/^satlantis-[0-9]+$/.test(id) || (MEMBER_TEST && !(getAccessToken() && /^c[a-z0-9]{24}$/.test(id)))) ? getCalendarEvent(id) : get(`/events/${encodeURIComponent(id)}`),

    create: (data) => post('/events', data),

    update: (id, data) => put(`/events/${id}`, data),

    delete: (id) => del(`/events/${id}`),

    endorse: (id, endorse = true) => put(`/events/${id}/endorse`, { endorse }),

    rsvp: (id, status = 'GOING') => post(`/events/${id}/rsvp`, { status }),

    cancelRsvp: (id) => del(`/events/${id}/rsvp`),
    // A co-host or sponsor's name off the event (theirs, or by whoever can edit it)
    removePartner: (id, partnerId) => del(`/events/${id}/partners/${partnerId}`),
    // A proposed meetup's proposer calling it off (everyone in is told)
    callOff: (id) => post(`/events/${id}/call-off`, {}),
    // One date of a repeating event (its key), called off or brought back (its host side)
    callOffDate: (id, occurrence) => post(`/events/${id}/dates/call-off`, { occurrence }),
    restoreDate: (id, occurrence) => post(`/events/${id}/dates/restore`, { occurrence }),

    invite: (id, userId) => post(`/events/${id}/invite`, { userId }),
    // A proposed meetup's proposer inviting members → { invited, skipped }
    inviteMembers: (id, userIds) => post(`/events/${id}/invites`, { userIds }),

    importUrl: (url) => post('/events/import-url', { url }),

    // Ticketing (non-custodial Lightning payments to the event host)
    buyTicket: (id) => post(`/events/${id}/tickets`),
    // → { ticket: { id, bolt11, amountSats, status, verifySupported, expiresAt, ... } }

    getTicket: (id, ticketId) => get(`/events/${id}/tickets/${ticketId}`),
    // Polling this also triggers server-side LUD-21 settlement verification

    claimTicket: (id, ticketId, preimage) =>
        post(`/events/${id}/tickets/${ticketId}/claim`, { preimage }),

    myEventTickets: (id) => get(`/events/${id}/tickets/mine`),

    myTickets: () => get('/events/tickets/mine'),

    eventTickets: (id) => get(`/events/${id}/tickets`),
    // Host/admin only → { data: [...tickets with buyer], summary: { sold, revenueSats, pending, checkedIn } }

    checkinTicket: (id, ticketId) => post(`/events/${id}/tickets/${ticketId}/checkin`, {}),

    payTicketWithWallet: (id, ticketId, walletType) =>
        post(`/events/${id}/tickets/${ticketId}/pay`, { walletType }),
    // Pays the ticket invoice server-side from the buyer's connected wallet
    // (walletType: 'coinos') → { ticket, paymentStatus: 'PAID' | 'PENDING', preimage? }.
    // Errors carry err.status + err.data.code: 'wallet_not_connected' |
    // 'wallet_token_expired' | 'ticket_not_payable' | 'payment_failed'.
};

// ─── Cowork ───────────────────────────────────────────────────────────────────

export const coworkApi = {
    listVenues: () => get('/cowork/venues'),
    // → { data: Venue[], groups: [{ area, venues: Venue[] }] }

    addVenue: (data) => post('/cowork/venues', data),
    // data: { name, address?, area?, lat?, lng? } → Venue (200 existing | 201 created)

    listSessions: (filter = 'active') => get('/cowork/sessions', { filter }),
    // filter: 'active' | 'past' → { data: Session[] }

    getSession: (id) => get(`/cowork/sessions/${id}`),
    // → Session + attendees: [{ id, name, avatar, nostrPubkey, isHost }]

    createSession: (data) => post('/cowork/sessions', data),
    // data: { title, venueId? | (locationName + lat + lng), note?, amenities?, durationMinutes, startTime? } → Session

    joinSession: (id) => post(`/cowork/sessions/${id}/join`, {}),
    // → { attendeeCount, isAttending: true }

    leaveSession: (id) => del(`/cowork/sessions/${id}/join`),
    // → { attendeeCount, isAttending: false }

    endSession: (id) => post(`/cowork/sessions/${id}/end`, {}),
    // Host/admin only → Session (status: 'ENDED')
};

// ─── Analytics ────────────────────────────────────────────────────────────────

export const analyticsApi = {
    // A member's own pages: { views, saves, followers, pages: [{ kind, id, type?, title, picture, views }] }
    mine: () => get('/analytics/me'),
    builderDashboard: () => get('/analytics/dashboard'),

    investorDashboard: () => get('/analytics/investor-dashboard'),

    project: (id) => get(`/analytics/project/${id}`),

    platform: () => get('/analytics/platform'),
};

// ─── Investor ─────────────────────────────────────────────────────────────────

export const investorApi = {
    requestRole: (data) => post('/investor/request', data),
};

// ─── Vouchers (relay access / onboarding) ────────────────────────────────────
// Public endpoints — work logged-out (the shared request wrapper only attaches
// the Authorization header when a token exists).

export const voucherApi = {
    info: (code) => get(`/vouchers/code/${encodeURIComponent(code)}`),

    redeem: (code, pubkey) =>
        post(`/vouchers/code/${encodeURIComponent(code)}/redeem`, { pubkey }),

    redemptionStatus: (id) => get(`/vouchers/redemptions/${encodeURIComponent(id)}/status`),
};

// ─── Search ───────────────────────────────────────────────────────────────────

export const searchApi = {
    search: (q, type = 'all', page = 1, limit = 10) =>
        get('/search', { q, type, page, limit }),

    suggestions: (q) => get('/search/suggestions', { q }),
};

// ─── Admin ────────────────────────────────────────────────────────────────────

// Where each kind of page's Team actions live.
const ALERT_PATHS = { application: '/admin/explorer/', enquiry: '/admin/explorer/chats/', person: '/admin/crm/', lead: '/admin/media-leads/' };
export const adminApi = {
    buildyJobs: () => get('/admin/buildy/jobs'),
    saveBuildyJob: (id, revision, job) => post('/admin/buildy/jobs/save',{id,revision,job}),
    deleteBuildyJob: (id, revision) => post('/admin/buildy/jobs/'+encodeURIComponent(id)+'/delete',{revision}),
    buildy: () => get('/admin/buildy'),
    saveBuildy: (policy) => post('/admin/buildy', policy),
    // Explorer applications Buildy interviews on WhatsApp. filter: review | decided | all.
    explorerApplications: (params = {}) => get('/admin/explorer', params),
    explorerApplication: (id) => get('/admin/explorer/' + encodeURIComponent(id)),
    // `message`: { text } as the team rewrote it (it keeps its link), or { quiet: true } when it was sent from the phone.
    approveExplorer: (id, message = {}) => post('/admin/explorer/' + encodeURIComponent(id) + '/approve', message),
    // After the call: the invitation to the community group.
    inviteExplorerToGroup: (id, message = {}) => post('/admin/explorer/' + encodeURIComponent(id) + '/invite', message),
    // A nudge for an interview that stalled; Buildy carries on when they answer.
    remindExplorer: (id, text) => post('/admin/explorer/' + encodeURIComponent(id) + '/remind', text ? { text } : {}),
    // The group introduction Buildy posts when they join ('' goes back to Buildy's draft), or now.
    saveExplorerIntro: (id, text) => put('/admin/explorer/' + encodeURIComponent(id) + '/intro', { text }),
    postExplorerIntro: (id) => post('/admin/explorer/' + encodeURIComponent(id) + '/intro/post', {}),
    markExplorerIntroduced: (id) => post('/admin/explorer/' + encodeURIComponent(id) + '/intro/done', {}),
    // A nudge to book the call: `text` only while WhatsApp's 24 hours are open, else the approved template.
    // `seen`: how many had gone when this one was written, so two admins don't both send it.
    remindExplorerCall: (id, language, text, seen) => post('/admin/explorer/' + encodeURIComponent(id) + '/remind-call', { language, seen, ...(text ? { text } : {}) }),
    // Not yet: { code, note, message or quiet: true, followUp: { on, note }, from: the status it was when they opened the sheet }.
    notYetExplorer: (id, decision) => post('/admin/explorer/' + encodeURIComponent(id) + '/not-yet', decision),
    scoreExplorer: (id) => post('/admin/explorer/' + encodeURIComponent(id) + '/score', {}),
    // Team actions: alert other admins about someone (kind: application | enquiry | person), answer an alert, or mark it as done.
    buildyTeam: () => get('/admin/explorer/team'),
    alertBuildy: (kind, id, to, note) => post(ALERT_PATHS[kind] + encodeURIComponent(id) + '/alert', { to, ...(note ? { note } : {}) }),
    replyToAlert: (alertId, note) => post('/admin/explorer/team-actions/' + encodeURIComponent(alertId) + '/reply', { note }),
    setAlertDone: (alertId, done) => post('/admin/explorer/team-actions/' + encodeURIComponent(alertId) + '/done', { done }),
    // "Mark as replied" (nothing is sent), or back to Needs reply. `seen`: the last message they were looking at.
    setReplied: (kind, id, replied, seen) => post(ALERT_PATHS[kind] + encodeURIComponent(id) + '/replied', { replied, ...(replied ? { seen } : {}) }),
    // The row menu: archive, delete for good. kind: application | enquiry.
    archiveBuildy: (kind, id, archived) => post('/admin/explorer/' + (kind === 'enquiry' ? 'chats/' : '') + encodeURIComponent(id) + '/archive', { archived }),
    deleteBuildy: (kind, id) => del('/admin/explorer/' + (kind === 'enquiry' ? 'chats/' : '') + encodeURIComponent(id)),
    // The inbox: every WhatsApp chat on the BIES number. filter: reply | enquiries | all.
    explorerInbox: (params = {}) => get('/admin/explorer/inbox', params),
    explorerChat: (id) => get('/admin/explorer/chats/' + encodeURIComponent(id)),
    replyExplorerChat: (id, text) => post('/admin/explorer/chats/' + encodeURIComponent(id) + '/reply', { text }),
    // Enquiries Buildy answers with its menu: staff take them over and hand them back.
    takeOverExplorerChat: (id) => post('/admin/explorer/chats/' + encodeURIComponent(id) + '/take-over', {}),
    handBackExplorerChat: (id) => post('/admin/explorer/chats/' + encodeURIComponent(id) + '/hand-back', {}),
    // This admin's live alerts: a notification when someone starts chatting with Buildy.
    saveBuildyLiveAlerts: (on) => put('/admin/explorer/live-alerts', { on }),
    // Staff write to an applicant; hand off to staff (Buildy stops) and hand back.
    replyExplorer: (id, text) => post('/admin/explorer/' + encodeURIComponent(id) + '/reply', { text }),
    takeOverExplorer: (id) => post('/admin/explorer/' + encodeURIComponent(id) + '/take-over', {}),
    handBackExplorer: (id) => post('/admin/explorer/' + encodeURIComponent(id) + '/hand-back', {}),
    // `extra`: before the call { message } or { quiet: true }; after it { code: 'not_fit', message (only if the team wrote one) }; `from`: the status it was when they opened the sheet.
    declineExplorer: (id, reason, extra = {}) => post('/admin/explorer/' + encodeURIComponent(id) + '/decline', { reason, ...extra }),
    // Correct the name or email they applied with (a typo on the form).
    editExplorerDetails: (id, details) => put('/admin/explorer/' + encodeURIComponent(id) + '/details', details),
    explorerSettings: () => get('/admin/explorer/settings'),
    saveExplorerSettings: (settings) => put('/admin/explorer/settings', settings),
    explorerScore: () => get('/admin/explorer/score'),
    setExplorerScoreRemoved: (id, removed) => put('/admin/explorer/' + encodeURIComponent(id) + '/score-removed', { removed }),
    saveExplorerNote: (id, note) => put('/admin/explorer/' + encodeURIComponent(id) + '/note', { note }),
    // Media Leads: Media Engine applicants Buildy screens on WhatsApp. filter: review | open | scheduled | all | archived.
    mediaLeads: (params = {}) => get('/admin/media-leads', params),
    mediaLead: (id) => get('/admin/media-leads/' + encodeURIComponent(id)),
    // An enquiry in the inbox that's about the Media Engine goes on as a lead: { id }.
    mediaLeadFromChat: (chatId, business) => post('/admin/media-leads/from-chat', { chatId, business }),
    // `decision`: { text } as the team rewrote it, or { quiet: true } to send nothing; `note` for the
    // team; `from`, the status it was when they opened the sheet. "Not yet" adds { code, checkIn: { on, note, to } }.
    approveMediaLead: (id, decision = {}) => post('/admin/media-leads/' + encodeURIComponent(id) + '/approve', decision),
    declineMediaLead: (id, decision = {}) => post('/admin/media-leads/' + encodeURIComponent(id) + '/decline', decision),
    notYetMediaLead: (id, decision) => post('/admin/media-leads/' + encodeURIComponent(id) + '/not-yet', decision),
    setMediaLeadCheckIn: (id, checkIn) => put('/admin/media-leads/' + encodeURIComponent(id) + '/check-in', checkIn),
    clearMediaLeadCheckIn: (id) => del('/admin/media-leads/' + encodeURIComponent(id) + '/check-in'),
    // A reminder to book their call: `text` only while WhatsApp's 24 hours are open; `seen`: how many had gone.
    remindMediaLeadCall: (id, language, text, seen) => post('/admin/media-leads/' + encodeURIComponent(id) + '/remind-call', { language, seen, ...(text ? { text } : {}) }),
    // After the call: won | lost. review reopens it. `from`: the status they were looking at.
    setMediaLeadOutcome: (id, status, from) => post('/admin/media-leads/' + encodeURIComponent(id) + '/outcome', { status, from }),
    scoreMediaLead: (id) => post('/admin/media-leads/' + encodeURIComponent(id) + '/score', {}),
    saveMediaLeadNote: (id, note) => put('/admin/media-leads/' + encodeURIComponent(id) + '/note', { note }),
    replyMediaLead: (id, text) => post('/admin/media-leads/' + encodeURIComponent(id) + '/reply', { text }),
    takeOverMediaLead: (id) => post('/admin/media-leads/' + encodeURIComponent(id) + '/take-over', {}),
    handBackMediaLead: (id) => post('/admin/media-leads/' + encodeURIComponent(id) + '/hand-back', {}),
    archiveMediaLead: (id, archived) => post('/admin/media-leads/' + encodeURIComponent(id) + '/archive', { archived }),
    deleteMediaLead: (id) => del('/admin/media-leads/' + encodeURIComponent(id)),
    mediaLeadSettings: () => get('/admin/media-leads/settings'),
    saveMediaLeadSettings: (settings) => put('/admin/media-leads/settings', settings),
    // Staff → CRM (beta)
    crmPeople: (params = {}) => get('/admin/crm', params),
    crmPerson: (id) => get('/admin/crm/' + encodeURIComponent(id)),
    addCrmPerson: (person) => post('/admin/crm', person),
    updateCrmPerson: (id, changes) => put('/admin/crm/' + encodeURIComponent(id), changes),
    deleteCrmPerson: (id) => del('/admin/crm/' + encodeURIComponent(id)),
    setCrmEmailUpdates: (id, choice) => put('/admin/crm/' + encodeURIComponent(id) + '/email-updates', choice),
    crmProfileAgain: (id) => post('/admin/crm/' + encodeURIComponent(id) + '/profile', {}),
    addCrmCall: (id, call) => post('/admin/crm/' + encodeURIComponent(id) + '/calls', call),
    crmCall: (id, callId) => get('/admin/crm/' + encodeURIComponent(id) + '/calls/' + encodeURIComponent(callId)),
    readCrmCallAgain: (id, callId) => post('/admin/crm/' + encodeURIComponent(id) + '/calls/' + encodeURIComponent(callId) + '/read', {}),
    deleteCrmCall: (id, callId) => del('/admin/crm/' + encodeURIComponent(id) + '/calls/' + encodeURIComponent(callId)),
    // A day to follow up: Buildy notifies `to` (admin ids; empty: me) that morning. Done clears it.
    setCrmFollowUp: (id, followUp) => put('/admin/crm/' + encodeURIComponent(id) + '/follow-up', followUp),
    clearCrmFollowUp: (id) => del('/admin/crm/' + encodeURIComponent(id) + '/follow-up'),
    crmForExplorer: (applicationId) => get('/admin/crm/explorer/' + encodeURIComponent(applicationId)),
    addExplorerCall: (applicationId, call) => post('/admin/crm/explorer/' + encodeURIComponent(applicationId) + '/calls', call),
    users: (params = {}) => get('/admin/users', params),
    banUser: (id, banned) => put(`/admin/users/${id}/ban`, { banned }),
    setRole: (id, role) => put(`/admin/users/${id}/role`, { role }),
    setAdmin: (id, isAdmin) => put(`/admin/users/${id}/admin`, { isAdmin }),
    // Member app access without a Satlantis membership.
    setAppAccess: (id, granted) => put(`/admin/users/${id}/app-access`, { granted }),
    verifyUser: (id) => put(`/admin/users/${id}/verify`, {}),
    removeNip05: (id) => del(`/admin/users/${id}/nip05`),
    featureProject: (id, featured) => put(`/admin/projects/${id}/feature`, { featured }),
    deleteProject: (id) => del(`/admin/projects/${id}`),
    changeProjectOwner: (id, newOwnerId) => put(`/admin/projects/${id}/owner`, { newOwnerId }),
    listProjects: (params = {}) => get('/admin/projects', params),
    reviewProject: (id, action) => put(`/admin/projects/${id}/review`, { action }),
    listEvents: (params = {}) => get('/admin/events', params),
    featureEvent: (id, featured) => put(`/admin/events/${id}/feature`, { featured }),
    // A host's invitation for BIES to co-host: accept names BIES's own page as a co-host.
    answerCohost: (id, accept) => post(`/admin/events/${id}/cohost`, { accept }),
    deleteUser: (id) => del(`/admin/users/${id}`),
    trashedUsers: (params = {}) => get('/admin/users/trash', params),
    restoreUser: (id) => put(`/admin/users/${id}/restore`, {}),
    // deletionRequest: the member asked to be deleted, so relays forget the account too.
    purgeUser: (id, { deletionRequest = false } = {}) =>
        del(`/admin/users/${id}/purge${deletionRequest ? '?deletionRequest=true' : ''}`),
    syncAccounts: (sourceUserId, targetUserId, deleteSource) =>
        post('/admin/users/sync', { sourceUserId, targetUserId, deleteSource }),
    auditLogs: (params = {}) => get('/admin/audit-logs', params),
    broadcast: (message) => post('/admin/broadcast', { message }),
    clearCache: (pattern = '') => post('/admin/cache/clear', { pattern }),
    investorRequests: (params = {}) => get('/admin/investor-requests', params),
    updateInvestorRequest: (id, status) => put(`/admin/investor-requests/${id}`, { status }),
    reports: (params = {}) => get('/admin/reports', params),
    resolveReport: (id, data) => put(`/admin/reports/${id}`, data),
    removeReportedNote: (id) => del(`/admin/reports/${id}/note`),
    deleteEndorsement: (id) => del(`/admin/endorsements/${id}`),
    feedback: (params = {}) => get('/admin/feedback', params),
    updateFeedback: (id, data) => put(`/admin/feedback/${id}`, data),
    deleteFeedback: (id) => del(`/admin/feedback/${id}`),
    adjustPoints: (data) => post('/admin/points/adjust', data),
    listPointEvents: (params = {}) => get('/admin/points/events', params),
    recomputePoints: () => post('/admin/points/recompute', {}),
    grantBadge: (data) => post('/admin/points/badges/grant', data),
    revokeBadge: (userId, badgeId) => del(`/admin/points/badges/${userId}/${badgeId}`),
    listBounties: (params = {}) => get('/admin/bounties', params),
    deleteBounty: (id) => del(`/admin/bounties/${id}`),
    featureBounty: (id, featured) => post(`/admin/bounties/${id}/feature`, { featured }),
    listDirectory: (params = {}) => get('/admin/directory', params),
    reviewDirectoryListing: (id, action) => put(`/admin/directory/${id}/review`, { action }),
    featureDirectoryListing: (id, featured) => put(`/admin/directory/${id}/feature`, { featured }),
    recomputeDirectoryScores: () => post('/admin/directory/recompute', {}),
    deleteDirectoryListing: (id) => del(`/admin/directory/${id}`),
    // BIES's own page: events hosted as it are BIES events
    setListingOfficial: (id, official) => put(`/admin/directory/${id}/official`, { official }),
    listDirectoryTransfers: () => get('/admin/directory/transfers'),
    moveDirectoryListing: (id, userId) => post(`/admin/directory/${id}/owner`, { userId }),
    listCourses: (params = {}) => get('/admin/courses', params),
    reviewCourse: (id, action, note) => put(`/admin/courses/${id}/review`, note ? { action, note } : { action }),
    featureCourse: (id, featured) => put(`/admin/courses/${id}/feature`, { featured }),
    deleteCourse: (id) => del(`/admin/courses/${id}`),
    createVoucher: (data) => post('/vouchers', data),
    listVouchers: () => get('/vouchers'),
    voucherRedemptions: (id) => get(`/vouchers/${id}/redemptions`),
    revokeVoucher: (id, revokeAccess) => post(`/vouchers/${id}/revoke`, { revokeAccess }),
    revokeRedemption: (id, revokeAccess) => post(`/vouchers/redemptions/${id}/revoke`, { revokeAccess }),
    updateFlags: (data) => put('/admin/flags', data),
};

// ─── Runtime feature flags (public read; admin write via adminApi) ──────────

export const flagsApi = {
    get: () => get('/flags'),
};

// ─── Courses (LMS) ───────────────────────────────────────────────────────────

export const coursesApi = {
    list: (params = {}) => get('/courses', params),
    // params: { category, level, search, sort: 'recent'|'popular', page, limit } — free courses only
    get: (id) => get(`/courses/${id}`),
    listMine: () => get('/courses/my'),
    listEnrolled: () => get('/courses/enrolled'),
    create: (data) => post('/courses', data),
    update: (id, data) => put(`/courses/${id}`, data),
    delete: (id) => del(`/courses/${id}`),
    submit: (id) => post(`/courses/${id}/submit`, {}),
    setNostrRefs: (id, data) => post(`/courses/${id}/nostr-refs`, data),

    // Lessons (authoring)
    createLesson: (courseId, data) => post(`/courses/${courseId}/lessons`, data),
    updateLesson: (courseId, lessonId, data) => put(`/courses/${courseId}/lessons/${lessonId}`, data),
    deleteLesson: (courseId, lessonId) => del(`/courses/${courseId}/lessons/${lessonId}`),
    reorderLessons: (courseId, order) => put(`/courses/${courseId}/lessons/reorder`, { order }),

    // Learning (getLesson is the entitlement-gated content endpoint — 402 = paywall)
    getLesson: (courseId, lessonId) => get(`/courses/${courseId}/lessons/${lessonId}`),
    enroll: (id) => post(`/courses/${id}/enroll`, {}),
    unenroll: (id) => del(`/courses/${id}/enroll`),
    progress: (id) => get(`/courses/${id}/progress`),
    completeLesson: (courseId, lessonId, meta = {}) =>
        put(`/courses/${courseId}/lessons/${lessonId}/progress`, { completed: true, meta }),
    submitQuiz: (courseId, lessonId, answers) =>
        post(`/courses/${courseId}/lessons/${lessonId}/quiz`, { answers }),
    // Courses are free for now: the app never calls the server's purchase routes
    // (they stay for older app builds).
};

// ─── Content (Media / Blog / Resources) ──────────────────────────────────────

export const contentApi = {
    articles: (params = {}) => get('/content/articles', params),
    // params: { category, search, page, limit }

    article: (idOrSlug) => get(`/content/articles/${idOrSlug}`),

    videos: (params = {}) => get('/content/videos', params),

    resources: (params = {}) => get('/content/resources', params),
};

// ─── News Settings & Feeds ──────────────────────────────────────────────────

export const newsApi = {
    settings: () => get('/news/settings'),
    twitterFeed: () => get('/news/twitter-feed'),
    liveFeed: (keyword) => get('/news/live-feed', keyword ? { keyword } : {}),
    updateSettings: (data) => put('/news/settings', data),
};

// ─── Feedback ───────────────────────────────────────────────────────────────

export const feedbackApi = {
    // A report: its type, page id, message, the app's details (deviceInfo.js)
    // and a screenshot (a File) if there is one, sent as a form.
    submit: ({ type, page, message, device, screenshot }) => {
        const fd = new FormData();
        fd.append('type', type);
        fd.append('page', page || '');
        fd.append('message', message);
        fd.append('device', JSON.stringify(device || {}));
        if (screenshot) fd.append('file', screenshot);
        return uploadFile('/feedback', fd);
    },
};

// ─── Media (Live Feeds) ──────────────────────────────────────────────────────

export const mediaApi = {
    substack: () => get('/media/substack'),
    youtube: () => get('/media/youtube'),
    getReadState: () => get('/settings/media-read'),
    // Legacy full-array replace — prefer toggleReadState / bulkReadState below
    saveReadState: (data) => put('/settings/media-read', data),
    // Atomically add/remove a single item: itemType is 'watched' | 'read'
    toggleReadState: (itemId, itemType, value) =>
        post('/settings/media-read/toggle', { itemId, itemType, value }),
    // Server-side merge of add/remove deltas: { watched: [], read: [] } each
    bulkReadState: (add = {}, remove = {}) =>
        post('/settings/media-read/bulk', { add, remove }),
};

// ─── User Preferences (persistent across login/logout) ──────────────────────

// Settings → Notifications: push on or off, and what to push (the bell keeps everything);
// Settings → Privacy: who sees what on your profile (server: services/profilePrivacy.ts)
export const settingsApi = {
    get: () => get('/settings'),
    updateNotifications: (data) => put('/settings/notifications', data),
    getPrivacy: () => get('/settings/privacy'),
    updatePrivacy: (data) => put('/settings/privacy', data),
    // Settings → Nostr: the public Nostr profile (server: controllers/publicNostr.controller.ts)
    getNostr: (params = {}) => get('/settings/nostr', params), // { preview: 0 } skips reading public relays
    updateNostr: (data) => put('/settings/nostr', data), // { on, parts }
    publishNostr: (body = {}) => post('/settings/nostr/publish', body), // { seenAt, event }
};

// BIES Talents: what members offer to do, with their proof of work (members only).
export const talentApi = {
    list: (params = {}) => get('/talent', params),
    // params: { search, category, workType, available, remote, btc, userId, page, limit }

    get: (id) => get(`/talent/${id}`),

    create: (data) => post('/talent', data),

    update: (id, data) => put(`/talent/${id}`, data),

    delete: (id) => del(`/talent/${id}`),
};

// A shared page's public preview, for people not signed in (server: preview.controller.ts).
// section: 'trusted' | 'farms' | 'opportunities' | 'talents'
export const previewApi = {
    get: (section, id) => get(`/preview/${section}/${encodeURIComponent(id)}`),
};

// Photo albums: a member's, or a farm's or business's (server: album.controller.ts)
export const albumsApi = {
    forUser: (userId) => get('/albums', { user: userId }),
    forListing: (listingId) => get('/albums', { listing: listingId }),
    get: (id) => get(`/albums/${id}`),
    create: (data) => post('/albums', data),
    update: (id, data) => request('PATCH', `/albums/${id}`, data),
    delete: (id) => del(`/albums/${id}`),
    addPhotos: (id, photos) => post(`/albums/${id}/photos`, { photos }),
    updatePhoto: (id, photoId, data) => request('PATCH', `/albums/${id}/photos/${photoId}`, data),
    deletePhoto: (id, photoId) => del(`/albums/${id}/photos/${photoId}`),
};

export const preferencesApi = {
    get: () => get('/settings/preferences'),
    save: (data) => put('/settings/preferences', data),
};

// ─── Health ───────────────────────────────────────────────────────────────────

export const healthApi = {
    check: () => get('/health'),
};

// ─── Wallet (Coinos, server-mediated) ────────────────────────────────────────

export const satlantisWalletApi = {
    open: (owner, proof) => post(`/satlantis-wallet/${owner}/session`, proof ? { proof } : {}),
    history: owner => get(`/satlantis-wallet/${owner}/history`),
    contacts: (owner, id) => get(`/satlantis-wallet/${owner}/contacts`, id ? { id } : undefined),
    contactSharing: owner => get(`/satlantis-wallet/${owner}/contacts/sharing`),
    setContactSharing: (owner, enabled) => post(`/satlantis-wallet/${owner}/contacts/sharing`, { enabled }),
    receive: (owner, amount, memo) => post(`/satlantis-wallet/${owner}/receive`, { amount, memo }),
    pay: (owner, invoice) => post(`/satlantis-wallet/${owner}/pay`, { invoice }),
};

export const walletApi = {
    createCoinos: (username) => post('/wallet/coinos/create', { username }),
    connectCoinos: (username, password) => post('/wallet/coinos/connect', { username, password }),
    disconnectCoinos: () => post('/wallet/coinos/disconnect'),
    coinosBalance: () => get('/wallet/coinos/balance'),
    coinosPay: (bolt11) => post('/wallet/coinos/pay', { bolt11 }),
    // -> { pr: string /* bolt11 */, hash: string }
    coinosInvoice: (amountSats, memo) => post('/wallet/coinos/invoice', { amountSats, ...(memo ? { memo } : {}) }),
    // -> { transactions: [{ type: 'incoming'|'outgoing', amountSats, createdAt, memo, hash }] }
    coinosTransactions: (limit = 20) => get(`/wallet/coinos/transactions?limit=${limit}`),
};

// ─── WebSocket client ─────────────────────────────────────────────────────────

export class BiesWebSocket {
    constructor(onMessage, onConnect, onDisconnect) {
        this.onMessage = onMessage;
        this.onConnect = onConnect;
        this.onDisconnect = onDisconnect;
        this.ws = null;
        this.reconnectDelay = 1000;
        this.maxReconnectDelay = 30000;
        this.shouldReconnect = true;
    }

    async connect() {
        if (!this.shouldReconnect) return;
        const generation = sessionGeneration();
        const token = await freshAccessToken();
        if (!token || !this.shouldReconnect || generation !== sessionGeneration()) return;

        // The token travels as a subprotocol, not in the URL, which proxies log.
        const wsUrl = BASE_URL.replace(/^http/, 'ws').replace(/\/api(?:\/member)?\/?$/, '') + '/ws';

        try {
            const socket = new WebSocket(wsUrl, ['bies.v1', token]);
            this.ws = socket;
            const active = () => this.shouldReconnect && this.ws === socket && generation === sessionGeneration();

            socket.onopen = () => {
                if (!active()) return;
                console.log('[WS] Connected');
                if (this.onConnect) this.onConnect();
            };

            socket.onmessage = (event) => {
                if (!active()) return;
                try {
                    const data = JSON.parse(event.data);
                    // The server sends this once the session check passed.
                    // Only then is it safe to reconnect quickly again: it can
                    // accept the connection and still close it right after.
                    if (data.type === 'connected') this.reconnectDelay = 1000;
                    if (this.onMessage) this.onMessage(data);
                } catch { /* ignore */ }
            };

            socket.onclose = (event) => {
                if (!active()) return;
                if (this.onDisconnect) this.onDisconnect();
                // 4003: the session has ended (logout elsewhere, ban, deletion).
                if (event.code === 4003) {
                    this.shouldReconnect = false;
                    endSession({ force: true });
                    return;
                }
                if (!this.shouldReconnect) return;
                const reconnect = () => setTimeout(() => { if (active()) this.connect(); }, this.reconnectDelay);
                // 4001: the token was refused; get a new one before retrying.
                if (event.code === 4001 && token === getAccessToken()) {
                    refreshSession().then((fresh) => { if (fresh) reconnect(); }).catch(reconnect);
                } else {
                    reconnect();
                }
                this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxReconnectDelay);
            };

            socket.onerror = () => {
                socket.close();
            };
        } catch { /* noop */ }
    }

    send(data) {
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(data));
        }
    }

    disconnect() {
        this.shouldReconnect = false;
        this.ws?.close();
    }
}
