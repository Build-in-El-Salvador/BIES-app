/**
 * The six steps of an Explorer application (Staff → Buildy → Membership
 * applications): 1 screening (Buildy's interview on WhatsApp), 2 review (send
 * the call link, "Not yet", or decline), 3 the interview call they book on Calendly,
 * 4 its transcript, 5 the final decision after the call, and 6 their welcome
 * in the community group. `transcript` is whether a call transcript is in
 * (their CRM record has one).
 */
export const STEP_KEYS = ['screening', 'review', 'call', 'transcript', 'final', 'welcome'];

/** Profile whose score is shown when deciding after the call. */
export const decisionProfile = app => app.crm?.score ?? app.profile;

export const languageLabel = language => language === 'es' || language === 'en' ? language : 'unknown';

/** Send only the fields edited since this staff member opened the sheet. */
export function detailsChanges(original, draft) {
    const name = draft.name.trim();
    const email = draft.email.trim().toLowerCase();
    return {
        ...(name !== original.name && { name }),
        ...(email !== original.email.toLowerCase() && { email }),
        ...(draft.language !== original.language && { language: draft.language }),
    };
}

/** A completed step can be reopened. Future steps open only for these two early actions. */
export function canToggleStep(app, n, state) {
    if (state === 'done' || state === 'skipped') return true;
    if (state !== 'next') return false;
    return (n === 5 && app.status === 'scheduled') || (n === 6 && Boolean(app.introduction));
}

const HALF_HOUR = 30 * 60e3;

/** The call they booked is over: Calendly's end time (or half an hour after the start) has passed. Never a canceled one. */
export function callOver(app, now = Date.now()) {
    if (!app?.callStartAt || app.callCanceledAt) return false;
    const end = app.callEndAt ? new Date(app.callEndAt).getTime() : new Date(app.callStartAt).getTime() + HALF_HOUR;
    return Number.isFinite(end) && end <= now;
}

const LINK_KEYS = { held: 'linkHeld', failed: 'linkFailed' };
/** An application's status as a string key (lks.explorer.status.*): an interview staff took over is with staff, and a call link that hasn't reached them (`link`: held or failed) says so. */
export const statusKey = (status, withStaff = false, link = '') => (status === 'interview' && withStaff ? 'withStaff'
    : (status === 'scheduled' && LINK_KEYS[link]) || status);

/** Declined, or "Not yet": it stopped where that was decided, and the team can still change it. */
export const isClosed = (app) => app.status === 'declined' || app.status === 'not_yet';

/** Decided after the call (the list sends `afterCall`, an application `afterCallAt`). */
export const decidedAfterCall = (app) => Boolean(app.afterCallAt || app.afterCall);
const pastTheCall = (app) => app.status === 'approved' || (isClosed(app) && decidedAfterCall(app));

/** What ⋯ → Change status offers someone declined or "Not yet". */
export const statusChoices = (status) => (status === 'declined' ? ['notyet', 'approve', 'invite']
    : status === 'not_yet' ? ['approve', 'invite', 'decline'] : []);

/** The booked call is over and its transcript isn't in: the list and step 4 say so, until it is (after the decision too). */
export const transcriptMissing = (app, transcript, now = Date.now()) =>
    (app.status === 'scheduled' || pastTheCall(app)) && callOver(app, now) && !transcript;

/** Where the application is: 1–6, or 7 once all six are done. */
export function currentStep(app, transcript, now = Date.now()) {
    if (app.status === 'awaiting' || (app.status === 'interview' && !app.withStaff)) return 1;
    // Waiting for the team, or a chat staff took over before Buildy finished: the team decides.
    if (app.status === 'review' || app.status === 'interview') return 2;
    if (isClosed(app)) return decidedAfterCall(app) ? 5 : 2;
    if (app.status === 'scheduled') return transcript ? 5 : callOver(app, now) ? 4 : 3;
    if (app.status === 'approved') return app.introducedAt ? 7 : 6;
    return 1;
}

/**
 * One step's state: done, now (to do), next (still to come), declined or
 * notyet (where it stopped), off (not reached: it ended earlier), or skipped (passed without
 * it: no transcript, and no booked call that says one is missing).
 */
export function stepState(app, n, transcript, now = Date.now()) {
    const current = currentStep(app, transcript, now);
    if (n === 4 && current > 4 && !transcript) return transcriptMissing(app, transcript, now) ? 'now' : 'skipped';
    if (isClosed(app)) return n < current ? 'done' : n > current ? 'off' : app.status === 'declined' ? 'declined' : 'notyet';
    return n < current ? 'done' : n === current ? 'now' : 'next';
}

/** Approved straight from Declined or "Not yet" at review: no call link went (the server dates both decisions the same). */
export const approvedDirectly = (app) => app.status === 'approved' && Boolean(app.afterCallAt) && app.decidedAt === app.afterCallAt;

/** The WhatsApp message a decision sent: the first one written since it was made (`at`), and before the next decision (`until`). */
export const decisionMessage = (app, at, until) => (at ? (app.messages || []).find((m) => m.decision
    && new Date(m.createdAt) >= new Date(at) && !(until && new Date(until) > new Date(at) && new Date(m.createdAt) >= new Date(until))) : undefined);
