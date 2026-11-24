// Shared by the request preview and the hosted-key endpoint. Only sign the two
// authentication templates we can describe accurately to the account owner.
type Template = { kind: number; created_at: number; content: string; tags: string[][]; pubkey?: string };

export function remoteLoginTarget(event: Template, owner: string, now = Math.floor(Date.now() / 1000)) {
    if (!event || (event.pubkey !== undefined && event.pubkey !== owner) ||
        !Number.isSafeInteger(event.created_at) || Math.abs(now - event.created_at) > 300 ||
        typeof event.content !== 'string' || event.content.length > 4096 || !Array.isArray(event.tags)) return null;

    if (event.kind === 27236 && JSON.stringify(event.tags) === '[["auth","satlantis"]]') {
        try {
            // Satlantis includes an optional JSON profile in its login proof.
            const profile = JSON.parse(event.content);
            if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null;
            return { destination: 'Satlantis', method: '', payload: '' };
        } catch { return null; }
    }
    if (event.kind !== 27235 || event.tags.length < 2 || event.tags.length > 3) return null;
    const tags = new Map<string,string>();
    for (const tag of event.tags) {
        if (!Array.isArray(tag) || tag.length !== 2 || !['u','method','payload'].includes(tag[0]) ||
            typeof tag[1] !== 'string' || tag[1].length > 2048 || tags.has(tag[0])) return null;
        tags.set(tag[0],tag[1]);
    }
    const method = tags.get('method');
    const destination = tags.get('u');
    if (!destination || (method !== 'GET' && method !== 'POST') ||
        (tags.has('payload') && !/^[0-9a-f]{64}$/.test(tags.get('payload')!))) return null;
    try {
        const url = new URL(destination);
        // NIP-98 can authorize any HTTP action. Only offer recognizable login endpoints.
        if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
            /[\s\\]/.test(destination) ||
            !/\/(?:auth|login|sign-?in|nostr-login|authenticate|auth\/nostr|login\/nostr)\/?$/i.test(url.pathname)) return null;
        return { destination: url.href, method, payload: tags.get('payload') || '' };
    } catch { return null; }
}
