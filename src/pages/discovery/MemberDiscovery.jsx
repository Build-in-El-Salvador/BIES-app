import React, { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    ArrowRight,
    Bookmark,
    Briefcase,
    Calendar,
    CalendarPlus,
    Compass,
    HeartPulse,
    Image as ImageIcon,
    Lightbulb,
    MapPin,
    MessageCircle,
    RotateCcw,
    Search,
    ShoppingBag,
    Sliders,
    Sprout,
    Store,
    UserCheck,
    Users,
    Utensils,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { cachedList, rememberList } from '../../utils/listCache';
import { whenShort, timeOf, dayLine, dayAndTime, venueName, hostOf, EVENT_TIME_ZONE } from '../../utils/eventFormat';
import { getAssetUrl } from '../../utils/assets';
import { eventsApi } from '../../services/api';
import Avatar from '../../components/Avatar';
import { Actions, ArtCard, Btn, Empty, EventPick, FeatureCard, Field, GroupBox, PageTitle, QuickGrid, Row, SearchField, SectionHead, Seg, STROKE, Switch } from '../../design/kit';
import { BottomSheet, TopSheet } from '../../design/sheets';
import { useRegisterBack } from '../../design/chrome';
import { directoryCategories, eventItem, getSocial, loadCatalog, mark, normalize } from './memberCatalog';
import { categoryLabel } from '../../components/directory/categories';
import { focusOf, parseFrame } from '../../utils/coverFrame';
import './MemberDiscovery.css';
import '../../design/areas/directory.css';

const labels = {
    talentPool: ['Talent Pool','Banco de talentos'], market: ['Marketplace','Mercado'],
    browseBy: ['Browse by category','Explorar por categoría'], eventHighlights: ['Event highlights','Eventos destacados'],
    filterSort: ['Filter and sort','Filtrar y ordenar'], location: ['Location','Ubicación'], sort: ['Sort by','Ordenar por'],
    placeSearch: ['Search city, area or venue','Buscar ciudad, zona o lugar'], searchDirectory: ['Find a place, skill or project','Buscar un lugar, talento o proyecto'],
    searchEvents: ['Search events','Buscar eventos'], defaultSort: ['Directory order','Orden del directorio'], eventOrder: ['Event date','Fecha del evento'],
    alphabetical: ['Name (A–Z)','Nombre (A–Z)'], popular: ['Most popular','Más populares'], apply: ['Show results','Ver resultados'], reset: ['Reset','Restablecer'],
    overview: ['Overview', 'Resumen'],
    calendar: ['Calendar', 'Calendario'],
    places: ['Places', 'Lugares'],
    network: ['Network', 'Red'],
    all: ['All', 'Todos'],
    business: ['Services', 'Servicios'],
    food: ['Dining', 'Dónde comer'],
    health: ['Health', 'Salud'],
    farm: ['Farms', 'Fincas'],
    talent: ['Talents', 'Talentos'],
    opportunity: ['Opportunities', 'Oportunidades'],
    businessTag: ['Service', 'Servicio'],
    farmTag: ['Farm', 'Finca'],
    healthTag: ['Health', 'Salud'],
    talentTag: ['Talent', 'Talento'],
    opportunityTag: ['Opportunity', 'Oportunidad'],
    COWORK: ['Cowork','Cowork'],
    WORKSHOP: ['Workshops', 'Talleres'],
    MEETUP: ['Meetups', 'Encuentros'],
    FOOD_DRINK: ['Dining', 'Dónde comer'],
    EXCURSION: ['Outdoors', 'Excursiones'],
    NETWORKING: ['Networking', 'Contactos'],
    COMMUNITY: ['Community', 'Comunidad'],
    ONLINE: ['Online', 'En línea'],
    CONFERENCE: ['Conferences', 'Conferencias'],
    HACKATHON: ['Hackathons', 'Hackatones'],
    DEMO_DAY: ['Demo days', 'Demostraciones'],
    HEALTH_FITNESS: ['Health & fitness', 'Salud y ejercicio'],
    OTHER: ['Other', 'Otros'],
    upcoming: ['Upcoming', 'Próximos'],
    past: ['Past', 'Pasados'],
    personal: ['For you', 'Para ti'],
    saved: ['Saved', 'Guardados'],
    directory: ['Directory', 'Directorio'],
    events: ['Events', 'Eventos'],
    highlights: ['Directory Highlights', 'Destacados del directorio'],
    listings: ['Directory listings', 'Listados del directorio'],
    discover: ['Discover events', 'Descubre eventos'],
    yourEvents: ['Your events', 'Tus eventos'],
    featured: ['Featured events', 'Eventos destacados'],
    networkEvents: ['Network events', 'Eventos de tu red'],
    networkPicks: ['Network picks', 'Recomendaciones de tu red'],
    eventFriends: ['Events your friends follow', 'Eventos que siguen tus amigos'],
    listingFriends: ['Listings your friends follow', 'Listados que siguen tus amigos'],
    followedBy: ['Followed by', 'Seguido por'],
    recommended: ['Recommended by', 'Recomendado por'],
    going: ['going', 'asisten'], goingTab: ['Going', 'Asistiré'],
    attended: ['attended', 'asistieron'],
    attendees: ['Attendees', 'Asistentes'],
    browse: ['Browse by location', 'Explorar por ubicación'],
    everywhere: ['All locations', 'Todas las ubicaciones'],
    search: ['Search', 'Buscar'],
    filters: ['Filter', 'Filtrar'],
    empty: ['No matches', 'Sin resultados'],
    emptyNetwork: ['No activity from your network here yet.', 'Todavía no hay actividad de tu red aquí.'],
    explore: ['Explore by location', 'Explorar por ubicación'],
    across: ['Across El Salvador', 'En El Salvador'],
    noPlans: ['You have no plans here yet.', 'Todavía no tienes planes aquí.'],
    close: ['Close', 'Cerrar'],
    follow: ['Follow', 'Seguir'],
    following: ['Following', 'Siguiendo'],
    save: ['Save', 'Guardar'],
    unsave: ['Remove bookmark', 'Quitar de guardados'],
    followHint: ['Mutual friends can see what you follow.', 'Tus contactos mutuos pueden ver lo que sigues.'],
    wait: ['Loading…', 'Cargando…'],
    failed: ['Couldn’t load this view.', 'No se pudo cargar esta vista.'],
    partial: ['Some results are unavailable.', 'Algunos resultados no están disponibles.'],
    retry: ['Retry', 'Reintentar'],
    failedSave: ['Couldn’t update this item. Try again.', 'No se pudo actualizar. Inténtalo de nuevo.'],
    add: ['Add', 'Añadir'],
    event: ['Event', 'Evento'],
    propose: ['Propose a meetup', 'Proponer un encuentro'],
    interests: ['Your interests', 'Tus intereses'],
    edit: ['Edit', 'Editar'],
    interest: ['Matches your interests', 'Coincide con tus intereses'],
    local: ['In your area', 'En tu zona'],
    top: ['Featured listing', 'Listado destacado'],
    savedListings: ['Saved listings', 'Listados guardados'],
};
// Browse by category: [label, its art (luma-kit.css .lk-category-art), icon, page, switch].
// Icon tiles since 7 Dec 2026 (Mike), the same icons as the menu's.
const categoryTiles = [
    ['business','services',Store,'/trusted','services'], ['farm','farms',Sprout,'/farms','farms'],
    ['opportunity','opportunities',Lightbulb,'/opportunities','projects'], ['talentPool','talents',Briefcase,'/talents','talent'],
    ['market','marketplace',ShoppingBag,'/market','marketplace'], ['food','dining',Utensils,'/dining','dining'],
    ['health','health',HeartPulse,'/health','health'],
];
const blankState = {
    view: 'overview',
    period: 'upcoming',
    collection: 'personal',
    category: 'all',
    place: '',
    day: '',
    sheet: '',
    query: '',
    searchCategory: 'all',
    peopleKey: '',
};
const image = (item, cls = '') => (
    <span className={'md-art ' + cls}>
        <Avatar src={item.photo} fallback={<ImageIcon size={21} aria-hidden="true" />} />
    </span>
);
function Group({ items, value, select, label, text, rail }) {
    return (
        <div className={rail ? 'md-rail' : 'md-segment'} data-rail={rail} role="group" aria-label={label}>
            {items.map((k) => (
                <button type="button" key={k} aria-pressed={value === k} onClick={() => select(k)}>
                    {text(k)}
                </button>
            ))}
        </div>
    );
}
// The study's sheets hang from the top edge for filters and choosers.
const Sheet = ({ title, close, children }) => <TopSheet title={title} onClose={close}>{children}</TopSheet>;
const cleanInterest = (x) => (Array.isArray(x) ? x.filter((v) => typeof v === 'string') : []);
function readInterests(key) {
    try {
        return cleanInterest(JSON.parse(localStorage.getItem(key)));
    } catch {
        return [];
    }
}
function peopleNames(people) {
    return people
        .map((p) => p.profile?.name || p.name)
        .filter(Boolean)
        .join(', ');
}
function Faces({ people }) {
    return (
        <span className="md-faces" aria-hidden="true">
            {people.slice(0, 3).map((p) => (
                <span key={p.id}>
                    <Avatar
                        src={p.profile?.avatar || p.avatar}
                        fallback={(p.profile?.name || p.name || '•').slice(0, 1)}
                    />
                </span>
            ))}
        </span>
    );
}

/**
 * The directory's own pages, each pushed like the study's: /directory/locations
 * (and /directory/locations/<place>), /directory/network, /directory/saved and
 * /directory/interests. '' is the directory itself.
 */
export function directoryPage(pathname) {
    const [, , page, place] = String(pathname || '').split('/');
    if (page === 'locations') {
        let name = '';
        try { name = place ? decodeURIComponent(place) : ''; } catch { name = ''; }
        return name ? { page: 'local', place: name } : { page: 'locations' };
    }
    return { page: ['network', 'saved', 'interests'].includes(page) ? page : '' };
}

export default function MemberDiscovery({ events = false }) {
    const { user } = useAuth(),
        { flags } = useFeatureFlags(),
        { t, i18n } = useTranslation(),
        loc = useLocation();
    const lang = i18n.language || 'en',
        es = lang.startsWith('es');
    const dir = events ? { page: '' } : directoryPage(loc.pathname);
    const text = (k) => labels[k]?.[es ? 1 : 0] || String(k).replace(/_/g, ' ').toLowerCase();
    const entry = 'discovery-ui:' + user.id + ':' + loc.key;
    const old = cachedList(entry);
    const [ui, setUi] = useState(() => ({
        ...blankState,
        ...(!events && directoryCategories.includes(new URLSearchParams(loc.search).get('category'))
            ? { category: new URLSearchParams(loc.search).get('category') }
            : {}),
        ...(events && new URLSearchParams(loc.search).get('past') === '1' ? { period: 'past' } : {}),
        ...old?.ui,
        ...linked(loc.search),
    }));
    // A link to a part of the page (the app bar's "…" sheet): ?saved=1 for
    // saved listings, ?tab=saved|going|past for an events tab.
    function linked(search) {
        const q = new URLSearchParams(search);
        const tab = { saved: 'saved', going: 'goingTab', past: 'past', upcoming: 'upcoming' }[q.get('tab')];
        return events && tab ? { period: tab, view: 'overview', category: 'all', day: '' } : {};
    }
    useEffect(() => {
        const changes = linked(loc.search);
        if (Object.keys(changes).length) setUi((v) => ({ ...v, ...changes }));
    }, [loc.search]);
    const [filter, setFilter] = useState({ place: '', sort: '' });
    // The directory's upcoming events: its highlight, a place's events and
    // the network page's next one from the BIES calendar.
    const [upcoming, setUpcoming] = useState(null);
    useEffect(() => {
        if (events || flags.events === false) return;
        let active = true;
        eventsApi.discoveryList({past: false, active: () => active}).then(({data}) => {
            if (active) setUpcoming(data.filter((e) => Number.isFinite(Date.parse(e.startDate))));
        }).catch(() => {});
        return () => { active = false; };
    }, [events, flags.events]);
    const spotlight = upcoming && (upcoming.find(e => e.isOfficial) || [...upcoming].sort((a,b) => (b.goingCount || 0) - (a.goingCount || 0))[0]);
    const update = (changes) => setUi((v) => ({ ...v, ...changes }));
    const past = events && ui.period === 'past';
    const cacheKey = [
        'discovery-data',
        user.id,
        events ? 'events' : 'directory',
        past,
        flags.directories, flags.services, flags.dining, flags.health, flags.farms,
        flags.talent,
        flags.projects,
    ].join(':');
    const [catalog, setCatalog] = useState(() => ({ key: cacheKey, ...cachedList(cacheKey) }));
    const [revision, setRevision] = useState(0),
        [notice, setNotice] = useState(''),
        [busy, setBusy] = useState(new Set());
    const mutations = useRef(new Set()),
        area = useRef(null),
        mounted = useRef(true),
        restored = useRef(false);
    const interestKey = 'bies-discovery-interests:' + user.id;
    const [interests, setInterests] = useState(() => readInterests(interestKey));
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    useEffect(() => {
        let active = true;
        const cached = cachedList(cacheKey);
        setCatalog({ key: cacheKey, ...cached });
        (async () => {
            try {
                const block = await loadCatalog({ events, past, flags, active: () => active });
                if (!active) return;
                const interim = { ...block, social: cached?.social || {}, socialReady: false };
                setCatalog({ key: cacheKey, ...interim });
                let social = {};
                let socialError = false;
                try {
                    social = await getSocial(block.items, () => active);
                } catch {
                    socialError = true;
                }
                if (!active) return;
                const result = { ...block, social, socialReady: !socialError, socialError };
                rememberList(cacheKey, result);
                setCatalog({ key: cacheKey, ...result });
            } catch {
                if (active) setCatalog({ key: cacheKey, ...cached, error: true });
            }
        })();
        return () => {
            active = false;
        };
    }, [cacheKey, events, past, flags, revision]);
    const data = catalog.key === cacheKey ? catalog : {};
    const items = data.items,
        social = data.social || {};
    useLayoutEffect(() => {
        if (restored.current || !items) return;
        for (const rail of area.current?.querySelectorAll('[data-rail]') || [])
            rail.scrollLeft = old?.rails?.[rail.dataset.rail] || 0;
        restored.current = true;
    }, [old, items]);
    function remember() {
        const rails = {};
        for (const rail of area.current.querySelectorAll('[data-rail]'))
            rails[rail.dataset.rail] = rail.scrollLeft;
        rememberList(entry, { ui, rails });
    }
    const meta = (x) => social[x.key] || {};
    async function setMark(x, field) {
        if (mutations.current.has(x.key) || !data.socialReady) return;
        mutations.current.add(x.key);
        setBusy(new Set(mutations.current));
        setNotice('');
        const next = !meta(x)[field];
        try {
            await mark(x, field, next);
            if (mounted.current) {
                if (field === 'followed' && next) setNotice(text('followHint'));
                setCatalog((previous) => {
                    if (previous.key !== cacheKey) return previous;
                    const fresh = {
                        ...previous,
                        social: { ...previous.social, [x.key]: { ...previous.social[x.key], [field]: next } },
                    };
                    rememberList(cacheKey, fresh);
                    return fresh;
                });
            }
        } catch {
            if (mounted.current) setNotice(text('failedSave'));
        } finally {
            mutations.current.delete(x.key);
            if (mounted.current) setBusy(new Set(mutations.current));
        }
    }
    const categories = useMemo(
        () =>
            events
                ? ['all', ...new Set((items || []).flatMap((x) => x.tags))]
                : [
                      ...(flags.services !== false ? ['business'] : []),
                      ...(flags.dining !== false ? ['food'] : []),
                      ...(flags.health !== false ? ['health'] : []),
                      ...(flags.farms !== false ? ['farm'] : []),
                      ...(flags.talent !== false ? ['talent'] : []),
                      ...(flags.projects !== false ? ['opportunity'] : []),
                      'all',
                  ],
        [events, items, flags],
    );
    const all = items || [],
        savedOnly = !events && dir.page === 'saved';
    const collection = savedOnly ? all.filter((item) => meta(item).saved) : all;
    // A place's own page lists what's there; elsewhere the filter's location narrows the list.
    const placeFilter = dir.page === 'local' ? dir.place : dir.page === 'locations' ? '' : ui.place;
    const pool = collection.filter(x => (!placeFilter || normalize(x.place).includes(normalize(placeFilter))) &&
        (!ui.query || ui.sheet === 'search' || normalize([x.words, ...x.tags.map(text)].join(' ')).includes(normalize(ui.query))));
    if (ui.sort === 'alphabetical') pool.sort((a,b) => a.title.localeCompare(b.title, lang));
    if (ui.sort === 'popular') pool.sort((a,b) => (b.count || b.score || 0) - (a.count || a.score || 0));
    const shown = pool.filter((x) => ui.category === 'all' || x.tags.includes(ui.category));
    const days = [...new Set(shown.map((x) => x.day).filter(Boolean))],
        places = [...new Set(collection.map((x) => x.place).filter(Boolean))].sort();
    const selectedDay = days.includes(ui.day) ? ui.day : '';
    const searchWords = normalize(ui.query).split(/\s+/).filter(Boolean);
    const results = pool.filter(
        (x) =>
            (ui.searchCategory === 'all' || x.tags.includes(ui.searchCategory)) &&
            searchWords.every((w) =>
                normalize(
                    [x.words, ...x.tags.map(text), peopleNames(x.people || meta(x).people || [])].join(' '),
                ).includes(w),
            ),
    );
    const close = () => update({ sheet: '', peopleKey: '' });
    const changeCat = (k) =>
        update({ category: ui.category === k ? 'all' : k, day: k === ui.category || k === 'all' ? ui.day : '' });
    const views = events ? ['overview', 'calendar', 'places', 'network'] : ['overview', 'places', 'network'];
    const categoryStrip = (
        <div className="md-filters">
            <Group
                rail="categories"
                items={categories}
                value={ui.category}
                select={changeCat}
                label={text('filters')}
                text={text}
            />
        </div>
    );
    // What kind of listing an item is: "Service", "Farm", "Dining", …
    const kindOf = (x) => text(x.tags[0] === 'food' ? 'food' : x.tags[0] + 'Tag');
    // A listing's one-line summary, as the study writes it: a service's or a
    // venue's category, a farm's produce, a talent's category, an opportunity's type.
    function listingKind(x) {
        if (x.kind === 'listing') {
            if (x.type === 'FARM') return (x.products || []).slice(0, 3).join(', ') || kindOf(x);
            return x.category ? categoryLabel(t, x.category) : kindOf(x);
        }
        if (x.kind === 'talent' && x.category) return t('talent.categories.' + x.category, { defaultValue: kindOf(x) });
        if (x.kind === 'opportunity' && x.type) return t('opportunities.types.' + x.type, { defaultValue: kindOf(x) });
        return kindOf(x);
    }
    // A listing's or an event's chosen square (an event's from memberCatalog's
    // eventItem: `frame`, else its banner's middle as `position`) exactly in a
    // square box; the places grid's strip (md-art) keeps the square's middle in view.
    const art = (x, cls) => {
        const square = x.thumbFrame || x.frame;
        return <span className={'lk-art ' + cls}>
            <Avatar src={x.photo} frame={cls === 'md-art' ? '' : square} position={cls === 'md-art' && square ? focusOf(parseFrame(square)) : x.position}
                fallback={<ImageIcon size={18} strokeWidth={STROKE} aria-hidden="true" />} />
        </span>;
    };
    const people = (x) => x.people || meta(x).people || [];
    const morePeople = (x) => update({ sheet: 'people', peopleKey: x.key });
    // A listing or an event as a study row: picture, name, meta line, chevron.
    function row(x, options = {}) {
        const note = options.note || (events ? whenShort(x.date, lang) : [listingKind(x), x.place].filter(Boolean).join(' · '));
        return <Row key={x.key} to={x.path} onClick={remember} lead={art(x, 'lk-row-pic')} title={x.title} meta={note} />;
    }
    const interestMatch = (x) => x.tags.some((t) => interests.includes(t));
    const highlightPool = [...pool].sort(
        (a, b) =>
            Number(interestMatch(b)) - Number(interestMatch(a)) ||
            Number(!!b.featured) - Number(!!a.featured) ||
            people(b).length - people(a).length ||
            (b.score || 0) - (a.score || 0),
    );
    const highlight = highlightPool.find((x) => x.photo) || highlightPool[0];
    const agenda = shown.filter(x => ui.period === 'saved' ? meta(x).saved : ui.period === 'goingTab' ? x.attending : true);
    const friendItems = shown
        .filter((x) => meta(x).friends?.length)
        .sort((a, b) => meta(b).friends.length - meta(a).friends.length)
        .slice(0, 3);
    const network = shown.filter((x) => people(x).length || (events && x.count > 0));
    // The overview's network pick: a friend's, else one another member upvoted (one with a photo first).
    const networkPick = !events && (friendItems[0] || network.filter((x) => people(x).some((p) => p.id !== user.id))
        .sort((a, b) => Number(!!b.photo) - Number(!!a.photo))[0]);
    const searching = Boolean(ui.query || ui.place || ui.sort);
    const subView = events ? ui.view !== 'overview' : !!dir.page;
    // A part of the events page (places, network): the app bar's back key returns to the overview.
    useRegisterBack(() => update({ view: 'overview', sheet: '' }), events && subView);
    const chooser = (
        <div className="md-locations">
            {places.map((p) => (
                <button
                    key={p}
                    aria-pressed={ui.place === p}
                    onClick={() => update({ place: ui.place === p ? '' : p, day: '' })}
                >
                    <MapPin size={15} />
                    {p}
                    <small>{collection.filter((x) => x.place === p).length}</small>
                </button>
            ))}
        </div>
    );
    const dayLabel = (k) =>
        new Intl.DateTimeFormat(lang, {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            timeZone: EVENT_TIME_ZONE,
        }).format(new Date(k + 'T12:00:00-06:00'));
    const currentRoster = all.find((x) => x.key === ui.peopleKey);
    function editInterests(k) {
        const next = interests.includes(k) ? interests.filter((t) => t !== k) : [...interests, k];
        setInterests(next);
        try {
            localStorage.setItem(interestKey, JSON.stringify(next));
        } catch {
            /* optional device preference */
        }
    }

    // Event highlights: the official BIES event as the light card, otherwise
    // the most popular one as a community highlight (the study's eventSpotlights).
    function spotlightCard(e) {
        if (!e) return null;
        const official = !!(e.isOfficial ?? e.featured);
        const date = e.startDate || e.date;
        const going = e.goingCount ?? e.count ?? 0;
        const host = e.host || e.hostListing ? hostOf(e) : null;
        return <section className="lk-event-spotlights" aria-label={t('lk.discovery.eventHighlights')}>
            <SectionHead title={t('lk.discovery.eventHighlights')} />
            <EventPick official={official} to={'/events/' + encodeURIComponent(e.id)} onClick={remember}
                pic={(e.cardImage || e.thumbnail || e.photo) ? getAssetUrl(e.cardImage || e.thumbnail || e.photo) : ''}
                label={t(official ? 'lk.discovery.officialEvent' : 'lk.discovery.communityHighlight')}
                title={e.title}
                meta={date ? dayAndTime(date, lang) : ''}
                place={e.isOnline ? t('events.card.online') : e.venue ?? venueName(e)}
                reason={official ? t(host && !host.isOfficial ? 'lk.discovery.coHostedByBies' : 'lk.discovery.hostedByBies')
                    : going > 0 ? t('lk.discovery.going', { count: going }) : ''} />
        </section>;
    }
    const spotlightEvent = events && ui.period === 'upcoming' && !searching
        ? agenda.find((x) => x.featured) || [...agenda].sort((a, b) => (b.count || 0) - (a.count || 0)).find((x) => x.count > 0)
        : null;

    // The agenda: a day line, then each event as an art card on a dashed timeline.
    function agendaList(list) {
        let day = '';
        return list.map((x) => {
            const stamp = x.day !== day ? <div className="lk-dayline">{dayLine(x.date, lang)}</div> : null;
            day = x.day;
            const line = [timeOf(x.date, lang), x.place, x.featured && t('lk.discovery.officialEvent')].filter(Boolean).join(' · ');
            return <Fragment key={x.key}>{stamp}<div className="lk-timeline">
                <ArtCard to={x.path} onClick={remember} art={art(x, '')} title={x.title} meta={line} />
            </div></Fragment>;
        });
    }

    const title = events
        ? (subView ? (ui.view === 'places' ? text('browse') : ui.view === 'network' ? text('networkPicks') : text(ui.view)) : text('events'))
        : { locations: text('browse'), local: dir.place, network: text('networkPicks'), saved: text('savedListings'), interests: t('lkd.interests.title') }[dir.page] || text('directory');
    const addKinds = events
        ? [['event', '/events/create', CalendarPlus, 'gold', t('lk.discovery.kinds.event')], ['propose', '/events/propose', MessageCircle, 'gold', text('propose')]]
        : [
            flags.services !== false && ['service', '/trusted/new', Store, 'leaf', t('lk.discovery.kinds.service')],
            flags.farms !== false && ['farm', '/farms/new', Sprout, 'leaf', t('lk.discovery.kinds.farm')],
            flags.projects !== false && ['opportunity', '/opportunities/new', Lightbulb, 'leaf', t('lk.discovery.kinds.opportunity')],
            flags.talent !== false && ['talent', '/talents/new', Briefcase, 'leaf', t('lk.discovery.kinds.talent')],
            flags.marketplace !== false && ['market', '/market/new', ShoppingBag, 'sand', t('lk.discovery.kinds.market')],
            flags.dining !== false && ['dining', '/dining/new', Utensils, 'sand', t('lk.discovery.kinds.dining')],
            flags.health !== false && ['health', '/health/new', HeartPulse, 'rose', t('lk.discovery.kinds.health')],
        ].filter(Boolean);
    const status = <>
        {(data.error || data.partial || data.socialError) && (
            <p className="lk-status" role="status">
                {text(data.error ? 'failed' : 'partial')}{' '}
                <button type="button" onClick={() => setRevision((n) => n + 1)}>{text('retry')}</button>
            </p>
        )}
        {notice && <p className="lk-status" role="status">{notice}</p>}
        {!items && !data.error && <p className="lk-status" role="status">{text('wait')}</p>}
    </>;

    if (!events && new URLSearchParams(loc.search).get('saved') === '1') return <Navigate to="/directory/saved" replace />;
    if (!events && !dir.page && loc.pathname.replace(/\/+$/, '') !== '/directory') return <Navigate to="/directory" replace />;

    // Which keys the title row has: the overview and saved listings filter
    // and add, Browse by location filters; the other pages have a plain title.
    const filters = events ? !subView : ['', 'locations', 'saved'].includes(dir.page);
    const adds = events ? !subView : ['', 'saved'].includes(dir.page);
    const lede = { network: t('lkd.network.lede'), interests: t('lkd.interests.lede') }[dir.page];
    const summary = (x) => [listingKind(x), x.place].filter(Boolean).join(' · ');
    const placeEvents = dir.page === 'local' && upcoming
        ? upcoming.map(eventItem).filter((e) => normalize([e.place, e.words].join(' ')).includes(normalize(dir.place))) : [];
    const nextEvent = dir.page === 'network' && upcoming
        ? [...upcoming].sort((a, b) => Date.parse(a.startDate) - Date.parse(b.startDate)).find((e) => e.isOfficial) || upcoming[0] : null;
    // Network picks: each recommender's listings under their name, as in the study.
    const recommenders = [];
    for (const x of network) {
        const by = people(x).find((p) => p.id !== user.id);
        if (!by) continue;
        let group = recommenders.find((g) => g.person.id === by.id);
        if (!group) recommenders.push(group = { person: by, items: [] });
        group.items.push(x);
    }
    const firstName = (p) => String(p.profile?.name || p.name || '').trim().split(/\s+/)[0] || text('network');
    const cities = dir.page === 'locations'
        ? places.filter((p) => !ui.place || normalize(p).includes(normalize(ui.place)))
            .map((p) => ({ name: p, items: collection.filter((x) => x.place === p) }))
            .sort((a, b) => ui.sort === 'popular' ? b.items.length - a.items.length || a.name.localeCompare(b.name, lang) : a.name.localeCompare(b.name, lang))
        : [];
    const coverOf = (list) => list.find((x) => x.photo)?.photo;

    return (
        <div ref={area} className={'md-view container lk-page lk-discovery' + (dir.page ? ' lkd-page lkd-' + dir.page : '')}>
            {dir.page === 'local' && <div className="lkd-cover">
                {coverOf(shown) ? <img src={getAssetUrl(coverOf(shown))} alt="" /> : <span className="lkd-cover-blank"><MapPin strokeWidth={STROKE} aria-hidden="true" /></span>}
            </div>}
            <PageTitle
                title={title}
                lede={lede}
                filter={filters ? {
                    label: text('filterSort'), active: !!(ui.place || ui.sort), expanded: ui.sheet === 'place',
                    onClick: () => { setFilter({ place: ui.place || '', sort: ui.sort || '' }); update({ sheet: 'place' }); },
                } : undefined}
                add={adds && addKinds.length ? (events
                    ? { label: t('lk.discovery.createEvent'), to: '/events/new', onClick: remember }
                    : { label: t('lk.discovery.addListingLabel'), onClick: () => update({ sheet: 'add' }) }) : undefined}
                browse={filters || adds}
            />
            {(events || !dir.page) && <SearchField value={ui.query} onChange={(query) => update({ query })} label={text('search')}
                placeholder={events ? t('lk.discovery.searchEvents') : text('searchDirectory')} />}
            {events && !subView && <Seg items={['upcoming', 'goingTab', 'saved', 'past'].map((k) => [k, text(k)])} value={ui.period}
                label={text('events')} onChange={(period) => update({ period, category: 'all', day: '' })} />}
            {status}

            {/* Directory: the overview, or results while searching or filtering. */}
            {!events && !subView && (searching
                ? (items && (shown.length ? <div className="lk-list">{shown.map((x) => row(x))}</div>
                    : <Empty icon={Search} title={ui.place ? t('lk.discovery.noListingsPlace', { place: ui.place }) : t('lk.discovery.noMatches')}>
                        {t('lk.discovery.tryNameOrLocation')}</Empty>))
                : <>
                    <SectionHead title={text('browseBy')} />
                    <div className="lk-directory-categories">{categoryTiles.filter(([, , , , flag]) => flags[flag] !== false).map(([label, art, Icon, to]) =>
                        <Link key={to} className="lk-directory-category" to={to} state={{ fromPage: '/directory' }} onClick={remember}>
                            <span className={'lk-category-art lk-art-' + art} aria-hidden="true"><Icon strokeWidth={1.5} /></span>
                            <span className="lk-launch-label">{text(label)}</span>
                        </Link>)}</div>
                    {flags.events !== false && spotlightCard(spotlight)}
                    {highlight && <>
                        <SectionHead title={t('lk.discovery.directoryHighlight')} />
                        <FeatureCard to={highlight.path} onClick={remember} pic={highlight.photo ? getAssetUrl(highlight.photo) : ''}
                            over={[listingKind(highlight), highlight.place].filter(Boolean).join('  ·  ')} title={highlight.title} />
                    </>}
                    {networkPick && <>
                        <SectionHead title={text('networkPicks')} action={{ label: t('lk.discovery.seeAll'), to: '/directory/network', onClick: remember }} />
                        <ArtCard to={networkPick.path} onClick={remember} art={art(networkPick, '')} title={networkPick.title}
                            meta={summary(networkPick)} />
                    </>}
                    <SectionHead title={t('lk.discovery.explore')} />
                    <QuickGrid items={[
                        { key: 'places', label: text('browse'), icon: MapPin, tone: 'leaf', to: '/directory/locations', onClick: remember },
                        { key: 'saved', label: text('savedListings'), icon: Bookmark, tone: 'leaf', to: '/directory/saved', onClick: remember },
                        { key: 'interests', label: t('lk.discovery.interests'), icon: Sliders, tone: 'leaf', to: '/directory/interests', onClick: remember },
                        flags.members !== false && { key: 'members', label: t('mobileNav.members'), icon: Users, tone: 'fig', to: '/members' },
                    ].filter(Boolean)} />
                </>)}

            {/* Events: highlights, then the agenda by day. */}
            {events && !subView && items && <>
                {spotlightCard(spotlightEvent)}
                {agenda.length ? agendaList(agenda)
                    : <Empty icon={Calendar} title={ui.place ? t('lk.discovery.noEventsPlace', { place: ui.place }) : t('lk.discovery.noEvents')}>
                        {t(ui.place ? 'lk.discovery.tryAnotherPlace' : 'lk.discovery.tryAnotherSearch')}</Empty>}
                <div className="lk-calendar-source">
                    <span><Calendar strokeWidth={STROKE} aria-hidden="true" />{t(data.partial ? 'lk.discovery.calendarPartial' : 'lk.discovery.calendarLive')}</span>
                    <button type="button" className="lk-textlink" onClick={() => setRevision((n) => n + 1)}>
                        <RotateCcw strokeWidth={STROKE} aria-hidden="true" />{t('lk.discovery.refresh')}</button>
                </div>
                <Actions><Btn variant="secondary" icon={Calendar} to="/events/my" onClick={remember}>{text('yourEvents')}</Btn></Actions>
                <SectionHead title={t('lk.discovery.explore')} />
                <QuickGrid items={[
                    { key: 'places', label: text('browse'), icon: MapPin, tone: 'leaf', onClick: () => update({ view: 'places' }) },
                    { key: 'network', label: text('networkPicks'), icon: UserCheck, tone: 'leaf', onClick: () => update({ view: 'network' }) },
                ]} />
            </>}

            {/* The directory's own pages. */}
            {dir.page === 'locations' && items && (cities.length
                ? cities.map((c) => <FeatureCard key={c.name} to={'/directory/locations/' + encodeURIComponent(c.name)} onClick={remember}
                    pic={coverOf(c.items) ? getAssetUrl(coverOf(c.items)) : ''} over={t('lkd.locations.country')} title={c.name} />)
                : <Empty icon={Search} title={t('lkd.locations.none')}>{t('lkd.locations.tryAnother')}</Empty>)}

            {dir.page === 'local' && items && <>
                {flags.events !== false && <>
                    <SectionHead title={t('lkd.local.upcoming')} />
                    {placeEvents.length ? agendaList(placeEvents) : upcoming && <p className="lkd-quiet">{t('lkd.local.noEvents')}</p>}
                </>}
                {shown.length > 0 && <SectionHead title={t('lkd.local.fromDirectory')} />}
                <div className="lk-stack">{shown.map((x) => <ArtCard key={x.key} to={x.path} onClick={remember} art={art(x, '')} title={x.title} meta={listingKind(x)} />)}</div>
                {!shown.length && <Empty icon={MapPin} title={t('lkd.local.none', { place: dir.place })}>{t('lkd.local.noneHint')}</Empty>}
            </>}

            {dir.page === 'network' && items && <>
                {recommenders.map((g) => <Fragment key={g.person.id}>
                    <SectionHead title={t('lkd.network.recommendedBy', { name: firstName(g.person) })} />
                    <div className="lk-stack">{g.items.map((x) => <ArtCard key={x.key} to={x.path} onClick={remember} art={art(x, '')} title={x.title} meta={summary(x)} />)}</div>
                </Fragment>)}
                {friendItems.length > 0 && <>
                    <SectionHead title={text('listingFriends')} />
                    <div className="lk-stack">{friendItems.map((x) => <ArtCard key={x.key} to={x.path} onClick={remember} art={art(x, '')} title={x.title}
                        meta={text('followedBy') + ' ' + peopleNames(meta(x).friends)} />)}</div>
                </>}
                {!recommenders.length && !friendItems.length && data.socialReady && <Empty icon={UserCheck} title={t('lkd.network.none')}>{t('lkd.network.noneHint')}</Empty>}
                {nextEvent && <>
                    <SectionHead title={t('lkd.network.calendar')} />
                    {agendaList([eventItem(nextEvent)])}
                </>}
                <Btn variant="secondary" block icon={Sliders} to="/directory/interests">{t('lk.discovery.interests')}</Btn>
            </>}

            {dir.page === 'saved' && items && <>
                {shown.length
                    ? <div className="lk-stack">{shown.map((x) => <ArtCard key={x.key} to={x.path} onClick={remember} art={art(x, '')} title={x.title} meta={summary(x)} />)}</div>
                    : collection.length
                        ? <Empty icon={Search} title={t('lkd.saved.noMatches')}>{t('lkd.saved.noMatchesHint')}</Empty>
                        : <Empty icon={Bookmark} title={t('lkd.saved.none')}>{t('lkd.saved.noneHint')}</Empty>}
                <Btn variant="secondary" block icon={Compass} to="/directory">{t('lkd.saved.explore')}</Btn>
            </>}

            {dir.page === 'interests' && <>
                <GroupBox>{categories.filter((k) => k !== 'all').map((k) =>
                    <label key={k} className="lk-setting"><span>{text(k)}</span>
                        <Switch checked={interests.includes(k)} label={text(k)} onChange={() => editInterests(k)} /></label>)}</GroupBox>
                <Btn variant="secondary" block icon={ArrowRight} to="/directory/network">{t('lkd.interests.explore')}</Btn>
            </>}

            {items && ui.view === 'calendar' && (
                <>
                    {categoryStrip}
                    <Group
                        rail="dates"
                        items={['', ...days]}
                        value={selectedDay}
                        select={(k) => update({ day: selectedDay === k ? '' : k })}
                        label={text('calendar')}
                        text={(k) => (k ? dayLabel(k) : text('all'))}
                    />
                    {agendaList(shown.filter((x) => !selectedDay || x.day === selectedDay))}
                    {!days.length && <Empty icon={Calendar} title={t('lk.discovery.noEvents')}>{t('lk.discovery.tryAnotherSearch')}</Empty>}
                </>
            )}
            {events && items && ui.view === 'places' && (
                <>
                    <div className="md-places-grid">
                        {places.map((p) => {
                            const group = collection.filter(
                                (x) =>
                                    x.place === p &&
                                    (ui.category === 'all' || x.tags.includes(ui.category)),
                            );
                            if (!group.length) return null;
                            return (
                                <button
                                    key={p}
                                    aria-pressed={p === ui.place}
                                    onClick={() => update({ place: p === ui.place ? '' : p })}
                                >
                                    {art(group.find((x) => x.photo) || group[0], 'md-art')}
                                    <b>{p}</b>
                                    <small>{group.length}</small>
                                </button>
                            );
                        })}
                    </div>
                    <SectionHead title={ui.place || text('across')} />
                    {categoryStrip}
                    <div className="lk-list">{shown.map((x) => row(x))}</div>
                    {!shown.length && <Empty icon={MapPin} title={t('lk.discovery.noMatches')}>{t('lk.discovery.tryNameOrLocation')}</Empty>}
                </>
            )}
            {events && items && ui.view === 'network' && (
                <>
                    {categoryStrip}
                    {network.length > 0 && <div className="lk-stack">{network.map((x) => (
                        <ArtCard key={x.key} to={x.path} onClick={remember} art={art(x, '')} title={x.title}
                            meta={people(x).length ? text('recommended') + ' ' + peopleNames(people(x).slice(0, 2))
                                : events ? x.count + ' ' + text(past ? 'attended' : 'going') : x.place} />
                    ))}</div>}
                    {friendItems.length > 0 && (!events || !past) && <>
                        <SectionHead title={text(events ? 'eventFriends' : 'listingFriends')} />
                        <div className="lk-list">{friendItems.map((x) => row(x, { note: text('followedBy') + ' ' + peopleNames(meta(x).friends) }))}</div>
                    </>}
                    {!network.length && <Empty icon={UserCheck} title={text('emptyNetwork')} />}
                </>
            )}
            {events && items && ui.view === 'places' && places.length > 0 && <>
                <SectionHead title={text('browse')} />
                {chooser}
            </>}

            {ui.sheet === 'place' && (
                <Sheet title={text('filterSort')} close={close}>
                    <form className="lk-browse-filters" onSubmit={e => { e.preventDefault(); update({...filter, day:'', sheet:''}); }}>
                        <label className="lk-filter-label">{text('location')}
                            <span className="lk-searchbox"><Search strokeWidth={STROKE} aria-hidden="true" />
                                <input type="search" value={filter.place} placeholder={text('placeSearch')} onChange={e => setFilter({...filter,place:e.target.value})}/></span>
                        </label>
                        <div className="lk-place-suggestions">{places.filter(p => normalize(p).includes(normalize(filter.place))).slice(0,6).map(p =>
                            <button type="button" key={p} aria-pressed={filter.place === p} onClick={() => setFilter({...filter,place:p})}>
                                <MapPin strokeWidth={STROKE} aria-hidden="true" /><span>{p}</span></button>)}</div>
                        <Field label={text('sort')}>
                            <select value={filter.sort} onChange={e => setFilter({...filter,sort:e.target.value})}>
                                <option value="">{text(events ? 'eventOrder' : 'defaultSort')}</option><option value="alphabetical">{text('alphabetical')}</option><option value="popular">{text('popular')}</option>
                            </select>
                        </Field>
                        <div className="lk-filter-actions">
                            <Btn variant="secondary" onClick={() => setFilter({place:'',sort:''})}>{text('reset')}</Btn>
                            <Btn type="submit">{text('apply')}</Btn>
                        </div>
                    </form>
                </Sheet>
            )}
            {ui.sheet === 'people' && currentRoster && (
                <BottomSheet title={text(events ? 'attendees' : 'recommended')} onClose={close}>
                    <p className="lk-lede">{currentRoster.title}</p>
                    <div className="lk-list">{people(currentRoster).map((p) => (
                        <Row key={p.id} title={p.profile?.name || p.name || text('network')}
                            lead={<span className="lk-avatar"><Avatar src={p.profile?.avatar || p.avatar}
                                fallback={(p.profile?.name || p.name || '•').slice(0, 1)} /></span>} />
                    ))}</div>
                </BottomSheet>
            )}
            {ui.sheet === 'add' && (
                <Sheet title={t(events ? 'lk.discovery.createEvent' : 'lk.discovery.addListing')} close={close}>
                    <GroupBox>{addKinds.map(([key, path, icon, tone, label]) =>
                        <Row key={key} to={path} onClick={remember} icon={icon} tone={tone} title={label} />)}</GroupBox>
                </Sheet>
            )}
        </div>
    );
}
