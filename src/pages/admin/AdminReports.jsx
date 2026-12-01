import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nip19 } from 'nostr-tools';
import {
    ArrowUpRight, Building2, Calendar, Check, CircleUser, ExternalLink, Flag, GraduationCap, Image, Lightbulb,
    MessageSquare, RotateCcw, ShoppingBag, Star, Trash2, Users, UserX, X,
} from 'lucide-react';
import { adminApi, albumsApi, communityApi, eventsApi, projectsApi, talentApi } from '../../services/api';
import { nostrService } from '../../services/nostrService';
import { nostrSigner } from '../../services/nostrSigner';
import { useAuth } from '../../context/AuthContext';
import { openExternal } from '../../utils/openExternal';
import { parseNoteContent } from '../../utils/noteUtils';
import { safeHref } from '../../utils/safeUrl';
import { Btn, Field, Row, SectionHead, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { BrowseFilterSheet } from '../directory/listingParts';
import { MoreButton, StaffError, StaffNote, StaffQueue, ago, filterLabel, matches, sortRows } from './staffParts';

// What was reported, by kind: its icon in the sheet.
const KIND_ICONS = {
    user: CircleUser, listing: Building2, endorsement: Star, event: Calendar, note: MessageSquare, album: Image, photo: Image,
    talent: Users, opportunity: Lightbulb, course: GraduationCap, marketplace: ShoppingBag, group: Users, channel_message: MessageSquare,
};
const STATUSES = ['OPEN', 'ACTIONED', 'DISMISSED'];
const PAGE = 50;

// The terms promise a review within 24 hours (§6): say when that's close.
const HOURS_WARN = 18;
const hoursSince = (d) => (Date.now() - new Date(d).getTime()) / 3_600_000;

// A reported Feed post is read here, from BIES's relay: public Nostr viewers
// (njump.me) can't read that relay, it's members only.
const isNoteId = (id) => typeof id === 'string' && /^[0-9a-f]{64}$/i.test(id);
const NOTE_WAIT_MS = 8000;

// The relay asks who's reading (NIP-42); never with a signer that needs a tap
// (Amber), as nostrService's handleRelayAuth.
const relayAuth = async (evt) => {
    if (!nostrSigner.canSignSilently) return undefined;
    try { return await nostrSigner.signEvent(evt); } catch { return undefined; }
};

/**
 * The post from BIES's relay: the event, or null when the relay says it
 * hasn't got it (removed already). Rejects when the relay doesn't answer
 * within 8 s, or the connection or its sign-in fails.
 */
function fetchReportedNote(id) {
    return new Promise((resolve, reject) => {
        let done = false;
        let sub = null;
        const finish = (settle) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            sub?.close();
            settle();
        };
        const timer = setTimeout(() => finish(() => reject(new Error('no answer'))), NOTE_WAIT_MS);
        sub = nostrService.pool.subscribeMany([nostrService.biesRelay], { ids: [id], limit: 1 }, {
            onevent: (event) => {
                if (event.id === id && event.kind === 1) finish(() => resolve(event));
            },
            // A connection that fails is "end of stored events" and then a
            // close, at once: the close says which.
            oneose: () => queueMicrotask(() => finish(() => resolve(null))),
            onclose: () => finish(() => reject(new Error('closed'))),
            onauth: relayAuth,
            // The pool's own "no answer" comes after ours.
            maxWait: NOTE_WAIT_MS + 2000,
        });
        if (done) sub.close();
    });
}

/** Its photos and videos: links in its text, and its imeta tags. */
function mediaOf(event) {
    const { images, otherMedia } = parseNoteContent(event.content);
    const tagged = (event.tags || [])
        .filter((tag) => tag[0] === 'imeta')
        .flatMap((tag) => tag.slice(1).filter((part) => typeof part === 'string' && part.startsWith('url ')).map((part) => part.slice(4).trim()));
    return [...new Set([...images, ...otherMedia.map((m) => m.url), ...tagged])].filter((url) => safeHref(url));
}

/**
 * A reported Feed post, opened in its report: who wrote it, when, its text
 * (as text, never as HTML) and links to its photos (not shown here).
 */
function ReportedNote({ report }) {
    const { t } = useTranslation();
    const [state, setState] = useState({ status: 'loading', event: null });
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let cancelled = false;
        setState({ status: 'loading', event: null });
        fetchReportedNote(report.targetId)
            .then((event) => { if (!cancelled) setState({ status: event ? 'found' : 'missing', event }); })
            .catch(() => { if (!cancelled) setState({ status: 'noAnswer', event: null }); });
        return () => { cancelled = true; };
    }, [report.targetId, attempt]);

    if (state.status === 'loading') return <StaffNote role="status">{t('lks.reports.postLoading')}</StaffNote>;
    if (state.status === 'missing') return <StaffNote role="status">{t('lks.reports.postMissing')}</StaffNote>;
    if (state.status === 'noAnswer') return <StaffError onRetry={() => setAttempt((n) => n + 1)}>{t('lks.reports.postNoAnswer')}</StaffError>;
    const { event } = state;
    const member = report.targetUser && report.targetUser.nostrPubkey === event.pubkey ? report.targetUser : null;
    const author = member ? (member.name || t('lks.reports.aMember')) : report.targetUser?.deleted ? t('lks.reports.deletedAccount') : t('lks.reports.notMember');
    let npub = '';
    try { npub = `${nip19.npubEncode(event.pubkey).slice(0, 16)}…`; } catch { /* not a key */ }
    const text = parseNoteContent(event.content).text;
    const media = mediaOf(event);
    return <div className="lk-box lks-box lks-post">
        <p className="lk-meta">{[author, npub, new Date(event.created_at * 1000).toLocaleString()].filter(Boolean).join(' · ')}</p>
        <p>{text || t('lks.reports.noText')}</p>
        {media.length > 0 && <ul>{media.map((url) => <li key={url}>
            <a href={safeHref(url)} target="_blank" rel="noopener noreferrer" onClick={(e) => { e.preventDefault(); openExternal(url); }}>
                {url} <ExternalLink size={12} strokeWidth={STROKE} aria-hidden="true" /></a>
        </li>)}</ul>}
    </div>;
}

/**
 * Staff → Member reports (server/src/services/moderation.service.ts), as the
 * design study's staff queue: open reports first, each with its reason and
 * age. A report's sheet is where staff look, act (remove what was reported,
 * suspend the member) and close it with a note on what they did.
 */
export default function AdminReports() {
    const { t, i18n } = useTranslation();
    const { isAdmin } = useAuth();
    const [seg, setSeg] = useState('all');
    const [search, setSearch] = useState('');
    const [filters, setFilters] = useState({ place: '', facet: '', sort: '' });
    const [picking, setPicking] = useState(false);
    const [data, setData] = useState({ reports: [], total: 0, page: 0, status: 'loading' });
    const [openId, setOpenId] = useState(null);
    const ask = useRef(0);

    const load = useCallback(async (page = 1) => {
        const n = ++ask.current;
        setData((d) => ({ ...d, status: 'loading' }));
        try {
            const res = await adminApi.reports({ ...(filters.facet && { status: filters.facet }), page, limit: PAGE });
            if (n !== ask.current) return;
            const reports = res.reports || [];
            setData((d) => ({ reports: page > 1 ? [...d.reports, ...reports] : reports, total: res.total ?? reports.length, page, status: 'ready' }));
        } catch {
            if (n === ask.current) setData((d) => ({ ...d, status: 'error' }));
        }
    }, [filters.facet]);
    useEffect(() => { load(1); }, [load]);

    const kind = (r) => t('lks.reports.kinds.' + r.targetType, { defaultValue: t('lks.reports.kinds.other') });
    const reason = (r) => t('moderation.reasons.' + r.reason, { defaultValue: r.reasonLabel || r.reason });
    const tagOf = (r) => {
        if (r.status !== 'OPEN') return [t('lks.reports.status.' + r.status), 'good'];
        const hours = hoursSince(r.createdAt);
        return [t(hours >= 24 ? 'lks.reports.overdue' : hours >= HOURS_WARN ? 'lks.reports.dueSoon' : 'lks.reports.status.OPEN'), 'warm'];
    };
    const shown = useMemo(() => {
        const rows = data.reports.filter((r) => (seg === 'all' || r.status !== 'OPEN')
            && matches(search, r.target, r.reasonLabel, reason(r), kind(r), r.details, r.reporter?.name, r.targetUser?.name));
        // Open ones first (the 24-hour promise), newest first within each.
        const usual = [...rows].sort((a, b) => (a.status === 'OPEN' ? 0 : 1) - (b.status === 'OPEN' ? 0 : 1));
        return filters.sort ? sortRows(rows, filters.sort, (r) => r.target) : usual;
    }, [data.reports, seg, search, filters.sort, t]);
    const open = data.reports.find((r) => r.id === openId);
    const title = t('lks.pages.reports');
    const chosen = [filters.facet && t('lks.reports.status.' + filters.facet)];

    return <>
        <StaffQueue title={title}
            filter={{ label: filterLabel(t, title, chosen), active: !!filters.facet || !!filters.sort, expanded: picking, onClick: () => setPicking(true) }}
            search={search} onSearch={setSearch} searchLabel={t('lks.reports.search')}
            seg={{ items: [['all', t('lks.queue.all')], ['reviewed', t('lks.queue.reviewed')]], value: seg, onChange: setSeg }}
            section={t('lks.reports.records')} icon={Flag} state={data.status} onRetry={() => load(1)}
            rows={shown.map((r) => {
                const [tag, tone] = tagOf(r);
                return { id: r.id, title: r.target, meta: [reason(r), ago(r.createdAt, t)].join(' · '), tag, tone, onClick: () => setOpenId(r.id) };
            })}
            empty={seg === 'all' && !search && !filters.facet ? { icon: Flag, title: t('lks.reports.none'), hint: t('lks.reports.noneHint') } : undefined}
            more={data.reports.length < data.total && <MoreButton busy={data.status === 'loading'} onClick={() => load(data.page + 1)} />}>
            {!isAdmin && <StaffNote>{t('lks.reports.suspendNeedsAdmin')}</StaffNote>}
        </StaffQueue>
        {picking && <BrowseFilterSheet value={filters} places={null}
            facet={{ label: t('lks.queue.status'), options: STATUSES.map((s) => [s, t('lks.reports.status.' + s)]) }}
            sorts={[['', t('lks.reports.openFirst')], ['name', t('lks.queue.sortName')], ['reverseName', t('lks.queue.sortReverse')]]}
            onApply={(next) => { setFilters(next); setPicking(false); }} onClose={() => setPicking(false)} />}
        {open && <ReportSheet report={open} lang={i18n.language} kind={kind(open)} reason={reason(open)} tag={tagOf(open)}
            onClose={() => setOpenId(null)} onChanged={() => load(1)} />}
    </>;
}

/** One report: what and why, then what staff do about it. */
function ReportSheet({ report: r, kind, reason, tag, onClose, onChanged }) {
    const { t } = useTranslation();
    const { isAdmin } = useAuth();
    const [note, setNote] = useState(r.resolution || '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    // Taking down what was reported, by kind (deleting an event is for admins, as on its page).
    const REMOVE = {
        channel_message: (x) => {
            const channel = new URL(x.link, window.location.origin).searchParams.get('channel');
            return communityApi.write('moderation/' + encodeURIComponent(channel) + '/' + encodeURIComponent(x.targetId), { action: 'remove' });
        },
        listing: (x) => adminApi.deleteDirectoryListing(x.targetId),
        endorsement: (x) => adminApi.deleteEndorsement(x.targetId),
        // From the BIES relay; copies on other Nostr relays are out of reach.
        note: (x) => adminApi.removeReportedNote(x.id),
        ...(isAdmin ? { event: (x) => eventsApi.delete(x.targetId) } : {}),
        album: (x) => albumsApi.delete(x.targetId),
        // The report's link is the photo's album (/albums/:id).
        photo: (x) => albumsApi.deletePhoto(x.link.split('/').pop(), x.targetId),
        talent: (x) => talentApi.delete(x.targetId),
        opportunity: (x) => projectsApi.delete(x.targetId),
    };
    const removable = REMOVE[r.targetType] && (r.targetType === 'note' || r.link?.startsWith('/'));
    const canSuspend = isAdmin && r.targetUser && !r.targetUser.isBanned && !r.targetUser.deleted;
    const isNote = r.targetType === 'note' && isNoteId(r.targetId);
    const Icon = KIND_ICONS[r.targetType] || Flag;

    async function run(action) {
        setBusy(true);
        setError('');
        try {
            await action();
            await onChanged();
            onClose();
        } catch (err) {
            setError(err?.message || t('lks.queue.failedAction'));
            setBusy(false);
        }
    }
    const resolve = (status, fallback = '') => adminApi.resolveReport(r.id, { status, resolution: note.trim() || fallback });
    const removeIt = () => window.confirm(t('lks.reports.confirmRemove.' + r.targetType)) && run(async () => {
        await REMOVE[r.targetType](r);
        await resolve('ACTIONED', t('lks.reports.removedNote.' + r.targetType));
    });
    const suspend = () => window.confirm(t('lks.reports.confirmSuspend', { name: r.targetUser.name || t('lks.reports.aMember') })) && run(async () => {
        await adminApi.banUser(r.targetUser.id, true);
        await resolve('ACTIONED', t('lks.reports.suspendedNote'));
    });
    const view = () => (r.link.startsWith('/') ? undefined : openExternal(r.link));
    const people = [
        t('lks.reports.by', { name: r.reporter ? (r.reporter.name || t('lks.reports.aMember')) : t('lks.reports.deletedAccount') }),
        r.targetUser ? t('lks.reports.about', { name: r.targetUser.name || t('lks.reports.aMember') })
            + (r.targetUser.isBanned ? ' (' + t('lks.reports.suspended') + ')' : r.targetUser.deleted ? ' (' + t('lks.reports.deleted') + ')' : '')
            : r.targetType === 'note' ? t('lks.reports.notMember') : '',
        new Date(r.createdAt).toLocaleString(),
    ].filter(Boolean);

    return <BottomSheet title={t('lks.reports.sheet')} onClose={onClose} className="lks-sheet">
        <Row icon={Icon} tone="rose" title={r.target} meta={kind} className="lks-subject" />
        <Tag tone={tag[1]}>{tag[0]}</Tag>
        <SectionHead title={t('lks.reports.reason')} />
        <p>{reason}</p>
        {r.details && <><SectionHead title={t('lks.reports.details')} /><p className="lks-quote">{r.details}</p></>}
        <StaffNote>{people.join(' · ')}</StaffNote>
        {r.handledBy && <StaffNote>{t('lks.reports.handled', { name: r.handledBy.name || t('lks.reports.aModerator') })}{r.resolution ? ': ' + r.resolution : ''}</StaffNote>}
        {isNote && <ReportedNote report={r} />}
        {!isNote && r.link && <Btn variant="secondary" block icon={ArrowUpRight} to={r.link.startsWith('/') ? r.link : undefined}
            onClick={r.link.startsWith('/') ? onClose : view}>{t('lks.reports.view.' + r.targetType, { defaultValue: t('lks.reports.view.other') })}</Btn>}
        {error && <StaffError>{error}</StaffError>}
        {r.status === 'OPEN' ? <>
            <Field label={t('lks.reports.note')} as="textarea" rows={2} maxLength={2000} value={note} disabled={busy}
                placeholder={t('lks.reports.notePlaceholder')} onChange={(e) => setNote(e.target.value)} />
            <Btn block icon={Check} disabled={busy} onClick={() => run(() => resolve('ACTIONED'))}>{t('lks.reports.markReviewed')}</Btn>
            <Btn variant="secondary" block icon={X} disabled={busy} onClick={() => run(() => resolve('DISMISSED'))}>{t('lks.reports.dismiss')}</Btn>
            {removable && <Btn variant="danger" block icon={Trash2} disabled={busy} onClick={removeIt}>{t('lks.reports.remove.' + r.targetType)}</Btn>}
            {canSuspend && <Btn variant="danger" block icon={UserX} disabled={busy} onClick={suspend}>{t('lks.reports.suspend')}</Btn>}
        </> : <Btn variant="secondary" block icon={RotateCcw} disabled={busy} onClick={() => run(() => resolve('OPEN', r.resolution || ''))}>{t('lks.reports.reopen')}</Btn>}
        {!isAdmin && r.targetUser && <StaffNote>{t('lks.reports.suspendNeedsAdmin')}</StaffNote>}
    </BottomSheet>;
}
