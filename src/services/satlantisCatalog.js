export const CALENDAR_URL = 'https://www.satlantis.io/embed/c/1000236';
export const WEBSITE_FEED = 'https://buildinelsalvador.com/api/events';

export function readCatalog(body) {
    if (!body?.satlantis_synced || !Array.isArray(body.upcoming) || !Array.isArray(body.past)) {
        throw new Error('Calendar unavailable');
    }
    const seen = new Set();
    function entries(rows) {
        return rows.flatMap((row) => {
            if (row?.provider !== 'satlantis') return [];
            const id = String(row.provider_id || '');
            if (!/^[1-9]\d*$/.test(id) || seen.has(id)) return [];
            let url;
            try { url = new URL(row.tickets_url); } catch { return []; }
            if (url.origin !== 'https://www.satlantis.io' || url.username || url.password ||
                url.pathname.split('/')[1] !== 'events' || url.pathname.split('/')[2] !== id) return [];
            seen.add(id);
            return [{ id, title: row.title, start: row.start, zone: row.timezone,
                location: row.location, cover: /^https:\/\//i.test(row.cover || '') ? row.cover : null,
                url: url.origin + url.pathname, slug: row.slug, end: row.end,
                host: row.host, online: row.is_online === true, description: row.description_html,
                attendance: Number.isSafeInteger(row.attendee_count) ? row.attendee_count : null }];
        });
    }
    return { upcoming: entries(body.upcoming), past: entries(body.past), stale: Boolean(body.upcoming_stale) };
}

export async function loadCatalog() {
    // A native public read has no BIES Authorization header or session cookie.
    const { isNativePlatform } = await import('../utils/platform.js');
    const response = isNativePlatform()
        ? await (await import('./nativeHttp.js')).nativeFetch(WEBSITE_FEED, { timeoutMs: 10000 })
        : await fetch(import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL.replace(/\/$/, '')}/satlantis-calendar` : '/bies-public-calendar', { credentials: 'omit', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Calendar unavailable');
    return readCatalog(await response.json());
}

// Both the original event cards and detail screen consume this BIES event shape.
export function calendarEvent(row) {
    if (!row.title || !Number.isFinite(Date.parse(row.start))) return null;
    const host = row.host || 'Build in El Salvador';
    const isOfficial = /^(build in el salvador|bies)$/i.test((row.host || '').trim());
    return {
        id: 'satlantis-' + row.id, source: 'satlantis', slug: row.slug,
        title: row.title, startDate: row.start, endDate: Number.isFinite(Date.parse(row.end)) ? row.end : null,
        thumbnail: row.cover, locationName: row.location, isOnline: row.online,
        description: row.description, ticketUrl: row.url, goingCount: row.attendance,
        isOfficial, host: { profile: { name: host } },
    };
}

export async function listCalendarEvents({ past, search = '', limit = 50, hostId, atListingId }) {
    // The public calendar does not associate a Satlantis host with a BIES member or directory listing.
    if (hostId || atListingId) return { data: [], total: 0 };
    const catalog = await loadCatalog();
    const query = search.trim().toLocaleLowerCase();
    const data = catalog[past ? 'past' : 'upcoming'].map(calendarEvent).filter(Boolean)
        .filter(e => [e.title, e.locationName, e.host.profile.name].some(value => value?.toLocaleLowerCase().includes(query)));
    return { data: data.slice(0, limit), total: data.length, stale: catalog.stale };
}

export async function getCalendarEvent(id) {
    const { upcoming, past } = await loadCatalog();
    const row = [...upcoming, ...past].find(e => [e.id, 'satlantis-' + e.id, e.slug].includes(id));
    const event = row && calendarEvent(row);
    if (!event) throw Object.assign(new Error('Event not found'), { status: 404 });
    return event;
}
