export const roomKey = (id: string) => 'room:' + id;
export const categoryKey = (id: string) => 'category:' + id;
export const alertModes = ['all', 'mentions', 'none'] as const;
export type AlertMode = typeof alertModes[number];
type AlertPreferences = Record<string, { alerts?: string; muted?: boolean }>;

export function alertLevel(room: { id: string; categoryId: string }, prefs: AlertPreferences) {
    const channel = prefs[roomKey(room.id)], category = prefs[categoryKey(room.categoryId)];
    if (channel?.muted || category?.muted) return 'none';
    return channel?.alerts || category?.alerts || prefs.default?.alerts || 'mentions';
}

// Match a whole @name or public key, including names containing spaces.
export function mentionsMember(text: string, identifiers: (string | undefined | null)[]) {
    if (!text.includes('@')) return false;
    const words = text.normalize('NFC').toLowerCase();
    const inName = /[\p{L}\p{N}_]/u;
    return identifiers.some(identifier => {
        if (!identifier?.trim()) return false;
        const token = '@' + identifier.trim().normalize('NFC').toLowerCase();
        let i = words.indexOf(token);
        while (i !== -1) {
            if (!inName.test(words[i - 1] || '') && !inName.test(words[i + token.length] || '')) return true;
            i = words.indexOf(token, i + token.length);
        }
        return false;
    });
}
