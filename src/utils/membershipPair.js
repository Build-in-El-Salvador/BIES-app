// Only the dedicated web sign-in document can finish a website pairing.
const sites = new Set(['https://buildinelsalvador.com', 'https://www.buildinelsalvador.com']);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export function membershipPairRequest(location = globalThis.location) {
    if (location?.pathname !== '/membership-pair.html') return null;
    const query = new URLSearchParams(location.search);
    const site = query.get('site'), id = query.get('id');
    const local = import.meta.env?.DEV && site === 'http://localhost:8788';
    return (sites.has(site) || local) && uuid.test(id || '') ? { site, id } : null;
}
