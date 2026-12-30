// How Media Leads shows a lead (AdminMediaLeads.jsx and the WhatsApp inbox). Tests: mediaLeadFormat.test.js.

const TONES = { form: undefined, buildy: 'ongoing', withStaff: 'warm', review: 'warm', linkSent: 'ongoing', linkHeld: 'warm', linkFailed: 'declined', booked: 'good', won: 'good', lost: 'declined', not_yet: 'notyet', declined: 'declined' };

// A call link that hasn't reached them yet: waiting for their next message, or refused by WhatsApp.
const LINKS = { held: 'linkHeld', failed: 'linkFailed' };

/** A lead's status as [string key (lks.leads.status.*), tone]. */
export function leadTag(lead) {
    const key = lead.status === 'awaiting' ? 'form'
        : lead.status === 'screening' ? (lead.withStaff ? 'withStaff' : 'buildy')
            : lead.status === 'scheduled' ? (lead.callStartAt && !lead.callCanceledAt ? 'booked' : LINKS[lead.linkPending] ?? 'linkSent') : lead.status;
    return [key, TONES[key]];
}

/** Their booked call is over. */
export const callEnded = (lead, now = Date.now()) => Boolean(lead.callStartAt) && !lead.callCanceledAt && new Date(lead.callEndAt || lead.callStartAt).getTime() < now;

/**
 * A lead's page has four steps: 1 screening (Buildy's questions on WhatsApp),
 * 2 review (send the call link, "Not yet", or decline), 3 the call they book on
 * Calendly, and 4 how it ended (won, "Not yet" or lost).
 */
export const LEAD_STEPS = [1, 2, 3, 4];

/** Buildy still has it, or they haven't written yet. */
const screening = (lead) => lead.status === 'awaiting' || (lead.status === 'screening' && !lead.withStaff);
/** Waiting for the team's first decision; Buildy isn't in the middle of its questions. */
export const canDecide = (lead) => ['awaiting', 'review'].includes(lead.status) || (lead.status === 'screening' && lead.withStaff);

/** Where the lead is: 1–4, or 5 once it's won. "Not yet" and a decline stay at the step they were decided in. */
export function leadStep(lead, now = Date.now()) {
    if (screening(lead)) return 1;
    if (lead.status === 'scheduled') return callEnded(lead, now) ? 4 : 3;
    if (lead.status === 'won') return 5;
    if (lead.status === 'lost') return 4;
    if (lead.status === 'not_yet') return lead.closedAt ? 4 : 2;
    return 2;
}

/** One step's state (StepParts.jsx): done, now, next, declined (also lost), notyet, or off (it ended earlier). */
export function leadStepState(lead, n, now = Date.now()) {
    const current = leadStep(lead, now);
    if (n < current) return 'done';
    const closed = { not_yet: 'notyet', declined: 'declined', lost: 'declined' }[lead.status];
    if (closed) return n === current ? closed : 'off';
    return n === current ? 'now' : 'next';
}

/** What ⋯ → Change status offers a lead the team closed. */
export function leadChoices(lead) {
    if (lead.status === 'won') return ['lost', 'notyet', 'review'];
    if (lead.status === 'lost') return ['won', 'notyet', 'approve', 'review'];
    if (lead.status === 'not_yet') return lead.closedAt ? ['won', 'lost', 'approve', 'review'] : ['approve', 'decline', 'review'];
    if (lead.status === 'declined') return ['notyet', 'approve', 'review'];
    return [];
}

/** Whether a sheet the ⋯ menu links to (?do=) has something to do here. */
export function leadCanDo(lead, what) {
    if (what === 'remindcall') return Boolean(lead.canRemindCall);
    if (what === 'status') return leadChoices(lead).length > 0;
    if (!['approve', 'notyet', 'decline'].includes(what)) return false;
    return canDecide(lead) || (what === 'notyet' && lead.status === 'scheduled') || leadChoices(lead).includes(what);
}

/** A WhatsApp number as people dial it: "+503 7000 0000". */
export function shownNumber(number) {
    const local = /^\+?503(\d{4})(\d{4})$/.exec(number || '');
    return local ? '+503 ' + local[1] + ' ' + local[2] : number || '';
}

/** A WhatsApp chat with exactly this number. */
export const chatUrl = (number) => 'https://wa.me/' + String(number || '').replace(/\D/g, '');

/** Where one of their links opens ('' when it isn't clearly one): "@name" is Instagram, "name.com/x" a website. */
export function socialUrl(social) {
    const text = String(social || '').trim();
    if (/\s/.test(text)) return '';
    const handle = /^@([a-z0-9._]{1,30})$/i.exec(text);
    if (handle) return 'https://www.instagram.com/' + handle[1] + '/';
    const address = /^https?:\/\//i.test(text) ? text : /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/|$)/i.test(text) ? 'https://' + text : '';
    try {
        const url = new URL(address);
        return url.username || !url.hostname.includes('.') ? '' : url.href;
    } catch { return ''; }
}

/** A page Buildy opened, short enough to read in a line: "example.com/menu". */
export function shortUrl(url) {
    try {
        const u = new URL(url);
        return u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '');
    } catch { return String(url || ''); }
}

/** "2027-02" as "February 2027". */
export function monthYear(month, lang) {
    const m = /^(\d{4})-(\d{2})$/.exec(month || '');
    return m ? new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric' }).format(new Date(Number(m[1]), Number(m[2]) - 1, 1)) : '';
}

/** The months to pick a start from: this one and the next 17, and the one chosen now. */
export function monthChoices(chosen, now = new Date()) {
    const months = Array.from({ length: 18 }, (_, i) => {
        const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    });
    return chosen && !months.includes(chosen) ? [chosen, ...months] : months;
}
