import { verifyEvent, type Event } from 'nostr-tools/pure';

/** The unsigned message inside a gift wrap (NIP-59). */
export type Rumor = { id: string; kind: number; pubkey: string; tags: string[][]; created_at: number; content: string };

/** A signed gift wrap for this recipient and nobody else, of a size we store. */
export function validWrap(wrap: Event, recipient: string): boolean {
    try {
        return wrap.kind === 1059 && wrap.content.length < 42000 && wrap.tags.length === 1 &&
            wrap.tags[0][0] === 'p' && wrap.tags[0][1] === recipient && verifyEvent(wrap);
    } catch { return false; }
}

/** A stored envelope, or undefined if it isn't JSON. */
export function parseEnvelope(stored: string): Event | undefined {
    try { return JSON.parse(stored); } catch { return undefined; }
}
