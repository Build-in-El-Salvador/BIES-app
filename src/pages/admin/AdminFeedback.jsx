import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Check, Heart, HelpCircle, Lightbulb, MapPin, MessageSquare, Smartphone, Trash2 } from 'lucide-react';
import { adminApi } from '../../services/api';
import { FEEDBACK_PAGES } from '../../config/feedbackPages';
import { getAssetUrl } from '../../utils/assets';
import { openExternal } from '../../utils/openExternal';
import { Btn, Field, Row, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { BrowseFilterSheet } from '../directory/listingParts';
import { MoreButton, Point, StaffError, StaffNote, StaffQueue, ago, filterLabel, nameSorts, sortRows } from './staffParts';

// The member form offers Suggestion, Problem and Question (stored as FEATURE,
// BUG and GENERAL); LOVE is from the older form.
const TYPES = { FEATURE: Lightbulb, BUG: AlertTriangle, GENERAL: HelpCircle, LOVE: Heart };
const STATUSES = ['NEW', 'IN_REVIEW', 'PLANNED', 'FIXED', 'WONT_FIX', 'DUPLICATE', 'CLOSED'];
const OPEN = ['NEW', 'IN_REVIEW', 'PLANNED'];
const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
const PAGE = 50;
const PLATFORMS = { ios: 'ios', android: 'android', web: 'web' };

function useDebounced(value, ms = 300) {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), ms);
        return () => clearTimeout(timer);
    }, [value, ms]);
    return debounced;
}

/**
 * Staff → Member feedback, as the design study's staff queue: what members
 * sent from Send feedback, newest first, each with who sent it, its type and
 * where it stands. An item's sheet holds its status, priority, staff note
 * and the screenshot.
 */
export default function AdminFeedback() {
    const { t } = useTranslation();
    const [seg, setSeg] = useState('all');
    const [search, setSearch] = useState('');
    const query = useDebounced(search.trim());
    const [filters, setFilters] = useState({ place: '', facet: '', status: '', priority: '', page: '', sort: '' });
    const [picking, setPicking] = useState(false);
    const [data, setData] = useState({ items: [], total: 0, page: 0, status: 'loading' });
    const [openId, setOpenId] = useState(null);
    const ask = useRef(0);

    const load = useCallback(async (page = 1) => {
        const n = ++ask.current;
        setData((d) => ({ ...d, status: 'loading' }));
        try {
            const res = await adminApi.feedback({
                page, limit: PAGE,
                ...(filters.facet && { type: filters.facet }),
                ...(filters.status && { status: filters.status }),
                ...(filters.priority && { priority: filters.priority }),
                ...(filters.page && { onPage: filters.page }),
                ...(query && { search: query }),
            });
            if (n !== ask.current) return;
            const items = Array.isArray(res?.data) ? res.data : [];
            setData((d) => ({ items: page > 1 ? [...d.items, ...items] : items, total: res?.pagination?.total ?? items.length, page, status: 'ready' }));
        } catch {
            if (n === ask.current) setData((d) => ({ ...d, status: 'error' }));
        }
    }, [filters.facet, filters.status, filters.priority, filters.page, query]);
    useEffect(() => { load(1); }, [load]);

    const who = (item) => item.user?.profile?.name || item.user?.email || t('lks.feedback.someone');
    const shown = useMemo(() => sortRows(data.items.filter((item) => seg === 'all' || item.status !== 'NEW'), filters.sort, (item) => item.message),
        [data.items, seg, filters.sort]);
    const replace = (updated) => setData((d) => ({ ...d, items: d.items.map((item) => (item.id === updated.id ? updated : item)) }));
    const open = data.items.find((item) => item.id === openId);
    const title = t('lks.pages.feedback');
    const chosen = [filters.facet && t('lks.feedback.types.' + filters.facet), filters.status && t('lks.feedback.status.' + filters.status),
        filters.priority && t('lks.feedback.priority.' + filters.priority), filters.page && t('feedback.pages.' + filters.page, filters.page)];

    return <>
        <StaffQueue title={title}
            filter={{ label: filterLabel(t, title, chosen), active: chosen.some(Boolean) || !!filters.sort, expanded: picking, onClick: () => setPicking(true) }}
            search={search} onSearch={setSearch} searchLabel={t('lks.feedback.search')}
            seg={{ items: [['all', t('lks.queue.all')], ['reviewed', t('lks.queue.reviewed')]], value: seg, onChange: setSeg }}
            section={t('lks.feedback.records')} icon={MessageSquare} state={data.status} onRetry={() => load(1)}
            rows={shown.map((item) => ({
                id: item.id, title: item.message, className: 'lks-clamp',
                meta: [who(item), t('lks.feedback.types.' + item.type, item.type)].join(' · '),
                tag: t('lks.feedback.status.' + item.status, item.status), tone: OPEN.includes(item.status) ? 'warm' : 'good',
                onClick: () => setOpenId(item.id),
            }))}
            empty={seg === 'all' && !search && !chosen.some(Boolean) ? { icon: MessageSquare, title: t('lks.feedback.none'), hint: t('lks.feedback.noneHint') } : undefined}
            more={data.items.length < data.total && <MoreButton busy={data.status === 'loading'} onClick={() => load(data.page + 1)} />} />
        {picking && <BrowseFilterSheet value={filters} places={null}
            facet={{ label: t('lks.feedback.type'), options: ['FEATURE', 'BUG', 'GENERAL'].map((k) => [k, t('lks.feedback.types.' + k)]) }}
            facets={[
                { key: 'status', label: t('lks.queue.status'), options: STATUSES.map((s) => [s, t('lks.feedback.status.' + s)]) },
                { key: 'priority', label: t('lks.feedback.priorityLabel'), options: PRIORITIES.map((p) => [p, t('lks.feedback.priority.' + p)]) },
                { key: 'page', label: t('lks.feedback.page'), options: FEEDBACK_PAGES.map((p) => [p.id, t('feedback.pages.' + p.id, p.id)]) },
            ]}
            sorts={nameSorts(t, t('lks.queue.sortNewest'))}
            onApply={(next) => { setFilters(next); setPicking(false); }} onClose={() => setPicking(false)} />}
        {open && <FeedbackSheet item={open} who={who(open)} onClose={() => setOpenId(null)} onChanged={replace}
            onDeleted={() => { setOpenId(null); load(1); }} />}
    </>;
}

/** One piece of feedback: what they said and where, then where it stands. */
function FeedbackSheet({ item, who, onClose, onChanged, onDeleted }) {
    const { t } = useTranslation();
    const [note, setNote] = useState(item.adminNote || '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [shotGone, setShotGone] = useState(false);
    const Icon = TYPES[item.type] || MessageSquare;
    const device = item.device || {};
    const deviceLine = [
        PLATFORMS[device.platform] && t('lks.feedback.platforms.' + device.platform),
        device.appVersion && `v${device.appVersion}${device.build ? ` (${device.build})` : ''}`,
        device.screen,
        device.path && t('lks.feedback.from', { path: device.path }),
    ].filter(Boolean).join(' · ');

    async function update(changes) {
        setBusy(true);
        setError('');
        try {
            onChanged(await adminApi.updateFeedback(item.id, changes));
        } catch {
            setError(t('lks.queue.failedAction'));
        } finally {
            setBusy(false);
        }
    }
    async function remove() {
        if (!window.confirm(t('lks.feedback.confirmDelete'))) return;
        setBusy(true);
        try {
            await adminApi.deleteFeedback(item.id);
            onDeleted();
        } catch {
            setError(t('lks.queue.failedAction'));
            setBusy(false);
        }
    }
    const shot = item.screenshotUrl ? getAssetUrl(item.screenshotUrl) : '';

    return <BottomSheet title={t('lks.feedback.sheet')} onClose={onClose} className="lks-sheet">
        <Row icon={Icon} tone="rose" title={t('lks.feedback.types.' + item.type, item.type)} meta={[who, ago(item.createdAt, t)].join(' · ')} className="lks-subject" />
        <Tag tone={OPEN.includes(item.status) ? 'warm' : 'good'}>{t('lks.feedback.status.' + item.status, item.status)}</Tag>
        <p className="lks-quote lks-message">{item.message}</p>
        {item.page && <Point icon={MapPin}>{t('feedback.pages.' + item.page, item.page)}</Point>}
        {deviceLine && <Point icon={Smartphone}>{deviceLine}</Point>}
        {shot && (shotGone
            ? <StaffError onRetry={onDeleted}>{t('lks.feedback.shotExpired')}</StaffError>
            : <button type="button" className="lks-shot" onClick={() => openExternal(shot)} aria-label={t('lks.feedback.shotOpen')}>
                <img src={shot} alt={t('lks.feedback.shotAlt')} loading="lazy" onError={() => setShotGone(true)} />
            </button>)}
        {item.resolvedAt && <StaffNote>{t('lks.feedback.resolved', { when: ago(item.resolvedAt, t) })}</StaffNote>}
        {error && <StaffError>{error}</StaffError>}
        <Field label={t('lks.feedback.statusLabel')}>
            <select value={item.status} disabled={busy} onChange={(e) => update({ status: e.target.value })}>
                {STATUSES.map((s) => <option key={s} value={s}>{t('lks.feedback.status.' + s)}</option>)}
            </select>
        </Field>
        <Field label={t('lks.feedback.priorityLabel')}>
            <select value={item.priority} disabled={busy} onChange={(e) => update({ priority: e.target.value })}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{t('lks.feedback.priority.' + p)}</option>)}
            </select>
        </Field>
        <Field label={t('lks.feedback.note')} hint={t('lks.feedback.noteHint')} as="textarea" rows={3} maxLength={2000} value={note}
            disabled={busy} onChange={(e) => setNote(e.target.value)} />
        {note !== (item.adminNote || '') && <Btn variant="secondary" block disabled={busy} onClick={() => update({ adminNote: note })}>{t('lks.feedback.saveNote')}</Btn>}
        {item.status === 'NEW' && <Btn block icon={Check} disabled={busy} onClick={() => update({ status: 'IN_REVIEW' })}>{t('lks.queue.markReviewed')}</Btn>}
        <button type="button" className="lk-textlink lks-quiet" disabled={busy} onClick={remove}>
            <Trash2 strokeWidth={STROKE} aria-hidden="true" />{t('lks.feedback.delete')}</button>
    </BottomSheet>;
}
