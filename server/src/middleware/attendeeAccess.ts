// Website applicants have their own account, event attendance and wallet.
// Express may mount a route below /api, so use the original path at every guard.
export function attendeeRoute(method: string, url: string): boolean {
    const path = url.split('?')[0].replace(/^\/api\/member\//, '/api/').replace(/\/+$/, '').toLowerCase();
    if (/^\/api\/(?:auth|account|wallet|membership)(?:\/|$)/.test(path)) return true;
    if (/^\/api\/(?:blocks(?:\/[^/]+)?|reports|settings\/preferences)$/.test(path)) return true;
    if (path === '/api/profiles/me' && method === 'GET') return true;
    if (path === '/api/signer/log' && method === 'GET') return true;
    if (path === '/api/signer/sign' && method === 'POST') return true;
    if (method === 'GET') return /^\/api\/events(?:\/[^/]+(?:\/tickets\/mine)?)?$/.test(path) || path === '/api/events/tickets/mine';
    return ['POST', 'DELETE'].includes(method) && /^\/api\/events\/[^/]+\/rsvp$/.test(path);
}
