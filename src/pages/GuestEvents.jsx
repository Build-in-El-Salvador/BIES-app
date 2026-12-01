import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CalendarDays, ExternalLink, MapPin, Search, SlidersHorizontal } from 'lucide-react';
import { eventsApi } from '../services/api';
import { CALENDAR_URL } from '../services/satlantisCatalog';
import { whenShort } from '../utils/eventFormat';
import ModerationSheet from '../components/moderation/ModerationSheet';

export default function GuestEvents() {
    const { t, i18n } = useTranslation();
    const es = i18n.language.startsWith('es');
    const [params, setParams] = useSearchParams();
    const past = params.get('past') === '1';
    const query = params.get('q') || '', place = params.get('place') || '', sort = params.get('sort') || '';
    const [draft, setDraft] = useState(null);
    const [result, setResult] = useState(null);
    const [attempt, retry] = useState(0);
    function update(changes) {
        setParams(previous => {
            const next = new URLSearchParams(previous);
            for (const [key, value] of Object.entries(changes)) {
                if (value) next.set(key, value);
                else next.delete(key);
            }
            return next;
        }, {replace: true});
    }
    useEffect(() => {
        let active = true;
        setResult(null);
        eventsApi.list(past ? {past: 'true', limit: 100} : {upcoming: 'true', limit: 100})
            .then(data => { if (active) setResult(data); })
            .catch(() => { if (active) setResult({error: true}); });
        return () => { active = false; };
    }, [past, attempt]);
    const clean = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase().trim();
    const locate = event => event.locationName || event.locationAddress || event.location || '';
    const available = (result?.data || []).filter(event => event.stage !== 'proposed');
    const shown = available.filter(e => clean(locate(e)).includes(clean(place)) &&
        [e.title, locate(e), e.host?.profile?.name, e.category].some(value => clean(value).includes(clean(query))));
    shown.sort((a,b) => sort === 'name' ? a.title.localeCompare(b.title, i18n.language) :
        sort === 'popular' ? (b.goingCount || 0) - (a.goingCount || 0) :
        (past ? -1 : 1) * (Date.parse(a.startDate) - Date.parse(b.startDate)));
    const search = es ? 'Buscar eventos públicos' : 'Search public events';
    const filterTitle = es ? 'Filtrar y ordenar' : 'Filter and sort';
    return <main className="guest-page guest-events">
        <header className="luma-page-head"><h1>{t('events.page.title')}</h1>
            <button type="button" aria-label={filterTitle} aria-haspopup="dialog" aria-expanded={!!draft} aria-pressed={!!(place || sort)} onClick={() => setDraft({place, sort})}><SlidersHorizontal size={17}/></button>
        </header>
        <label className="luma-search"><Search size={18}/><input type="search" aria-label={search} placeholder={search} value={query} onChange={e => update({q:e.target.value})}/></label>
        <div className="guest-segment" role="group" aria-label={es ? 'Fechas' : 'Event dates'}>
            <button aria-pressed={!past} onClick={() => update({past:''})}>{es ? 'Próximos' : 'Upcoming'}</button>
            <button aria-pressed={past} onClick={() => update({past:'1'})}>{es ? 'Pasados' : 'Past'}</button>
        </div>
        {result?.stale && <p role="status">{es ? 'Última copia del calendario.' : 'Showing the last available calendar.'}</p>}
        {!result ? <p role="status">{t('common.loading')}</p> : result.error ? <section className="guest-panel" role="alert"><p>{es ? 'No se pudo cargar el calendario.' : 'The calendar could not be loaded.'}</p><button className="guest-primary" onClick={() => retry(v => v+1)}>{es ? 'Reintentar' : 'Retry'}</button></section> :
            shown.length ? <div className="guest-agenda">{shown.map((e,i) => {
                const featured = i === 0 && !past && !query.trim() && !sort;
                return <Link key={e.id} to={'/events/' + encodeURIComponent(e.id)} className={'guest-event-card' + (featured ? ' featured' : '')}>
                    <span className="guest-event-cover"><CalendarDays aria-hidden="true"/>{e.thumbnail && <img src={e.thumbnail} alt="" loading={featured ? 'eager' : 'lazy'} onError={ev => {ev.currentTarget.hidden = true;}}/>}</span>
                    <span className="guest-event-copy"><strong>{e.title}</strong><small>{[whenShort(e.startDate, i18n.language), locate(e)].filter(Boolean).join(' · ')}</small></span>
                </Link>;
            })}</div> : <section className="guest-panel"><CalendarDays size={28}/><h2>{es ? 'No se encontraron eventos' : 'No events found'}</h2><p>{es ? 'Prueba con otra fecha o búsqueda.' : 'Try another date, location or search term.'}</p></section>}
        <a className="guest-calendar-link" href={CALENDAR_URL} target="_blank" rel="noopener noreferrer">{t('luma.powered')} <ExternalLink size={13}/></a>
        {draft && <ModerationSheet title={filterTitle} className="guest-filter" onClose={() => setDraft(null)}>
            <form className="luma-filter-form" onSubmit={e => {e.preventDefault(); update({place:draft.place.trim(),sort:draft.sort}); setDraft(null);}}>
                <label>{es ? 'Ubicación' : 'Location'}<input type="search" placeholder={es ? 'Ciudad, zona o lugar' : 'Search city, area or venue'} value={draft.place} onChange={e => setDraft({...draft,place:e.target.value})}/></label>
                <div className="luma-places">{[...new Set(available.map(locate).filter(Boolean))].filter(p => clean(p).includes(clean(draft.place))).slice(0,3).map(p => <button type="button" key={p} onClick={() => setDraft({...draft,place:p})}><MapPin size={13}/>{p}</button>)}</div>
                <label>{es ? 'Ordenar por' : 'Sort by'}<select value={draft.sort} onChange={e => setDraft({...draft,sort:e.target.value})}><option value="">{es ? 'Fecha del evento' : 'Event date'}</option><option value="name">{es ? 'Nombre (A–Z)' : 'Name (A–Z)'}</option><option value="popular">{es ? 'Más populares' : 'Most popular'}</option></select></label>
                <div className="luma-filter-buttons"><button type="button" onClick={() => setDraft({place:'',sort:''})}>{es ? 'Restablecer' : 'Reset'}</button><button type="submit">{es ? 'Ver resultados' : 'Show results'}</button></div>
            </form>
        </ModerationSheet>}
    </main>;
}
