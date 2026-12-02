import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Calendar, MapPin, RotateCcw, Search } from 'lucide-react';
import { listCalendarEvents } from '../services/satlantisCatalog';
import { dayLine, timeOf } from '../utils/eventFormat';
import { ArtCard, Btn, Empty, Field, FeatureCard, PageTitle, SearchField, Seg, STROKE } from '../design/kit';
import { TopSheet } from '../design/sheets';
import '../design/areas/wallet.css';

const clean = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().trim();
const locate = event => event.locationName || event.locationAddress || event.location || '';
/** The town in a venue's address: "Epic Plaza, Nivel 2, Nuevo Cuscatlán, 05011, El Salvador" → "Nuevo Cuscatlán". */
export function townOf(address) {
    const parts = String(address || '').split(',').map(part => part.trim())
        .filter(part => part && !/^\d[\d\s-]*$/.test(part) && clean(part) !== 'el salvador');
    return parts[parts.length - 1] || '';
}

/** Public events for a guest (the design study's guestEvents). */
export default function GuestEvents() {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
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
        // The public calendar only: BIES's own events are for members, so a
        // signed-in non-member never asks the member API for them.
        listCalendarEvents(past ? {past: 'true', limit: 100} : {upcoming: 'true', limit: 100})
            .then(data => { if (active) setResult(data); })
            .catch(() => { if (active) setResult({error: true}); });
        return () => { active = false; };
    }, [past, attempt]);
    const available = (result?.data || []).filter(event => event.stage !== 'proposed');
    const shown = available.filter(e => clean(locate(e)).includes(clean(place)) &&
        [e.title, locate(e), e.host?.profile?.name, e.category].some(value => clean(value).includes(clean(query))));
    shown.sort((a,b) => sort === 'name' ? a.title.localeCompare(b.title, lang) :
        sort === 'popular' ? (b.goingCount || 0) - (a.goingCount || 0) :
        (past ? -1 : 1) * (Date.parse(a.startDate) - Date.parse(b.startDate)));
    const featured = !past && !query.trim() && !sort && shown[0];
    const rest = featured ? shown.slice(1) : shown;
    const path = e => '/events/' + encodeURIComponent(e.id);
    const filtered = !!(place || sort);
    const filterLabel = [t('wa.events.filterSort'), place, sort && t('wa.events.sort_' + sort)].filter(Boolean).join(' · ');
    return <main className="lk-page wa-page">
        <PageTitle title={t('events.page.title')}
            filter={{ label: filterLabel, active: filtered, expanded: !!draft, onClick: () => setDraft({place, sort}) }} />
        <SearchField value={query} placeholder={t('wa.events.search')} onChange={value => update({q: value})} />
        <Seg label={t('wa.events.dates')} value={past ? 'past' : 'upcoming'} onChange={value => update({past: value === 'past' ? '1' : ''})}
            items={[['upcoming', t('wa.events.upcoming')], ['past', t('wa.events.past')]]} />
        {result?.stale && <p className="lk-meta" role="status">{t('wa.events.stale')}</p>}
        {!result ? <p className="lk-meta" role="status">{t('common.loading')}</p>
            : result.error ? <Empty icon={Calendar} title={t('wa.events.failed')}>
                <Btn block variant="secondary" icon={RotateCcw} onClick={() => retry(v => v + 1)}>{t('wa.events.retry')}</Btn></Empty>
            : shown.length ? <div className="lk-stack">
                {featured && <FeatureCard to={path(featured)} pic={featured.thumbnail} title={featured.title}
                    over={[dayLine(featured.startDate, lang), townOf(locate(featured))].filter(Boolean).join(' · ')} />}
                {rest.map(e => <ArtCard key={e.id} to={path(e)} pic={e.thumbnail} title={e.title}
                    meta={[dayLine(e.startDate, lang), timeOf(e.startDate, lang), townOf(locate(e))].filter(Boolean).join(' · ')} />)}
            </div>
            : <Empty icon={Calendar} title={place ? t('lk.discovery.noEventsPlace', { place }) : t('wa.events.none')}>
                {t(place ? 'lk.discovery.tryAnotherPlace' : 'wa.events.tryAnother')}</Empty>}
        {result && !result.error && <div className="lk-calendar-source">
            <span><Calendar strokeWidth={STROKE} aria-hidden="true" />{t(result.stale ? 'wa.events.calendarSaved' : 'lk.discovery.calendarLive')}</span>
            <button type="button" className="lk-textlink" onClick={() => retry(v => v + 1)}>
                <RotateCcw strokeWidth={STROKE} aria-hidden="true" />{t('lk.discovery.refresh')}</button>
        </div>}
        {draft && <TopSheet title={t('wa.events.filterSort')} onClose={() => setDraft(null)}>
            <form className="lk-browse-filters" onSubmit={e => { e.preventDefault(); update({place: draft.place.trim(), sort: draft.sort}); setDraft(null); }}>
                <label className="lk-filter-label">{t('wa.events.location')}
                    <span className="lk-searchbox"><Search strokeWidth={STROKE} aria-hidden="true" />
                        <input type="search" value={draft.place} placeholder={t('wa.events.placeSearch')} onChange={e => setDraft({...draft, place: e.target.value})} /></span>
                </label>
                <div className="lk-place-suggestions">{[...new Set(available.map(locate).filter(Boolean))].filter(p => clean(p).includes(clean(draft.place))).slice(0, 6).map(p =>
                    <button type="button" key={p} aria-pressed={draft.place === p} onClick={() => setDraft({...draft, place: p})}>
                        <MapPin strokeWidth={STROKE} aria-hidden="true" /><span>{p}</span></button>)}</div>
                <Field label={t('wa.events.sortBy')}>
                    <select value={draft.sort} onChange={e => setDraft({...draft, sort: e.target.value})}>
                        <option value="">{t('wa.events.sort_')}</option>
                        <option value="name">{t('wa.events.sort_name')}</option>
                        <option value="popular">{t('wa.events.sort_popular')}</option>
                    </select>
                </Field>
                <div className="lk-filter-actions">
                    <Btn variant="secondary" onClick={() => setDraft({place: '', sort: ''})}>{t('wa.events.reset')}</Btn>
                    <Btn type="submit">{t('wa.events.show')}</Btn>
                </div>
            </form>
        </TopSheet>}
    </main>;
}
