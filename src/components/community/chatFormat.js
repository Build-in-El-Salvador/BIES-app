/**
 * How Community and Messages name things (the design study's F29 and the
 * channel list): relative day chips, clock times, channel names and tile
 * tones. Pure module (no browser globals or React) so it runs under
 * `node --test`.
 */

const localDay = (date) => [date.getFullYear(), date.getMonth(), date.getDate()].join('-');

/**
 * The chip over a day's messages: "Today", "Yesterday", else "Sat, Nov 28"
 * (with the year when it isn't this year), in the reader's language.
 * The options give the translated "Today" and "Yesterday".
 */
export function dayLabel(time, now = Date.now(), { today = 'Today', yesterday = 'Yesterday', locale = 'en-US' } = {}) {
    const date = new Date(time);
    const current = new Date(now);
    if (localDay(date) === localDay(current)) return today;
    const before = new Date(current);
    before.setDate(before.getDate() - 1);
    if (localDay(date) === localDay(before)) return yesterday;
    const sameYear = date.getFullYear() === current.getFullYear();
    return new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(date);
}

/** A message's clock time: "9:14 AM". */
export const clockTime = (time, locale = 'en-US') => new Date(time).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });

/** The locale dates and times use: US order for English, the reader's own otherwise. */
export const dateLocale = (language) => (String(language || 'en').startsWith('es') ? 'es' : 'en-US');

/**
 * A channel's name as members read it. Older channels were named like
 * slugs ("building-projects"); those read as "Building projects". Names an
 * admin typed ("Welcome & guide", "AI Chat") are shown as they are.
 */
export function channelName(name) {
    const value = String(name || '');
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) return value;
    const words = value.replace(/-/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
}

// The study's category tones, by the categories BIES ships with.
const CATEGORY_TONES = { start: 'gold', 'community-chats': 'sky', 'work-learning': 'fig', clubs: 'leaf', team: 'sand', staff: 'sand', topics: 'rose' };
const CYCLE = ['gold', 'sky', 'fig', 'leaf', 'sand', 'rose'];

/** The tile tone of a category's channels: the study's for known ones, else by position. */
export function categoryTone(category, index = 0) {
    const id = String(category?.id || '').toLowerCase();
    if (CATEGORY_TONES[id]) return CATEGORY_TONES[id];
    return CYCLE[Math.abs(index) % CYCLE.length];
}

/** Lower-cased, accent-free text for searching names and messages. */
export const searchText = (value) => String(value || '').toLocaleLowerCase().normalize('NFD').replace(/\p{Mark}/gu, '');

/** Whether every word of `query` is in one of `fields`. */
export function matchesAll(query, ...fields) {
    const terms = searchText(query).trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    const haystack = fields.map(searchText).join(' ');
    return terms.every((term) => haystack.includes(term));
}

/** A member's first name, for the frequent-contact strip. */
/**
 * Someone hidden from Members whom the viewer isn't connected to: the server
 * sends only their name and picture (community.routes.ts shownPeople), for
 * their group messages. Not someone to find and follow in Messages.
 */
export const hiddenContact = (contact) => Boolean(contact?.unlisted && !contact.userId);

export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || String(name || '');

/**
 * Where a channel or category moved one place up (`step` -1) or down (+1)
 * lands, for the server's move call: before an item, or at the end (null).
 * Null when it can't move that way.
 */
export function moveTarget(list, id, step) {
    const index = list.findIndex((item) => item.id === id);
    if (index < 0) return null;
    const to = index + step;
    if (to < 0 || to >= list.length) return null;
    const rest = list.filter((item) => item.id !== id);
    return { beforeId: rest[to]?.id ?? null };
}
