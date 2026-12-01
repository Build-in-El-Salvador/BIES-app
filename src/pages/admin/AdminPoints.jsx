import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Award, Check, Plus, RefreshCw, Search, Trophy, X } from 'lucide-react';
import { adminApi, pointsApi } from '../../services/api';
import { Btn, Field, GroupBox, Row, SearchField, SectionHead, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { BrowseFilterSheet, MemberAvatar } from '../directory/listingParts';
import {
    MoreButton, SheetPart, StaffError, StaffNote, StaffQueue, dayLabel, filterLabel, fullDate, matches, nameSorts, pageOf, sortRows,
    useDebounced, usePaged,
} from './staffParts';

const REASONS = ['POST', 'REPLY', 'REACTION_GIVEN', 'REACTION_RECEIVED', 'QUALITY_BONUS', 'ADMIN_ADJUST'];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const signed = (n) => (n > 0 ? '+' + n : String(n));

/**
 * Staff → Points ledger, as the design study's staff queue: every award and
 * adjustment, newest first. Adjusting a member's points and badges, and
 * rebuilding every score from the ledger, are under Points tools.
 */
export default function AdminPoints() {
    const { t, i18n } = useTranslation();
    const [seg, setSeg] = useState('all');
    const [search, setSearch] = useState('');
    const [filters, setFilters] = useState({ place: '', facet: '', sort: '' });
    const [picking, setPicking] = useState(false);
    const [openId, setOpenId] = useState(null);
    const [member, setMember] = useState(null); // the member whose points are open: { id, nostrPubkey, profile } or {} to find one
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState(null);
    const list = usePaged((page) => adminApi.listPointEvents({ page, limit: 50, ...(filters.facet && { reason: filters.facet }) }).then(pageOf), [filters.facet]);

    const name = (e) => e.user?.profile?.name || t('lks.points.someone');
    const reason = (e) => (e.reason === 'ADMIN_ADJUST' && e.meta?.reason) || t('lks.points.reasons.' + e.reason, e.reason);
    const shown = useMemo(() => sortRows(list.items.filter((e) => (seg === 'all' || e.reason === 'ADMIN_ADJUST')
        && matches(search, reason(e), name(e), e.reason)), filters.sort, reason), [list.items, seg, search, filters.sort, t]);
    const open = list.items.find((e) => e.id === openId);
    const title = t('lks.pages.points');
    const chosen = [filters.facet && t('lks.points.reasons.' + filters.facet)];

    async function recompute() {
        if (!window.confirm(t('lks.points.confirmRecompute'))) return;
        setBusy(true);
        setNotice(null);
        try {
            await adminApi.recomputePoints();
            setNotice({ ok: true, text: t('lks.points.recomputed') });
            list.load(1);
        } catch (err) {
            setNotice({ ok: false, text: err?.data?.error || t('lks.queue.failedAction') });
        } finally {
            setBusy(false);
        }
    }

    return <>
        <StaffQueue title={title}
            filter={{ label: filterLabel(t, title, chosen), active: !!filters.facet || !!filters.sort, expanded: picking, onClick: () => setPicking(true) }}
            search={search} onSearch={setSearch} searchLabel={t('lks.points.search')}
            seg={{ items: [['all', t('lks.queue.all')], ['adjusted', t('lks.points.adjustments')]], value: seg, onChange: setSeg }}
            section={t('lks.points.records')} icon={Award} state={list.status} onRetry={() => list.load(1)}
            rows={shown.map((e) => ({
                id: e.id, title: reason(e), meta: [name(e), t('lks.points.amount', { count: e.points, signed: signed(e.points) })].join(' · '),
                tag: t(e.points < 0 ? 'lks.points.takenAway' : 'lks.points.awarded'), tone: e.points < 0 ? 'warm' : 'good', onClick: () => setOpenId(e.id),
            }))}
            more={list.items.length < list.total && <MoreButton busy={list.status === 'loading'} onClick={() => list.load(list.page + 1)} />}>
            <SectionHead title={t('lks.points.tools')} />
            {notice && (notice.ok ? <StaffNote role="status">{notice.text}</StaffNote> : <StaffError>{notice.text}</StaffError>)}
            <div className="lk-list lks-links">
                <Row icon={Plus} tone="rose" title={t('lks.points.adjust')} onClick={() => setMember({})} aria-haspopup="dialog" />
                <Row icon={RefreshCw} tone="rose" title={busy ? t('lks.points.recomputing') : t('lks.points.recompute')}
                    meta={t('lks.points.recomputeHint')} onClick={busy ? undefined : recompute} />
            </div>
        </StaffQueue>
        {picking && <BrowseFilterSheet value={filters} places={null}
            facet={{ label: t('lks.points.reason'), options: REASONS.map((r) => [r, t('lks.points.reasons.' + r)]) }}
            sorts={nameSorts(t, t('lks.queue.sortNewest'))}
            onApply={(next) => { setFilters(next); setPicking(false); }} onClose={() => setPicking(false)} />}
        {open && !member && <BottomSheet title={reason(open)} onClose={() => setOpenId(null)} className="lks-sheet">
            <Row lead={<MemberAvatar person={open.user} />} title={name(open)} meta={fullDate(open.createdAt, i18n.language)} className="lks-subject" />
            <Tag tone={open.points < 0 ? 'warm' : 'good'}>{t('lks.points.amount', { count: open.points, signed: signed(open.points) })}</Tag>
            <StaffNote>{[t('lks.points.reasons.' + open.reason, open.reason), open.month && t('lks.points.forMonth', { month: open.month })].filter(Boolean).join(' · ')}</StaffNote>
            {open.meta && Object.keys(open.meta).length > 0 && <SheetPart title={t('lks.points.details')}><pre>{JSON.stringify(open.meta, null, 2)}</pre></SheetPart>}
            <Btn block icon={Plus} onClick={() => setMember({ id: open.userId, nostrPubkey: open.user?.nostrPubkey, profile: open.user?.profile })}>
                {t('lks.points.adjustThem', { name: name(open) })}</Btn>
            <Btn variant="secondary" block icon={Trophy} to="/leaderboard">{t('lks.points.leaderboard')}</Btn>
        </BottomSheet>}
        {member && <MemberPoints member={member.id ? member : null} onClose={() => { setMember(null); setOpenId(null); }} onChanged={() => list.load(1)} />}
    </>;
}

/** A member's points and badges: find them, then adjust, grant or take back. */
function MemberPoints({ member: given, onClose, onChanged }) {
    const { t } = useTranslation();
    const [member, setMember] = useState(given);
    const [search, setSearch] = useState('');
    const query = useDebounced(search.trim());
    const people = usePaged((page) => (query ? adminApi.users({ search: query, page, limit: 10 }).then(pageOf) : Promise.resolve({ items: [], total: 0 })), [query]);
    const [score, setScore] = useState(null);
    const [catalog, setCatalog] = useState([]);
    const [amount, setAmount] = useState('');
    const [note, setNote] = useState('');
    const [badge, setBadge] = useState('');
    const [month, setMonth] = useState('');
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState(null);
    const badgeName = (id) => t(`points.badges.${id}.name`, id);

    const fetchScore = useCallback(async () => {
        if (!member?.nostrPubkey) { setScore(null); return; }
        try { setScore(await pointsApi.user(member.nostrPubkey)); } catch { setScore(null); }
    }, [member]);
    useEffect(() => { fetchScore(); }, [fetchScore]);
    useEffect(() => { pointsApi.badges().then((res) => setCatalog(Array.isArray(res?.badges) ? res.badges : [])).catch(() => setCatalog([])); }, []);

    async function run(action, done) {
        setBusy(true);
        setNotice(null);
        try {
            const result = await action();
            setNotice({ ok: true, text: done(result) });
            await fetchScore();
            onChanged();
        } catch (err) {
            setNotice({ ok: false, text: err?.data?.error || t('lks.queue.failedAction') });
        } finally {
            setBusy(false);
        }
    }
    function adjust(e) {
        e.preventDefault();
        const points = parseInt(amount, 10);
        if (!Number.isInteger(points) || points === 0 || points < -1000 || points > 1000) { setNotice({ ok: false, text: t('lks.points.badAmount') }); return; }
        if (!note.trim()) { setNotice({ ok: false, text: t('lks.points.needNote') }); return; }
        run(() => adminApi.adjustPoints({ userId: member.id, points, reason: note.trim() }), (updated) => {
            setAmount('');
            setNote('');
            return t('lks.points.adjusted', { points: signed(points), lifetime: updated?.lifetimePoints ?? '?', monthly: updated?.monthlyPoints ?? '?' });
        });
    }
    function grant() {
        if (month.trim() && !MONTH.test(month.trim())) { setNotice({ ok: false, text: t('lks.points.badMonth') }); return; }
        run(() => adminApi.grantBadge({ userId: member.id, badgeId: badge, ...(month.trim() ? { month: month.trim() } : {}) }), () => {
            const text = t('lks.points.granted', { badge: badgeName(badge) });
            setBadge('');
            setMonth('');
            return text;
        });
    }
    const revoke = (id) => window.confirm(t('lks.points.confirmRevoke', { badge: badgeName(id), name: member.profile?.name || t('lks.points.someone') }))
        && run(() => adminApi.revokeBadge(member.id, id), () => t('lks.points.revoked', { badge: badgeName(id) }));
    const permanent = new Set((score?.badges || []).filter((b) => !b.month).map((b) => b.badgeId));

    return <BottomSheet title={member ? (member.profile?.name || t('lks.points.someone')) : t('lks.points.adjust')} onClose={onClose} className="lks-sheet">
        {!member ? <>
            <SearchField value={search} onChange={setSearch} placeholder={t('lks.points.find')} autoFocus />
            {people.items.length > 0 && <GroupBox>{people.items.map((u) => <Row key={u.id} lead={<MemberAvatar person={u} />}
                title={u.profile?.name || u.email || t('lks.points.someone')} meta={u.email} onClick={() => setMember(u)} />)}</GroupBox>}
            {query && people.status === 'ready' && !people.items.length && <StaffNote>{t('lks.points.nobody')}</StaffNote>}
        </> : <>
            {score ? <div className="lks-stats lks-stats-sheet">
                <div className="lks-stat"><strong>{score.lifetimePoints}</strong>{t('lks.points.lifetime')}</div>
                <div className="lks-stat"><strong>{score.monthlyPoints}</strong>{t('lks.points.monthly')}</div>
                <div className="lks-stat"><strong>{'L' + score.level}</strong>{score.titleKey ? t(score.titleKey) : t('lks.points.level')}</div>
            </div> : <StaffNote>{member.nostrPubkey ? t('lks.queue.loading') : t('lks.points.noScore')}</StaffNote>}
            {score && <StaffNote>{t('lks.points.activity', { streak: score.streakDays, posts: score.postCount, replies: score.replyCount, given: score.reactionsGiven, received: score.reactionsReceived })}</StaffNote>}
            {notice && (notice.ok ? <StaffNote role="status">{notice.text}</StaffNote> : <StaffError>{notice.text}</StaffError>)}
            <form onSubmit={adjust}>
                <Field label={t('lks.points.points')} hint={t('lks.points.pointsHint')} type="number" inputMode="numeric" min={-1000} max={1000} step={1}
                    value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value)} />
                <Field label={t('lks.points.note')} hint={t('lks.points.noteHint')} maxLength={200} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
                <Btn type="submit" block icon={Check} disabled={busy}>{t('lks.points.apply')}</Btn>
            </form>
            <SectionHead title={t('lks.points.badges')} />
            {(score?.badges || []).length ? <div className="lk-chips">{score.badges.map((b) => <span key={b.badgeId + '-' + (b.month || 'p')} className="lk-tag lks-badge">
                <img src={`/badges/${b.badgeId}.png`} alt="" width="16" height="16" />{badgeName(b.badgeId)}{b.month && <small>{b.month}</small>}
                {!b.month && <button type="button" onClick={() => revoke(b.badgeId)} disabled={busy} aria-label={t('lks.points.revoke', { badge: badgeName(b.badgeId) })}>
                    <X strokeWidth={STROKE} aria-hidden="true" /></button>}
            </span>)}</div> : <StaffNote>{t('lks.points.noBadges')}</StaffNote>}
            <Field label={t('lks.points.grant')}>
                <select value={badge} disabled={busy} onChange={(e) => setBadge(e.target.value)}>
                    <option value="">{t('lks.points.chooseBadge')}</option>
                    {catalog.filter((b) => !permanent.has(b.id)).map((b) => <option key={b.id} value={b.id}>{badgeName(b.id)}</option>)}
                </select>
            </Field>
            <Field label={t('lks.points.month')} hint={t('lks.points.monthHint')} placeholder="2026-12" maxLength={7} value={month} disabled={busy}
                onChange={(e) => setMonth(e.target.value)} />
            <Btn variant="secondary" block icon={Award} disabled={busy || !badge} onClick={grant}>{t('lks.points.grantIt')}</Btn>
            {!given && <button type="button" className="lk-textlink lks-more" onClick={() => { setMember(null); setScore(null); setNotice(null); }}>
                <Search strokeWidth={STROKE} aria-hidden="true" />{t('lks.points.another')}</button>}
        </>}
    </BottomSheet>;
}
