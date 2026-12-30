import { directoryApi, eventsApi, projectsApi, talentApi, watchlistApi, discoveryApi } from '../../services/api';
import { coverOf } from '../../components/talent/talentOptions';
import { typesShown } from '../../components/opportunities/opportunityOptions';
import { isNativePlatform } from '../../utils/platform';
import { dayKey, venueName } from '../../utils/eventFormat';
import { eventSquare, squareOf } from '../../utils/coverFrame';
import { categorySection } from '../../components/directory/categories';

export const directoryCategories = ['business', 'food', 'health', 'farm', 'talent', 'opportunity'];
const directoryPaths = { business: 'trusted', farm: 'farms', talent: 'talents', opportunity: 'opportunities' };
export { dayKey };
export const normalize = (text) =>
    String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

async function pages(read, params, active) {
    const items = [];
    for (let page = 1; active(); page++) {
        const result = await read({ ...params, page, limit: 50 });
        items.push(...result.data);
        if (page >= (result.pagination?.totalPages || 1)) break;
    }
    return items;
}
function listing(row, kind) {
    const category = kind === 'listing' ? (row.type === 'FARM' ? 'farm' : 'business') : kind;
    // A business's tag is its section's: Dining ("food"), Health, else Services.
    const section = category === 'business' ? categorySection(row.category) : '';
    const tags = section === 'dining' ? ['food'] : section === 'health' ? ['health'] : [category];
    const photo =
        kind === 'listing' ? row.photo : kind === 'talent' ? coverOf(row) : row.thumbnail || row.photos?.[0];
    const title = row.name || row.title;
    const detail =
        kind === 'talent'
            ? row.user?.profile?.name
            : kind === 'opportunity'
              ? row.owner?.profile?.name
              : (row.skills || []).join(' · ');
    return {
        key: kind + ':' + row.id,
        id: row.id,
        kind,
        title,
        photo,
        // A listing's cover as its square in lists (src/components/PhotoCrops.jsx);
        // a talent's or an opportunity's as `frame`, else its banner's middle as `position`.
        thumbFrame: kind === 'listing' && row.photo ? row.thumbFrame || '' : '',
        ...(kind === 'listing' ? {} : squareOf(row, photo, kind === 'talent' ? row.photo : row.thumbnail)),
        detail,
        place: row.location || '',
        tags,
        words: normalize(
            [
                title,
                detail,
                row.about,
                row.description,
                row.location,
                row.category,
                row.kind,
                ...(row.skills || []),
                ...(row.products || []).map((p) => p.label || p),
            ].join(' '),
        ),
        featured: row.isFeatured || row.isCertified,
        score: row.vouchCount || 0,
        // What the study's one-line summaries name: a listing's category or
        // produce, a talent's category, an opportunity's type.
        category: row.category || '',
        type: kind === 'opportunity' ? row.type || '' : row.type === 'FARM' ? 'FARM' : '',
        products: (row.products || []).map((p) => p.label || p).filter((p) => typeof p === 'string'),
        path: '/' + directoryPaths[category] + '/' + encodeURIComponent(row.id),
    };
}
/** An event as the agenda shows it. */
export function eventItem(row) {
    const title = row.title,
        place = row.venueListing?.location || row.locationName || row.location || '';
    return {
        key: 'event:' + row.id,
        id: row.id,
        kind: 'event',
        title,
        place,
        venue: venueName(row),
        isOnline: !!row.isOnline,
        photo: row.cardImage || row.thumbnail,
        ...eventSquare(row),
        detail: row.hostListing?.name || row.host?.profile?.name,
        tags: [row.category || (row.isOnline ? 'ONLINE' : 'COMMUNITY')],
        words: normalize([title, place, row.location, row.host?.profile?.name, row.category].join(' ')),
        people: row.going || [],
        date: row.startDate,
        day: dayKey(row.startDate),
        attending: row.rsvpStatus === 'GOING',
        count: row.goingCount || 0,
        featured: row.isOfficial,
        path: '/events/' + encodeURIComponent(row.id),
    };
}

export async function loadCatalog({ events, past, flags, active }) {
    if (events) {
        const result = await eventsApi.discoveryList({ past, active });
        return {
            items: result.data.filter((e) => Number.isFinite(Date.parse(e.startDate))).map(eventItem),
            partial: result.stale,
        };
    }
    const sources = [];
    if (flags.directories !== false)
        sources.push(pages(directoryApi.list, {}, active).then((rows) => rows.map((r) => listing(r, 'listing')).filter(item => {
            const [category] = item.tags;
            return flags[{ farm: 'farms', food: 'dining', health: 'health' }[category] || 'services'] !== false;
        })));
    if (flags.talent !== false)
        sources.push(pages(talentApi.list, {}, active).then((rows) => rows.map((r) => listing(r, 'talent'))));
    if (flags.projects !== false)
        sources.push(
            pages(projectsApi.list, { types: typesShown(isNativePlatform()).join(',') }, active).then((rows) =>
                rows.map((r) => listing(r, 'opportunity')),
            ),
        );
    const settled = await Promise.allSettled(sources);
    const ok = settled.filter((s) => s.status === 'fulfilled');
    if (sources.length && !ok.length) throw settled[0].reason;
    return { items: ok.flatMap((s) => s.value), partial: ok.length !== sources.length };
}
export async function getSocial(items, active) {
    const state = {};
    for (let i = 0; i < items.length && active(); i += 80) {
        const result = await discoveryApi.state(items.slice(i, i + 80).map((x) => ({ kind: x.kind, id: x.id })));
        Object.assign(state, result.items);
    }
    return state;
}
export function mark(item, field, on) {
    if (field === 'saved' && item.kind === 'listing')
        return (on ? directoryApi.save : directoryApi.unsave)(item.id);
    if (field === 'saved' && item.kind === 'opportunity')
        return (on ? watchlistApi.add : watchlistApi.remove)(item.id);
    return discoveryApi.mark(item.kind, item.id, field, on);
}
