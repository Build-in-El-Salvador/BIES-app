import { isPlaceholderName } from './profileComplete.js';

/**
 * The letter shown for a member without a photo (components/InitialAvatar.jsx):
 * the first letter or digit of their name, upper-cased. '' (so a person figure
 * is shown instead) when there's no name, it isn't text, it's the
 * "nostr:1a2b3c4d" a Nostr sign-in gets until they choose one, it's a key
 * (npub1…, hex), or it starts with a symbol or emoji.
 */
export function initialOf(name) {
    // Nostr profiles can hold anything: only text is a name.
    if (typeof name !== 'string' || isPlaceholderName(name)) return '';
    // A key shown in place of a name (npub1…, hex) isn't one either.
    if (/^(npub1|nprofile1)/i.test(name.trim()) || /^[0-9a-f]{16,}/i.test(name.trim())) return '';
    const first = Array.from(name.trim())[0] || '';
    return /^[\p{L}\p{N}]$/u.test(first) ? first.toLocaleUpperCase() : '';
}

/**
 * The member app's no-photo initials (the design study's avatar, Mike
 * 2026-12-01): the first letters of the first and last words of the name,
 * "Mara León" → "ML", one letter for one word. '' where initialOf gives ''.
 */
export function initialsOf(name) {
    if (!initialOf(name)) return '';
    const words = name.trim().split(/\s+/).map((w) => Array.from(w)[0] || '').filter((c) => /^[\p{L}\p{N}]$/u.test(c));
    const picked = words.length > 1 ? [words[0], words[words.length - 1]] : words.slice(0, 1);
    return picked.join('').toLocaleUpperCase();
}

const AVATAR_TONES = ['fig', 'leaf', 'sky', 'rose', 'gold', 'sand'];

/** One of the study's six tile tones for a member, the same one every time. */
export function avatarTone(name) {
    const text = typeof name === 'string' ? name.trim().toLocaleLowerCase() : '';
    let hash = 0;
    for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    return AVATAR_TONES[hash % AVATAR_TONES.length];
}
