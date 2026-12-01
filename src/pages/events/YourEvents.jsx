import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Calendar, Compass } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { eventsApi } from '../../services/api';
import { Btn, Empty, PageTitle, Seg } from '../../design/kit';
import { eventItem, getSocial, normalize } from '../discovery/memberCatalog';
import { FilterSheet } from '../people/peopleParts';
import { Agenda } from './eventParts';
import '../../design/areas/events.css';

const TABS = ['going', 'saved', 'hosting'];

/**
 * The events a member is going to, has saved, or hosts (the design study's
 * myEvents): Going / Saved / Hosting, each as the agenda, with a filter by
 * place and order. Hosting has their drafts and past events too.
 */
export default function YourEvents() {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const { user } = useAuth();
    const [params, setParams] = useSearchParams();
    const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'going';
    const [upcoming, setUpcoming] = useState(null);
    const [saved, setSaved] = useState(null);
    const [hosting, setHosting] = useState(null);
    const [failed, setFailed] = useState(false);
    const [filter, setFilter] = useState({ place: '', sort: '' });
    const [filtering, setFiltering] = useState(false);
    const [revision, setRevision] = useState(0);

    useEffect(() => {
        let active = true;
        setFailed(false);
        if (tab === 'hosting') {
            (async () => {
                const items = [];
                for (let page = 1; active; page++) {
                    const res = await eventsApi.listMine({ page, limit: 50 });
                    items.push(...(res.data || []));
                    if (page >= (res.pagination?.totalPages || 1)) break;
                }
                return items;
            })().then((rows) => { if (active) setHosting(rows.filter((e) => Number.isFinite(Date.parse(e.startDate))).map(eventItem)); })
                .catch(() => { if (active) setFailed(true); });
        } else {
            eventsApi.discoveryList({ past: false, active: () => active }).then(async ({ data }) => {
                const items = data.filter((e) => Number.isFinite(Date.parse(e.startDate))).map(eventItem);
                if (!active) return;
                setUpcoming(items);
                const social = await getSocial(items, () => active);
                if (active) setSaved(new Set(Object.entries(social).filter(([, v]) => v?.saved).map(([k]) => k)));
            }).catch(() => { if (active) setFailed(true); });
        }
        return () => { active = false; };
    }, [tab, user?.id, revision]);

    const now = Date.now();
    const list = tab === 'hosting' ? hosting
        : tab === 'going' ? upcoming?.filter((x) => x.attending)
            : upcoming && saved ? upcoming.filter((x) => saved.has(x.key)) : null;
    const byDate = (a, b) => {
        // Hosting: what's ahead first (soonest first), then what's over (latest first).
        const pa = Date.parse(a.date) < now, pb = Date.parse(b.date) < now;
        if (pa !== pb) return pa ? 1 : -1;
        return (pa ? -1 : 1) * (Date.parse(a.date) - Date.parse(b.date));
    };
    const shown = (list || [])
        .filter((x) => !filter.place || normalize(x.place).includes(normalize(filter.place)))
        .sort(filter.sort === 'name' ? (a, b) => a.title.localeCompare(b.title, lang) : byDate);
    const places = [...new Set((list || []).map((x) => x.place).filter(Boolean))].sort();
    const choose = (next) => setParams(next === 'going' ? {} : { tab: next }, { replace: true });

    return <main className="lk-page lke-page">
        <PageTitle title={t('lk.actions.yourEvents')}
            filter={{ label: t('lke.filter.title'), active: !!(filter.place || filter.sort), expanded: filtering, onClick: () => setFiltering(true) }}
            add={{ label: t('lk.discovery.createEvent'), to: '/events/new' }} />
        <Seg label={t('lk.actions.yourEvents')} value={tab} onChange={choose}
            items={[['going', t('lke.yours.going')], ['saved', t('lke.yours.saved')], ['hosting', t('lke.yours.hosting')]]} />
        {failed && <p className="lk-meta" role="status">{t('lke.yours.failed')}{' '}
            <button type="button" className="lk-textlink" onClick={() => setRevision((n) => n + 1)}>{t('events.page.retry')}</button></p>}
        {!list && !failed && <p className="lk-meta" role="status">{t('common.loading')}</p>}
        {list && (shown.length
            ? <Agenda items={shown} groupDays={filter.sort !== 'name'} />
            : <Empty icon={Calendar} title={filter.place ? t('lk.discovery.noEventsPlace', { place: filter.place }) : t('lke.yours.empty')}>
                {filter.place ? t('lk.discovery.tryAnotherPlace') : t(tab === 'hosting' ? 'lke.yours.emptyHosting' : 'lke.yours.emptyHint')}</Empty>)}
        {tab !== 'hosting' && <Btn block variant="secondary" icon={Compass} to="/events">{t('lk.sections.events')}</Btn>}
        {filtering && <FilterSheet value={filter} places={places} sorts={[['', t('lke.filter.date')], ['name', t('lke.filter.name')]]}
            onApply={(f) => { setFilter(f); setFiltering(false); }} onClose={() => setFiltering(false)} />}
    </main>;
}
