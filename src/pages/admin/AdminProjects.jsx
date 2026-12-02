import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, ArrowRightLeft, Lightbulb, Star, Trash2 } from 'lucide-react';
import { adminApi } from '../../services/api';
import { OPPORTUNITY_TYPES } from '../../components/opportunities/opportunityOptions';
import { Btn, Field, Row, SearchField, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { BrowseFilterSheet } from '../directory/listingParts';
import { MoreButton, StaffError, StaffNote, StaffQueue, dayLabel, filterLabel, nameSorts, pageOf, sortRows, useDebounced, usePaged } from './staffParts';

const STATUSES = ['active', 'draft'];

/**
 * Staff → Opportunity moderation, as the design study's staff queue.
 * Opportunities go up at once (there's no review), so the list is all of
 * them and the seg picks out the featured ones. An opportunity's sheet
 * features it, moves it to another owner or deletes it.
 */
export default function AdminProjects() {
    const { t, i18n } = useTranslation();
    const [seg, setSeg] = useState('all');
    const [search, setSearch] = useState('');
    const query = useDebounced(search.trim());
    const [filters, setFilters] = useState({ place: '', facet: '', type: '', sort: '' });
    const [picking, setPicking] = useState(false);
    const [openId, setOpenId] = useState(null);
    const list = usePaged((page) => adminApi.listProjects({ page, limit: 50, ...(filters.facet && { status: filters.facet }), ...(query && { search: query }) })
        .then(pageOf), [filters.facet, query]);

    const typeName = (p) => t('lks.projects.types.' + p.type, { defaultValue: t('lks.projects.types.other') });
    const owner = (p) => p.owner?.profile?.name || p.owner?.email || t('lks.projects.someone');
    const statusOf = (p) => (p.status === 'active' ? 'active' : p.status === 'pending-review' ? 'pending' : 'draft');
    const shown = useMemo(() => sortRows(list.items.filter((p) => (seg === 'all' || p.isFeatured) && (!filters.type || p.type === filters.type)),
        filters.sort, (p) => p.title), [list.items, seg, filters.type, filters.sort]);
    const open = list.items.find((p) => p.id === openId);
    const title = t('lks.pages.projects');
    const chosen = [filters.facet && t('lks.projects.status.' + filters.facet), filters.type && t('lks.projects.types.' + filters.type)];

    return <>
        <StaffQueue title={title}
            filter={{ label: filterLabel(t, title, chosen), active: chosen.some(Boolean) || !!filters.sort, expanded: picking, onClick: () => setPicking(true) }}
            search={search} onSearch={setSearch} searchLabel={t('lks.projects.search')}
            seg={{ items: [['all', t('lks.queue.all')], ['featured', t('lks.projects.featuredSeg')]], value: seg, onChange: setSeg }}
            section={t('lks.projects.records')} icon={Lightbulb} state={list.status} onRetry={() => list.load(1)}
            rows={shown.map((p) => ({
                id: p.id, title: p.title, meta: [typeName(p), owner(p)].join(' · '),
                tag: t('lks.projects.status.' + statusOf(p)), tone: statusOf(p) === 'active' ? 'good' : 'warm', onClick: () => setOpenId(p.id),
            }))}
            empty={seg === 'featured' && !search ? { icon: Star, title: t('lks.projects.noFeatured'), hint: t('lks.projects.noFeaturedHint') } : undefined}
            more={list.items.length < list.total && <MoreButton busy={list.status === 'loading'} onClick={() => list.load(list.page + 1)} />} />
        {picking && <BrowseFilterSheet value={filters} places={null}
            facet={{ label: t('lks.queue.status'), options: STATUSES.map((s) => [s, t('lks.projects.status.' + s)]) }}
            facets={[{ key: 'type', label: t('lks.projects.type'), options: OPPORTUNITY_TYPES.map((k) => [k, t('lks.projects.types.' + k)]) }]}
            sorts={nameSorts(t, t('lks.queue.sortNewest'))}
            onApply={(next) => { setFilters(next); setPicking(false); }} onClose={() => setPicking(false)} />}
        {open && <ProjectSheet project={open} typeName={typeName(open)} owner={owner(open)} status={statusOf(open)} lang={i18n.language}
            onClose={() => setOpenId(null)} onChanged={() => list.load(1)} />}
    </>;
}

function ProjectSheet({ project: p, typeName, owner, status, lang, onClose, onChanged }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [moving, setMoving] = useState(false);
    async function run(action, close = true) {
        setBusy(true);
        setError('');
        try {
            await action();
            await onChanged();
            if (close) onClose();
        } catch (err) {
            setError(err?.data?.error || t('lks.queue.failedAction'));
        } finally {
            setBusy(false);
        }
    }
    return <BottomSheet title={p.title} onClose={onClose} className="lks-sheet">
        <Row icon={Lightbulb} tone="rose" title={typeName} meta={[owner, p.location, dayLabel(p.createdAt, t, lang)].filter(Boolean).join(' · ')} className="lks-subject" />
        <Tag tone={status === 'active' ? 'good' : 'warm'}>{t('lks.projects.status.' + status)}</Tag>
        {p.isFeatured && <> <Tag tone="good">{t('lks.projects.featured')}</Tag></>}
        {p.description && <p className="lks-message lks-clamp-text">{p.description}</p>}
        {error && <StaffError>{error}</StaffError>}
        {moving ? <MoveOwner project={p} busy={busy} onCancel={() => setMoving(false)}
            onMove={(user) => run(() => adminApi.changeProjectOwner(p.id, user.id))} /> : <>
            <Btn variant="secondary" block icon={ArrowRight} to={`/opportunities/${p.id}`}>{t('lks.projects.review')}</Btn>
            <Btn block icon={Star} disabled={busy} aria-pressed={!!p.isFeatured} onClick={() => run(() => adminApi.featureProject(p.id, !p.isFeatured), false)}>
                {t(p.isFeatured ? 'lks.projects.unfeature' : 'lks.projects.feature')}</Btn>
            <Btn variant="secondary" block icon={ArrowRightLeft} disabled={busy} onClick={() => setMoving(true)}>{t('lks.projects.move')}</Btn>
            <button type="button" className="lk-textlink lks-quiet" disabled={busy}
                onClick={() => window.confirm(t('lks.projects.confirmDelete', { title: p.title })) && run(() => adminApi.deleteProject(p.id))}>
                <Trash2 strokeWidth={STROKE} aria-hidden="true" />{t('lks.projects.delete')}</button>
        </>}
    </BottomSheet>;
}

/** Find the member it should belong to, then move it. */
function MoveOwner({ project: p, busy, onMove, onCancel }) {
    const { t } = useTranslation();
    const [search, setSearch] = useState('');
    const query = useDebounced(search.trim());
    const [chosen, setChosen] = useState('');
    const people = usePaged((page) => (query ? adminApi.users({ search: query, page, limit: 10 }).then(pageOf) : Promise.resolve({ items: [], total: 0 })), [query]);
    const options = people.items.filter((u) => u.id !== p.owner?.id);
    const picked = options.find((u) => u.id === chosen);
    const name = (u) => u.profile?.name || u.email || u.id;
    return <>
        <StaffNote>{t('lks.projects.moveHint', { owner: p.owner?.profile?.name || p.owner?.email || '—' })}</StaffNote>
        <SearchField value={search} onChange={setSearch} placeholder={t('lks.projects.findOwner')} />
        {query && <Field label={t('lks.projects.newOwner')}>
            <select value={chosen} onChange={(e) => setChosen(e.target.value)}>
                <option value="" disabled>{options.length ? t('lks.projects.choose') : t('lks.projects.nobody')}</option>
                {options.map((u) => <option key={u.id} value={u.id}>{[name(u), u.email].filter(Boolean).join(' · ')}</option>)}
            </select>
        </Field>}
        <Btn block icon={ArrowRightLeft} disabled={busy || !picked}
            onClick={() => window.confirm(t('lks.projects.confirmMove', { title: p.title, name: picked && name(picked) })) && onMove(picked)}>
            {t('lks.projects.moveNow')}</Btn>
        <Btn variant="secondary" block disabled={busy} onClick={onCancel}>{t('lks.projects.cancel')}</Btn>
    </>;
}
