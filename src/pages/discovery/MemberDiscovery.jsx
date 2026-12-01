import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    Bookmark,
    CalendarDays,
    Check,
    ChevronDown,
    Image as ImageIcon,
    MapPin,
    Plus,
    Search,
    SlidersHorizontal,
    UserPlus,
    X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { addBackHandler } from '../../utils/backHandlers';
import { cachedList, rememberList } from '../../utils/listCache';
import { whenShort, EVENT_TIME_ZONE } from '../../utils/eventFormat';
import { eventsApi } from '../../services/api';
import Avatar from '../../components/Avatar';
import { dayKey, directoryCategories, getSocial, loadCatalog, mark, normalize } from './memberCatalog';
import './MemberDiscovery.css';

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
    farm: ['Farms', 'Fincas'],
    talent: ['Talents', 'Talentos'],
    opportunity: ['Opportunities', 'Oportunidades'],
    businessTag: ['Service', 'Servicio'],
    farmTag: ['Farm', 'Finca'],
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
const categoryTiles = [
    ['business','services','/trusted','services'], ['farm','farms','/farms','farms'],
    ['opportunity','opportunities','/opportunities','projects'], ['talentPool','talents','/talents','talent'],
    ['market','marketplace','/market','marketplace'], ['food','dining','/dining','dining'],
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
function Sheet({ title, close, children }) {
    const ref = useRef(null),
        closeRef = useRef(close);
    closeRef.current = close;
    useEffect(() => {
        const dialog = ref.current;
        // showModal arrived in Safari 15.4; the app supports iOS 15.0.
        if (!dialog.open) { if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', ''); }
        return addBackHandler(() => closeRef.current());
    }, []);
    return (
        <dialog
            className="md-sheet"
            ref={ref}
            aria-labelledby="md-sheet-title"
            onCancel={(e) => {
                e.preventDefault();
                close();
            }}
            onClick={(e) => {
                if (e.target === ref.current) close();
            }}
        >
            <section>
                <header>
                    <h2 id="md-sheet-title">{title}</h2>
                    <button type="button" onClick={close} aria-label={title + ' ×'}>
                        <X size={20} />
                    </button>
                </header>
                {children}
            </section>
        </dialog>
    );
}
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

export default function MemberDiscovery({ events = false }) {
    const { user } = useAuth(),
        { flags } = useFeatureFlags(),
        { i18n } = useTranslation(),
        loc = useLocation();
    const lang = i18n.language || 'en',
        es = lang.startsWith('es');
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
    }));
    const [filter, setFilter] = useState({ place: '', sort: '' });
    const [spotlight, setSpotlight] = useState(null);
    useEffect(() => {
        if (events || flags.events === false) return;
        let active = true;
        eventsApi.discoveryList({past: false, active: () => active}).then(({data}) => {
            if (active) setSpotlight(data.find(e => e.isOfficial) || [...data].sort((a,b) => (b.goingCount || 0) - (a.goingCount || 0))[0]);
        }).catch(() => {});
        return () => { active = false; };
    }, [events, flags.events]);
    const update = (changes) => setUi((v) => ({ ...v, ...changes }));
    const past = events && ui.period === 'past';
    const cacheKey = [
        'discovery-data',
        user.id,
        events ? 'events' : 'directory',
        past,
        flags.directories, flags.services, flags.dining, flags.farms,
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
                      ...(flags.farms !== false ? ['farm'] : []),
                      ...(flags.talent !== false ? ['talent'] : []),
                      ...(flags.projects !== false ? ['opportunity'] : []),
                      'all',
                  ],
        [events, items, flags],
    );
    const all = items || [],
        savedOnly = !events && ui.collection === 'saved';
    const collection = savedOnly ? all.filter((item) => meta(item).saved) : all;
    const pool = collection.filter(x => (!ui.place || normalize(x.place).includes(normalize(ui.place))) &&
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
            {!events && (
                <span>
                    <SlidersHorizontal size={14} />
                    {text('filters')}
                </span>
            )}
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
    const controls = (
        <div className="md-actions">
            <Group
                items={events ? ['upcoming', 'past'] : ['personal', 'saved']}
                value={events ? ui.period : ui.collection}
                select={(k) => update(events ? { period: k, day: '', category: 'all' } : { collection: k })}
                label={text(events ? 'events' : 'directory')}
                text={text}
            />
            <button
                className="md-round"
                aria-label={text('search')}
                onClick={() => update({ sheet: 'search', query: '', searchCategory: 'all' })}
            >
                <Search size={18} />
            </button>
        </div>
    );
    function tags(x) {
        return (
            !events && (
                <span className="md-tags">
                    {x.tags.map((k) => (
                        <small key={k}>{text(k === 'food' ? k : k + 'Tag')}</small>
                    ))}
                </span>
            )
        );
    }
    function button(x, field, compact = false) {
        const isSave = field === 'saved',
            on = !!meta(x)[field],
            label = text(isSave ? (on ? 'unsave' : 'save') : on ? 'following' : 'follow');
        return (
            <button
                className={isSave || compact ? 'md-icon' : 'md-follow'}
                title={isSave ? label : text('followHint')}
                aria-label={label + ' · ' + x.title}
                aria-pressed={on}
                disabled={!data.socialReady || busy.has(x.key)}
                onClick={() => setMark(x, field)}
            >
                {isSave ? (
                    <Bookmark size={15} fill={on ? 'currentColor' : 'none'} />
                ) : on ? (
                    <Check size={15} />
                ) : (
                    <UserPlus size={15} />
                )}
                {!compact && !isSave && label}
            </button>
        );
    }
    function row(x, options = {}) {
        return (
            <article className="md-row" key={x.key}>
                <Link to={x.path} onClick={remember}>
                    {image(x)}
                    <span>
                        <b>{x.title}</b>
                        {tags(x)}
                        <small>
                            {options.note || (events ? whenShort(x.date, lang) : x.detail)}
                            {x.place && !options.note ? ' · ' + x.place : ''}
                        </small>
                    </span>
                </Link>
                {!options.search && (
                    <div className="md-row-actions">
                        {!options.highlight && button(x, 'followed', events)}
                        {button(x, 'saved')}
                    </div>
                )}
            </article>
        );
    }
    const people = (x) => x.people || meta(x).people || [];
    const morePeople = (x) => update({ sheet: 'people', peopleKey: x.key });
    function cover(x, network = false) {
        const roster = people(x);
        return (
            <article className="md-card" key={x.key}>
                <div className="md-cover">
                    <Link to={x.path} aria-label={x.title} onClick={remember}>
                        {image(x)}
                    </Link>
                    {network && roster.length > 0 && (
                        <button className="md-attending" onClick={() => morePeople(x)}>
                            <Faces people={roster} />
                            {x.count || roster.length} {text(past ? 'attended' : 'going')}
                        </button>
                    )}
                    {network && !roster.length && x.count > 0 && (
                        <span className="md-attending">
                            {x.count} {text(past ? 'attended' : 'going')}
                        </span>
                    )}
                </div>
                <div className="md-card-text">
                    <small>{whenShort(x.date, lang)}</small>
                    <Link to={x.path} onClick={remember}>
                        <b>{x.title}</b>
                    </Link>
                    <span>
                        <MapPin size={13} />
                        {x.place || x.detail}
                    </span>
                    {button(x, 'followed', true)}
                </div>
            </article>
        );
    }
    const interestMatch = (x) => x.tags.some((t) => interests.includes(t));
    const highlightPool = [...pool].sort(
        (a, b) =>
            Number(interestMatch(b)) - Number(interestMatch(a)) ||
            Number(!!b.featured) - Number(!!a.featured) ||
            people(b).length - people(a).length ||
            (b.score || 0) - (a.score || 0),
    );
    const highlights = [];
    for (const x of highlightPool)
        if (!highlights.some((h) => h.tags[0] === x.tags[0]) && highlights.length < 3) highlights.push(x);
    for (const x of highlightPool) if (highlights.length < 3 && !highlights.includes(x)) highlights.push(x);
    const myEvents = pool.filter((x) => x.attending || meta(x).followed);
    const lead = myEvents[0];
    const agenda = shown.filter(x => ui.period === 'saved' ? meta(x).saved : ui.period === 'goingTab' ? x.attending : true);
    const featuredEvent = ui.period === 'upcoming' && !ui.query && !ui.sort && (agenda.find(x => x.official || x.featured) || agenda[0]);
    const friendItems = shown
        .filter((x) => meta(x).friends?.length)
        .sort((a, b) => meta(b).friends.length - meta(a).friends.length)
        .slice(0, 3);
    const network = shown.filter((x) => people(x).length || (events && x.count > 0));
    const empty = <p className="md-empty">{text('empty')}</p>;
    const heading = (title, actions) => (
        <div className="md-heading">
            <h2>{title}</h2>
            {actions}
        </div>
    );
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
    return (
        <div ref={area} className="md-view container">
            <header className="luma-page-head">
                <h1>{text(events ? 'events' : 'directory')}</h1>
                <button aria-label={text('filterSort')} aria-pressed={!!(ui.place || ui.sort)} onClick={() => {
                    setFilter({place: ui.place || '', sort: ui.sort || ''}); update({sheet: 'place'});
                }}><SlidersHorizontal size={17}/></button>
                <button className="luma-create" aria-label={text('add')} onClick={() => update({sheet: 'add'})}><Plus size={23}/></button>
            </header>
            <label className="luma-search"><Search size={18}/><input type="search" value={ui.query} aria-label={text('search')} placeholder={text(events ? 'searchEvents' : 'searchDirectory')} onChange={e => update({query:e.target.value})}/></label>
            {!events && !ui.query && ui.view === 'overview' && <>
                <h2 className="luma-section-title">{text('browseBy')}</h2>
                <div className="luma-category-grid">{categoryTiles.filter(([, , ,flag]) => flags[flag] !== false).map(([label,photo,to]) =>
                    <Link key={to} to={to} state={{fromPage: '/directory'}} onClick={remember}><img alt="" src={'/directory-categories/' + photo + '.webp'} /><strong>{text(label)}</strong></Link>)}</div>
                {flags.events !== false && spotlight && !ui.place && <><h2 className="luma-section-title">{text('eventHighlights')}</h2>
                    <Link className="luma-event-pick" to={'/events/' + encodeURIComponent(spotlight.id)} onClick={remember}>
                        {(spotlight.cardImage || spotlight.thumbnail) && <img src={spotlight.cardImage || spotlight.thumbnail} alt=""/>}
                        <span>{spotlight.isOfficial && <small>{es ? 'Evento oficial de BIES' : 'Official BIES event'}</small>}<strong>{spotlight.title}</strong><small>{whenShort(spotlight.startDate, lang)} · {spotlight.locationName || spotlight.location}</small></span>
                    </Link></>}
            </>}
            {events && ui.view === 'overview' && <>
                <Group items={['upcoming','goingTab','saved','past']} label={text('events')} text={text} value={ui.period} select={period => update({period,category:'all',day:''})}/>
                {featuredEvent && cover(featuredEvent)}
                {agenda.filter(x => x !== featuredEvent).map(x => row(x))}
                {items && !agenda.length && <p className="md-empty">{text('empty')}</p>}
            </>}
            {events && <details className="luma-explore" open={ui.view !== 'overview' || undefined}><summary>{es ? 'Explorar' : 'Explore'}</summary><nav className="md-views" aria-label={text('events')}>{views.map(v => <button key={v} aria-current={v === ui.view ? 'page' : undefined} onClick={() => update({view:v})}>{text(v)}</button>)}</nav></details>}
            {(!ui.query && (!events || ui.view !== 'overview') && (events || ui.view !== 'overview' || highlights.length > 0)) && heading(text(ui.view === 'overview' ? events ? 'yourEvents' : 'highlights' : ui.view))}
            {(data.error || data.partial || data.socialError) && (
                <p className="md-error" role="status">
                    {text(data.error ? 'failed' : 'partial')}{' '}
                    <button onClick={() => setRevision((n) => n + 1)}>{text('retry')}</button>
                </p>
            )}
            {notice && <p role="status">{notice}</p>}
            {!items && !data.error && <p role="status">{text('wait')}</p>}
            {items && (
                <>
                    {!events && ui.view === 'overview' && (
                        <>
                            {events && (lead ? cover(lead) : <p className="md-empty">{text('noPlans')}</p>)}
                            {events && myEvents.slice(1).map((x) => row(x))}
                            {!events && !savedOnly && highlights.length > 0 && (
                                <div className="md-panel">
                                    {highlights.map((x) =>
                                        row(x, {
                                            highlight: true,
                                            note: interestMatch(x)
                                                ? text('interest')
                                                : people(x).length
                                                  ? text('recommended') + ' ' + peopleNames(people(x).slice(0, 1))
                                                  : x.place || text('top'),
                                        }),
                                    )}
                                </div>
                            )}
                            {!savedOnly && heading(text(events ? 'discover' : 'listings'))}
                            {(events || ui.view !== 'overview') && categoryStrip}
                            {(events
                                ? shown.filter((x) => x !== lead || ui.category !== 'all')
                                : [
                                      ...shown.filter((x) => !highlights.includes(x)),
                                      ...shown.filter((x) => highlights.includes(x)),
                                  ]
                            ).map((x) => row(x))}
                            {!shown.length && empty}
                        </>
                    )}
                    {ui.view === 'calendar' && (
                        <>
                            {(events || ui.view !== 'overview') && categoryStrip}
                            <Group
                                rail="dates"
                                items={['', ...days]}
                                value={selectedDay}
                                select={(k) => update({ day: selectedDay === k ? '' : k })}
                                label={text('calendar')}
                                text={(k) => (k ? dayLabel(k) : text('all'))}
                            />
                            {days
                                .filter((k) => !selectedDay || k === selectedDay)
                                .map((k) => (
                                    <section key={k}>
                                        <h3>{dayLabel(k)}</h3>
                                        {shown.filter((x) => x.day === k).map((x) => row(x))}
                                    </section>
                                ))}
                            {!days.length && empty}
                        </>
                    )}
                    {ui.view === 'places' && (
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
                                            {image(group.find((x) => x.photo) || group[0])}
                                            <b>{p}</b>
                                            <small>{group.length}</small>
                                        </button>
                                    );
                                })}
                            </div>
                            {heading(ui.place || text('across'))}
                            {(events || ui.view !== 'overview') && categoryStrip}
                            <div className="md-place-items">{shown.map((x) => row(x))}</div>
                            {!shown.length && empty}
                        </>
                    )}
                    {ui.view === 'network' && (
                        <>
                            {(events || ui.view !== 'overview') && categoryStrip}
                            {network.map((x) =>
                                events ? (
                                    cover(x, true)
                                ) : (
                                    <article className="md-panel md-recommended" key={x.key}>
                                        {row(x, { highlight: true })}
                                        <button onClick={() => morePeople(x)}>
                                            <Faces people={people(x)} />
                                            <span>
                                                {text('recommended')}
                                                <b>{peopleNames(people(x))}</b>
                                            </span>
                                        </button>
                                    </article>
                                ),
                            )}
                            {!network.length && <p className="md-empty">{text('emptyNetwork')}</p>}
                        </>
                    )}
                    {ui.view !== 'places' && (!events || ui.view !== 'overview') && (
                        <>
                            {ui.view !== 'calendar' && friendItems.length > 0 && (!events || !past) && (
                                <section>
                                    {heading(text(events ? 'eventFriends' : 'listingFriends'))}
                                    {friendItems.map((x) =>
                                        row(x, {
                                            highlight: true,
                                            note: text('followedBy') + ' ' + peopleNames(meta(x).friends),
                                        }),
                                    )}
                                </section>
                            )}
                            {places.length > 0 && (
                                <section>
                                    {heading(text('browse'))}
                                    {chooser}
                                </section>
                            )}
                            <section>
                                {heading(
                                    text('interests'),
                                    <button onClick={() => update({ sheet: 'interests' })}>{text('edit')}</button>,
                                )}
                                <small>{interests.map(text).join(' · ')}</small>
                            </section>
                        </>
                    )}
                </>
            )}
            {ui.sheet === 'search' && (
                <Sheet title={text('search') + ' · ' + text(events ? 'events' : 'directory')} close={close}>
                    <input
                        type="search"
                        aria-label={text('search')}
                        placeholder={text('search')}
                        autoFocus
                        value={ui.query}
                        onChange={(e) => update({ query: e.target.value })}
                    />
                    <Group
                        rail="search"
                        items={categories}
                        value={ui.searchCategory}
                        select={(k) => update({ searchCategory: ui.searchCategory === k ? 'all' : k })}
                        text={text}
                        label={text('filters')}
                    />
                    {results.map((x) => row(x, { search: true }))}
                    {!results.length && empty}
                </Sheet>
            )}
            {ui.sheet === 'place' && (
                <Sheet title={text('filterSort')} close={close}>
                    <form className="luma-filters" onSubmit={e => { e.preventDefault(); update({...filter, day:'', sheet:''}); }}>
                        <label>{text('location')}<input type="search" value={filter.place} placeholder={text('placeSearch')} onChange={e => setFilter({...filter,place:e.target.value})}/></label>
                        <div className="luma-places">{places.filter(p => normalize(p).includes(normalize(filter.place))).slice(0,6).map(p => <button type="button" key={p} onClick={() => setFilter({...filter,place:p})}><MapPin size={13}/>{p}</button>)}</div>
                        <label>{text('sort')}<select value={filter.sort} onChange={e => setFilter({...filter,sort:e.target.value})}>
                            <option value="">{text(events ? 'eventOrder' : 'defaultSort')}</option><option value="alphabetical">{text('alphabetical')}</option><option value="popular">{text('popular')}</option>
                        </select></label>
                        <div className="luma-filter-buttons"><button type="button" onClick={() => setFilter({place:'',sort:''})}>{text('reset')}</button><button type="submit">{text('apply')}</button></div>
                    </form>
                    {controls}
                    {!events && <Group items={views} value={ui.view} text={text} label={text('directory')} select={view => update({view,sheet:''})}/>}
                </Sheet>
            )}
            {ui.sheet === 'interests' && (
                <Sheet title={text('interests')} close={close}>
                    {categories
                        .filter((k) => k !== 'all')
                        .map((k) => (
                            <button
                                className="md-option"
                                key={k}
                                aria-pressed={interests.includes(k)}
                                onClick={() => editInterests(k)}
                            >
                                {text(k)}
                                {interests.includes(k) && <Check size={16} />}
                            </button>
                        ))}
                </Sheet>
            )}
            {ui.sheet === 'people' && currentRoster && (
                <Sheet title={text(events ? 'attendees' : 'recommended')} close={close}>
                    <strong>{currentRoster.title}</strong>
                    {people(currentRoster).map((p) => (
                        <div className="md-person" key={p.id}>
                            <Faces people={[p]} />
                            {p.profile?.name || p.name || text('network')}
                        </div>
                    ))}
                </Sheet>
            )}
            {ui.sheet === 'add' && (
                <Sheet title={text('add')} close={close}>
                    {(events
                        ? [
                              ['event', '/events/create'],
                              ['propose', '/events/propose'],
                          ]
                        : [
                              ...(flags.services !== false ? [['businessTag','/trusted/new']] : []),
                              ...(flags.farms !== false ? [['farmTag','/farms/new']] : []),
                              ...(flags.dining !== false ? [['food','/dining/new']] : []),
                              ...(flags.marketplace !== false ? [['market','/market/new']] : []),
                              ...(flags.talent !== false ? [['talentTag', '/talents/new']] : []),
                              ...(flags.projects !== false ? [['opportunityTag', '/opportunities/new']] : []),
                          ]
                    ).map(([label, path]) => (
                        <Link className="md-option" key={path} to={path} onClick={remember}>
                            {text(label)}
                        </Link>
                    ))}
                </Sheet>
            )}
        </div>
    );
}
