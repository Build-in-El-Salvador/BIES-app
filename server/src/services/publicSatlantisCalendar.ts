import type { Request, Response } from 'express';

const feed = 'https://buildinelsalvador.com/api/events';

type Row = Record<string, unknown>;
function publicListings(rows: Row[]) {
    return rows.filter(row => row?.provider === 'satlantis').map(row => ({
        provider: row.provider, provider_id: row.provider_id, tickets_url: row.tickets_url,
        title: row.title, start: row.start, timezone: row.timezone, location: row.location,
        cover: row.cover, slug: row.slug, end: row.end, host: row.host, is_online: row.is_online,
        description_html: row.description_html, attendee_count: row.attendee_count,
    }));
}

export async function publicSatlantisCalendar(_req: Request, res: Response) {
    try {
        const response = await fetch(feed, { signal: AbortSignal.timeout(8000), redirect: 'error' });
        if (!response.ok) throw Error('Calendar unavailable');
        const data = await response.json() as { satlantis_synced?: boolean; upcoming?: Row[]; past?: Row[]; upcoming_stale?: boolean };
        if (!data.satlantis_synced || !Array.isArray(data.upcoming) || !Array.isArray(data.past)) throw Error('Invalid calendar');
        res.set('Cache-Control', 'public, max-age=60').json({ satlantis_synced: true,
            upcoming: publicListings(data.upcoming), past: publicListings(data.past), upcoming_stale: !!data.upcoming_stale });
    } catch {
        res.status(503).json({ error: 'The public calendar is temporarily unavailable' });
    }
}
