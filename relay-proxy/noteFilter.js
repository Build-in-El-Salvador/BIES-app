import { findObjectionable } from './contentFilter.js';

// What members write that others read, and where its words are: posts and
// replies on the Feed (kind 1), in their text; marketplace listings (kind
// 30402, NIP-99), in their description and their title, summary, place and
// topic tags. A listing published through the server is screened there too
// (marketplace.routes.ts); one signed in the app comes straight here.
const SCREENED_TAGS = new Map([
    [1, []],
    [30402, ['title', 'summary', 'location', 't']],
]);

export const REFUSED = 'blocked: objectionable content';

/** The texts of an event that the word filter reads, or null for a kind it doesn't screen. */
function screenedTexts(event) {
    const tags = SCREENED_TAGS.get(event.kind);
    if (!tags) return null;
    const texts = [typeof event.content === 'string' ? event.content : ''];
    if (tags.length && Array.isArray(event.tags)) {
        for (const tag of event.tags) {
            if (Array.isArray(tag) && tags.includes(tag[0]) && typeof tag[1] === 'string') texts.push(tag[1]);
        }
    }
    return texts;
}

/**
 * Whether the relay takes a client's message. A post, reply or listing
 * whose words the community rules don't allow (contentFilter.js, the
 * server's list) is refused: the answer to send back instead of forwarding
 * it, a NIP-01 ["OK", <id>, false, <reason>]. Null for anything else, which
 * goes on to the relay as before.
 *
 * @param {unknown} msg - the client's message, parsed
 * @returns {[string, string, boolean, string] | null}
 */
export function refusal(msg) {
    if (!Array.isArray(msg) || msg[0] !== 'EVENT') return null;
    const event = msg[1];
    if (!event || typeof event !== 'object') return null;
    const texts = screenedTexts(event);
    if (!texts || !texts.some((text) => findObjectionable(text))) return null;
    return ['OK', typeof event.id === 'string' ? event.id : '', false, REFUSED];
}
