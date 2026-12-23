/**
 * The six steps of an Explorer application (Staff → Buildy → Explorer
 * applications): 1 screening (Buildy's interview on WhatsApp), 2 review (send
 * the call link, or decline), 3 the interview call they book on Calendly,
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

/** Decided after the call: approved, or declined then (the list sends `afterCall`, an application `afterCallAt`). */
const pastTheCall = (app) => app.status === 'approved' || (app.status === 'declined' && Boolean(app.afterCallAt || app.afterCall));

/** The booked call is over and its transcript isn't in: the list and step 4 say so, until it is (after the decision too). */
export const transcriptMissing = (app, transcript, now = Date.now()) =>
    (app.status === 'scheduled' || pastTheCall(app)) && callOver(app, now) && !transcript;

/** Where the application is: 1–6, or 7 once all six are done. */
export function currentStep(app, transcript, now = Date.now()) {
    if (app.status === 'awaiting' || (app.status === 'interview' && !app.withStaff)) return 1;
    // Waiting for the team, or a chat staff took over before Buildy finished: the team decides.
    if (app.status === 'review' || app.status === 'interview') return 2;
    if (app.status === 'declined') return app.afterCallAt || app.afterCall ? 5 : 2;
    if (app.status === 'scheduled') return transcript ? 5 : callOver(app, now) ? 4 : 3;
    if (app.status === 'approved') return app.introducedAt ? 7 : 6;
    return 1;
}

/**
 * One step's state: done, now (to do), next (still to come), declined (where
 * it ended), off (not reached: it ended earlier), or skipped (passed without
 * it: no transcript, and no booked call that says one is missing).
 */
export function stepState(app, n, transcript, now = Date.now()) {
    const current = currentStep(app, transcript, now);
    if (n === 4 && current > 4 && !transcript) return transcriptMissing(app, transcript, now) ? 'now' : 'skipped';
    if (app.status === 'declined') return n < current ? 'done' : n === current ? 'declined' : 'off';
    return n < current ? 'done' : n === current ? 'now' : 'next';
}
