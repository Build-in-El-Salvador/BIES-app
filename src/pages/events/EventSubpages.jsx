// An event's own pages, pushed from its page (the design study's
// registration, attendees and eventHost): its tickets, who's going, and the
// calendar that hosts it.
import { useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, CalendarDays, Info, Search, Ticket, Users } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { hasCommunityAccess } from '../../config/featureFlags';
import { listCalendarEvents } from '../../services/satlantisCatalog';
import { getAssetUrl } from '../../utils/assets';
import { eventSquare } from '../../utils/coverFrame';
import { isNativePlatform } from '../../utils/platform';
import { openExternal } from '../../utils/openExternal';
import { ticketsOnly } from '../../utils/storeBuild';
import { dayLine, needsStoreBilling, timeOf } from '../../utils/eventFormat';
import CoverPhoto from '../../components/CoverPhoto';
import { ArtCard, Btn, Empty, PageTitle, SearchField, SectionHead, STROKE, Tag } from '../../design/kit';
import { eventItem, normalize } from '../discovery/memberCatalog';
import { byName, FilterSheet, PersonRow, placesOf, usePeopleFilter } from '../people/peopleParts';
import { Agenda, eventArt, useEvent } from './eventParts';
import '../../design/areas/events.css';

const eventPath = (event) => '/events/' + encodeURIComponent(event.id);

function Unavailable({ missing, failed, reload }) {
    const { t } = useTranslation();
    if (!missing && !failed) return <main className="lk-page lke-page" role="status" aria-busy="true"><p className="lk-meta">{t('common.loading')}</p></main>;
    return <main className="lk-page lke-page">
        <Empty icon={CalendarDays} title={t(missing ? 'events.detail.notFound' : 'events.page.loadError')}>{missing && t('events.detail.notFoundHint')}</Empty>
        {missing ? <Btn block to="/events">{t('events.detail.back')}</Btn> : <Btn block onClick={reload}>{t('events.page.retry')}</Btn>}
    </main>;
}

/**
 * Tickets for a Satlantis event (the study's registration): the event's
 * card, then Satlantis's own checkout, which sells and delivers the ticket
 * (in the store apps, a button that opens it in the in-app browser).
 * The study's native order form needs ticket types and prices Satlantis
 * doesn't publish to apps; its live checkout is the real one.
 */
export function EventTickets() {
    const { id } = useParams();
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const { event, missing, failed, reload } = useEvent(id);
    const [live, setLive] = useState(false);
    if (!event) return <Unavailable missing={missing} failed={failed} reload={reload} />;
    if (event.source !== 'satlantis') return <Navigate to={eventPath(event)} replace />;
    // The store apps don't embed Satlantis's checkout: its page opens in the
    // in-app browser, as other hosts' tickets do (utils/storeBuild.js).
    const store = ticketsOnly();
    const embeddable = !store && /^satlantis-[1-9]\d*$/.test(event.id);
    const over = new Date(event.endDate || event.startDate).getTime() < Date.now();
    const restricted = needsStoreBilling(event, isNativePlatform());
    return <main className="lk-page lke-page lke-tickets">
        <PageTitle title={t('lke.tickets.title')} />
        <div className="lke-tags"><Tag>{t('lke.tickets.provider')}</Tag></div>
        <ArtCard to={eventPath(event)} art={eventArt({ photo: event.cardImage || event.thumbnail, ...eventSquare(event) })} title={event.title}
            meta={[dayLine(event.startDate, lang), timeOf(event.startDate, lang)].join(' · ')} />
        {over ? <Empty icon={CalendarDays} title={t('lke.tickets.closed')}>{t('lke.tickets.closedHint')}</Empty>
            // A paid online event in the store apps: no ticket line at all (App Review 3.1.1).
            : restricted ? null
                : <>
                    {embeddable && <details className="lke-live" open>
                        <summary>{t('lke.tickets.live')}</summary>
                        <p>{t('lke.tickets.liveHint')}</p>
                        {/* Loaded when asked for: the checkout takes the focus (and the page) as it opens. */}
                        {live
                            ? <iframe className="lke-frame" title={t('lke.tickets.frame', { title: event.title })}
                                src={'https://www.satlantis.io/embed/events/' + event.id.slice('satlantis-'.length) + '/tickets'}
                                allow="payment" referrerPolicy="strict-origin-when-cross-origin" />
                            : <Btn block icon={Ticket} onClick={() => setLive(true)}>{t('lke.tickets.load')}</Btn>}
                    </details>}
                    <p className="lke-checkout-note"><Info strokeWidth={STROKE} aria-hidden="true" />{t('lke.tickets.note')}</p>
                    {event.ticketUrl && (store
                        ? <Btn block icon={Ticket} onClick={() => openExternal(event.ticketUrl)}>
                            {t('luma.openEvent')}<ArrowUpRight strokeWidth={STROKE} aria-hidden="true" /></Btn>
                        : <Btn block variant="secondary" href={event.ticketUrl} target="_blank" rel="noopener noreferrer">
                            {t('luma.openEvent')}<ArrowUpRight strokeWidth={STROKE} aria-hidden="true" /></Btn>)}
                </>}
    </main>;
}

/** Who's going to a member event (the study's attendees): search, filter, and each member's row. */
export function EventAttendees() {
    const { id } = useParams();
    const { t, i18n } = useTranslation();
    const { user } = useAuth();
    const { event, missing, failed, reload } = useEvent(id);
    const [query, setQuery] = useState('');
    const people = usePeopleFilter();
    if (!hasCommunityAccess(user)) return <Navigate to={'/events/' + encodeURIComponent(id)} replace />;
    if (!event) return <Unavailable missing={missing} failed={failed} reload={reload} />;
    const going = event.going || [];
    const q = normalize(query);
    const shown = people.apply(going.filter((p) => !q || normalize([p.profile?.name, p.profile?.title, p.profile?.location].join(' ')).includes(q)),
        { name: byName(i18n.language) });
    return <main className="lk-page lke-page">
        <PageTitle title={t('lke.attendees.title')} filter={{ label: t('lke.filter.title'), active: people.active, expanded: people.open, onClick: () => people.setOpen(true) }} />
        <SearchField value={query} onChange={setQuery} placeholder={t('lke.people.find')} />
        {shown.length
            ? <div className="lk-list">{shown.map((p) => <PersonRow key={p.id} person={p} me={user} />)}</div>
            : <Empty icon={Search} title={t('lke.people.noMatching')}>{t('lke.people.tryAnother')}</Empty>}
        {event.goingCount > going.length && <p className="lk-hint">{t('lke.attendees.more', { count: event.goingCount - going.length })}</p>}
        {people.open && <FilterSheet value={people.filter} places={placesOf(going)} sorts={[['', t('lke.filter.joined')], ['name', t('lke.filter.name')]]}
            onApply={(f) => { people.setFilter(f); people.setOpen(false); }} onClose={() => people.setOpen(false)} />}
    </main>;
}

/**
 * The calendar that hosts a Satlantis event (the study's eventHost): the
 * event's scene, the host's name, and what's on its calendar.
 */
export function EventHost() {
    const { id } = useParams();
    const { t } = useTranslation();
    const { event, missing, failed, reload } = useEvent(id);
    const [calendar, setCalendar] = useState(null);
    useEffect(() => {
        let active = true;
        listCalendarEvents({ upcoming: 'true', limit: 50 })
            .then(({ data }) => { if (active) setCalendar(data.filter((e) => Number.isFinite(Date.parse(e.startDate)))); })
            .catch(() => { if (active) setCalendar([]); });
        return () => { active = false; };
    }, []);
    if (!event) return <Unavailable missing={missing} failed={failed} reload={reload} />;
    if (event.source !== 'satlantis') return <Navigate to={eventPath(event)} replace />;
    const name = event.host?.profile?.name || '';
    // What else this host has on the calendar (this event at least, once the calendar is read).
    const theirs = (calendar || []).filter((e) => (e.host?.profile?.name || '') === name).map(eventItem);
    const items = theirs.length ? theirs : [eventItem(event)];
    return <main className="lk-page lke-page lke-host">
        {event.thumbnail && <div className="lke-cover"><CoverPhoto src={getAssetUrl(event.thumbnail)} frame={event.coverFrame} /></div>}
        <PageTitle title={name} lede={t('lke.host.lede')} />
        <div className="lke-tags"><Tag>{t('lke.host.tag')}</Tag></div>
        <SectionHead title={t('lke.host.onCalendar')} />
        {calendar === null ? <p className="lk-meta" role="status">{t('common.loading')}</p>
            : items.length ? <Agenda items={items} /> : <Empty icon={Users} title={t('lk.discovery.noEvents')} />}
    </main>;
}
