import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ClipboardList, Clock, FileText, Hash } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Row } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { BrowseFilterSheet } from '../directory/listingParts';
import { MoreButton, Point, SheetPart, StaffQueue, dayLabel, filterLabel, fullDate, matches, nameSorts, sortRows } from './staffParts';

const PAGE = 50;
// What staff do (the rest is members' own: signing in, editing a profile, following).
const STAFF = /^(ADMIN_ACTION|USER_|REPORT_|APP_ACCESS_|ACCOUNTS_SYNCED|PROJECT_HARD_DELETED|PROJECT_OWNERSHIP_|OPPORTUNITY_REMOVED|NOTE_REMOVED|TALENT_REMOVED|DIRECTORY_|COURSE_DELETED|POINTS_|BADGE_|INVITE_|VOUCHER_CREATE|VOUCHER_REVOKE|INVESTOR_REQUEST_|EXPLORER_)/;
// The filter's actions: what staff look for most.
const ACTIONS = ['USER_BANNED', 'USER_UNBANNED', 'USER_ROLE_CHANGED', 'APP_ACCESS_GRANTED', 'USER_TRASHED', 'USER_RESTORED', 'USER_PURGED',
    'ACCOUNTS_SYNCED', 'REPORT_ACTIONED', 'REPORT_DISMISSED', 'OPPORTUNITY_REMOVED', 'DIRECTORY_LISTING_DELETED', 'POINTS_ADJUSTED', 'ADMIN_ACTION',
    'EXPLORER_APPROVE', 'EXPLORER_GROUP_INVITE', 'EXPLORER_DECLINE', 'EXPLORER_AUTO_APPROVE', 'EXPLORER_SETTINGS'];

/** "USER_ROLE_CHANGED" in words: its own string, or the code as a sentence. */
export function actionName(t, action = '') {
    const words = action.toLowerCase().replace(/_/g, ' ');
    return t('lks.audit.actions.' + action, { defaultValue: words.charAt(0).toUpperCase() + words.slice(1) });
}

/**
 * Staff → Audit log, as the design study's staff queue: each entry says what
 * happened, who did it and when. Its sheet has the details recorded with it.
 */
export default function AdminAuditLog() {
    const { t, i18n } = useTranslation();
    const [seg, setSeg] = useState('all');
    const [search, setSearch] = useState('');
    const [filters, setFilters] = useState({ place: '', facet: '', sort: '' });
    const [picking, setPicking] = useState(false);
    const [data, setData] = useState({ logs: [], total: 0, page: 0, status: 'loading' });
    const [openId, setOpenId] = useState(null);
    const ask = useRef(0);

    const load = useCallback(async (page = 1) => {
        const n = ++ask.current;
        setData((d) => ({ ...d, status: 'loading' }));
        try {
            const res = await adminApi.auditLogs({ page, limit: PAGE, ...(filters.facet && { action: filters.facet }) });
            if (n !== ask.current) return;
            const logs = Array.isArray(res?.data) ? res.data : [];
            setData((d) => ({ logs: page > 1 ? [...d.logs, ...logs] : logs, total: res?.pagination?.total ?? logs.length, page, status: 'ready' }));
        } catch {
            if (n === ask.current) setData((d) => ({ ...d, status: 'error' }));
        }
    }, [filters.facet]);
    useEffect(() => { load(1); }, [load]);

    // Buildy schedules calls for Explorer applications on its own: no member did it.
    const actor = (log) => log.user?.profile?.name || log.user?.email
        || (log.action === 'EXPLORER_AUTO_APPROVE' ? t('lks.explorer.who.buildy') : t('lks.audit.someone'));
    const shown = useMemo(() => sortRows(data.logs.filter((log) => (seg === 'all' || STAFF.test(log.action))
        && matches(search, actionName(t, log.action), log.action, actor(log), log.resource)), filters.sort, (log) => actionName(t, log.action)),
    [data.logs, seg, search, filters.sort, t]);
    const open = data.logs.find((log) => log.id === openId);
    const title = t('lks.pages.audit');
    const chosen = [filters.facet && actionName(t, filters.facet)];

    return <>
        <StaffQueue title={title}
            filter={{ label: filterLabel(t, title, chosen), active: !!filters.facet || !!filters.sort, expanded: picking, onClick: () => setPicking(true) }}
            search={search} onSearch={setSearch} searchLabel={t('lks.audit.search')}
            seg={{ items: [['all', t('lks.queue.all')], ['staff', t('lks.audit.staff')]], value: seg, onChange: setSeg }}
            section={t('lks.audit.records')} icon={ClipboardList} state={data.status} onRetry={() => load(1)}
            rows={shown.map((log) => ({
                id: log.id, title: actionName(t, log.action), meta: [actor(log), log.resource].filter(Boolean).join(' · '),
                tag: dayLabel(log.createdAt, t, i18n.language), tone: 'warm', onClick: () => setOpenId(log.id),
            }))}
            more={data.logs.length < data.total && <MoreButton busy={data.status === 'loading'} onClick={() => load(data.page + 1)} />} />
        {picking && <BrowseFilterSheet value={filters} places={null}
            facet={{ label: t('lks.audit.action'), options: ACTIONS.map((a) => [a, actionName(t, a)]) }}
            sorts={nameSorts(t, t('lks.queue.sortNewest'))}
            onApply={(next) => { setFilters(next); setPicking(false); }} onClose={() => setPicking(false)} />}
        {open && <BottomSheet title={actionName(t, open.action)} onClose={() => setOpenId(null)} className="lks-sheet">
            <Row icon={ClipboardList} tone="rose" title={actor(open)} meta={open.user?.email !== actor(open) ? open.user?.email : undefined} className="lks-subject" />
            <Point icon={Clock}>{fullDate(open.createdAt, i18n.language)}</Point>
            {open.resource && <Point icon={FileText}>{open.resource}</Point>}
            <Point icon={Hash}>{open.action}</Point>
            {open.metadata && Object.keys(open.metadata).length > 0 && <SheetPart title={t('lks.audit.details')}>
                <pre>{JSON.stringify(open.metadata, null, 2)}</pre>
            </SheetPart>}
        </BottomSheet>}
    </>;
}
