import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight, BadgeCheck, Ban, KeyRound, RefreshCw, RotateCcw, Search, Trash2, UserX } from 'lucide-react';
import { MEMBER_TEST } from '../../config/featureFlags';
import MembershipDetails from '../../components/MembershipDetails';
import { adminApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { Btn, Empty, Field, GroupBox, PageTitle, Row, SearchField, SectionHead, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { BrowseFilterSheet, MemberAvatar } from '../directory/listingParts';
import { MoreButton, StaffError, StaffNote, dayLabel, filterLabel, nameSorts, sortRows } from './staffParts';

// Addresses sign-up used to hand out: they work but aren't verified (server: services/nip05.ts).
const GIVEN_AT_SIGNUP = /^nostr-[0-9a-f]{8}\d*$/;
// Roles staff can give (Investors are retired); a member keeps one they have.
const ROLES = ['MEMBER', 'BUILDER', 'EVENT_HOST', 'EDUCATOR', 'MOD', 'ADMIN'];
const PAGE = 100;
const shortKey = (pk) => (pk ? `${pk.slice(0, 8)}…${pk.slice(-4)}` : '');
const nameOf = (u) => u?.profile?.name || '';

/**
 * Where a member stands, as the row's tag: suspended; a paid membership;
 * app access without one (admin, moderator or given by an admin); or the
 * membership's state. On the website build (no memberships) only suspended
 * or active.
 */
function standing(u) {
    if (u.isBanned) return ['banned', 'warm'];
    if (!MEMBER_TEST) return ['active', 'good'];
    const status = u.satlantis?.status;
    if (['active', 'free', 'grace', 'organizer'].includes(status)) return [status, 'good'];
    if (u.satlantis?.exception) return [u.satlantis.exception, 'good'];
    return [status || 'unavailable', 'warm'];
}

/**
 * Staff → Member management, as the design study has it: the browse head
 * with its filter, "Find a member" and one box of members, each with their
 * standing. A member's sheet holds what staff do (role, app access,
 * suspend, trash). Deleted accounts and syncing two accounts are below.
 */
export default function AdminUsers() {
    const [params] = useSearchParams();
    return params.get('view') === 'trash' ? <DeletedAccounts /> : <Members />;
}

function useLoader(request, deps) {
    const [state, setState] = useState({ rows: [], total: 0, page: 0, status: 'loading' });
    const ask = useRef(0);
    const load = useCallback(async (page = 1) => {
        const n = ++ask.current;
        setState((s) => ({ ...s, status: 'loading' }));
        try {
            const res = await request(page);
            if (n !== ask.current) return;
            const rows = Array.isArray(res?.data) ? res.data : [];
            setState((s) => ({ rows: page > 1 ? [...s.rows, ...rows] : rows, total: res?.pagination?.total ?? rows.length, page, status: 'ready' }));
        } catch {
            if (n === ask.current) setState((s) => ({ ...s, status: 'error' }));
        }
    }, deps);
    useEffect(() => { load(1); }, [load]);
    return [state, load, setState];
}

function useDebounced(value, ms = 300) {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), ms);
        return () => clearTimeout(timer);
    }, [value, ms]);
    return debounced;
}

function Members() {
    const { t, i18n } = useTranslation();
    const { isAdmin } = useAuth();
    const [search, setSearch] = useState('');
    const query = useDebounced(search.trim());
    const [filters, setFilters] = useState({ place: '', facet: '', role: '', account: '', sort: '' });
    const [picking, setPicking] = useState(false);
    const [openId, setOpenId] = useState(null);
    const [syncing, setSyncing] = useState(false);
    const [{ rows, total, page, status }, load] = useLoader((p) => adminApi.users({
        page: p, limit: PAGE,
        ...(filters.role && { role: filters.role }),
        ...(filters.account && { banned: filters.account === 'banned' ? 'true' : 'false' }),
        ...(query && { search: query }),
    }), [filters.role, filters.account, query]);

    const shown = useMemo(() => sortRows(rows.filter((u) => !filters.facet || standing(u)[0] === filters.facet), filters.sort, nameOf),
        [rows, filters.facet, filters.sort]);
    const standings = [...new Set(rows.map((u) => standing(u)[0]))];
    const roleLabel = (u) => t('lks.users.roles.' + (u.isAdmin ? 'ADMIN' : u.role), u.role);
    const open = rows.find((u) => u.id === openId);
    const chosen = [filters.facet && t('lks.users.tags.' + filters.facet), filters.role && t('lks.users.roles.' + filters.role),
        filters.account && t(filters.account === 'banned' ? 'lks.users.accountSuspended' : 'lks.users.accountActive')];

    return <>
        <PageTitle title={t('lks.pages.users')}
            filter={{ label: filterLabel(t, t('lks.pages.users'), chosen), active: chosen.some(Boolean) || !!filters.sort, expanded: picking, onClick: () => setPicking(true) }} />
        <SearchField value={search} onChange={setSearch} placeholder={t('lks.users.search')} />
        {status === 'error' && !rows.length ? <StaffError onRetry={() => load(1)}>{t('lks.queue.failed')}</StaffError>
            : status === 'loading' && !rows.length ? <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>
                : shown.length ? <GroupBox>
                    {shown.map((u) => {
                        const [tag, tone] = standing(u);
                        // Access an admin gave shows on the tag, or here beside a membership.
                        const meta = [roleLabel(u), MEMBER_TEST && tag !== 'granted' && u.satlantis?.exception === 'granted' && t('lks.users.grantedNote')].filter(Boolean).join(' · ');
                        return <Row key={u.id} lead={<MemberAvatar person={u} />} title={nameOf(u) || t('lks.users.unnamed')} meta={meta}
                            end={<Tag tone={tone}>{t('lks.users.tags.' + tag)}</Tag>} onClick={() => setOpenId(u.id)} aria-haspopup="dialog" />;
                    })}
                </GroupBox>
                    : <Empty icon={Search} title={t('lks.users.noneTitle')}>{t('lks.users.noneHint')}</Empty>}
        {rows.length < total && <MoreButton busy={status === 'loading'} onClick={() => load(page + 1)} />}

        {isAdmin && <>
            <SectionHead title={t('lks.users.tools')} />
            <div className="lk-list lks-links">
                <Row icon={Trash2} tone="rose" title={t('lks.users.trashPage')} to="/admin/users?view=trash" />
                <Row icon={RefreshCw} tone="rose" title={t('lks.users.sync')} onClick={() => setSyncing(true)} aria-haspopup="dialog" />
            </div>
        </>}

        {picking && <BrowseFilterSheet value={filters} places={null}
            facet={MEMBER_TEST ? { label: t('lks.users.membership'), options: standings.map((s) => [s, t('lks.users.tags.' + s)]) } : undefined}
            facets={[
                { key: 'role', label: t('lks.users.role'), options: ['ATTENDEE', 'MEMBER', 'BUILDER', 'EVENT_HOST', 'EDUCATOR', 'MOD'].map((r) => [r, t('lks.users.roles.' + r)]) },
                { key: 'account', label: t('lks.users.account'), options: [['active', t('lks.users.accountActive')], ['banned', t('lks.users.accountSuspended')]] },
            ]}
            sorts={nameSorts(t, t('lks.queue.sortNewest'))}
            onApply={(next) => { setFilters(next); setPicking(false); }} onClose={() => setPicking(false)} />}
        {open && <MemberSheet user={open} lang={i18n.language} onClose={() => setOpenId(null)} onChanged={() => load(1)} />}
        {syncing && <SyncSheet users={rows} onClose={() => setSyncing(false)} onSynced={() => load(1)} />}
    </>;
}

/** One member's sheet: who they are, their membership, and what staff can change. */
function MemberSheet({ user: u, lang, onClose, onChanged }) {
    const { t } = useTranslation();
    const { isAdmin } = useAuth();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const name = nameOf(u) || t('lks.users.unnamed');
    const [tag, tone] = standing(u);
    const role = u.isAdmin ? 'ADMIN' : u.role;
    const staffRole = u.isAdmin || u.role === 'MOD';
    const roleLocked = (staffRole || u.role === 'ATTENDEE') && !isAdmin;
    const granted = u.satlantis?.exception === 'granted';
    const address = u.profile?.nip05Name;

    async function run(action, after = onChanged) {
        setBusy(true);
        setError('');
        try {
            await action();
            await after();
        } catch (err) {
            setError(err?.data?.error || err?.response?.data?.error || t('lks.queue.failedAction'));
        } finally {
            setBusy(false);
        }
    }
    function changeRole(next) {
        if (next === role) return;
        const ask = next === 'ADMIN' ? t('lks.users.confirmAdmin', { name }) : t('lks.users.confirmRole', { name, role: t('lks.users.roles.' + next) });
        if (!window.confirm(ask)) return;
        run(async () => {
            // Admin is a flag beside the role: granting it keeps their role.
            if (next === 'ADMIN') return adminApi.setAdmin(u.id, true);
            if (u.isAdmin) await adminApi.setAdmin(u.id, false);
            return adminApi.setRole(u.id, next);
        });
    }
    const options = [...new Set([...(ROLES.includes(u.role) ? [] : [u.role]), ...ROLES])]
        .filter((r) => isAdmin || !['MOD', 'ADMIN'].includes(r) || r === role);

    return <BottomSheet title={name} onClose={onClose} className="lks-sheet">
        <div className="lks-person">
            <MemberAvatar person={u} />
            <span className="lk-rowtext"><strong>{t('lks.users.roles.' + role, role)}</strong><small>{u.email || shortKey(u.nostrPubkey)}</small></span>
            <Tag tone={tone}>{t('lks.users.tags.' + tag)}</Tag>
        </div>
        <div className="lks-facts">
            {u.email && u.nostrPubkey && <span>{shortKey(u.nostrPubkey)}</span>}
            <span>{t('lks.users.joined', { date: dayLabel(u.createdAt, t, lang) })}</span>
            {u._count?.projects > 0 && <span>{t('lks.users.opportunities', { count: u._count.projects })}</span>}
            {address && <span>
                {t('lks.users.address')}: {!GIVEN_AT_SIGNUP.test(address) && <BadgeCheck size={13} strokeWidth={STROKE} aria-label="✓" />} {address}
                {GIVEN_AT_SIGNUP.test(address) && <> · {t('lks.users.addressGiven')}</>}
            </span>}
        </div>
        {MEMBER_TEST && <div className="lk-box lks-box"><MembershipDetails membership={u.satlantis} /></div>}
        {address && isAdmin && <button type="button" className="lk-textlink" disabled={busy}
            onClick={() => window.confirm(t('lks.users.confirmRemoveAddress', { address, name })) && run(() => adminApi.removeNip05(u.id))}>
            {t('lks.users.removeAddress')}</button>}

        <Field label={t('lks.users.role')} hint={roleLocked ? t('lks.users.roleLocked') : undefined}>
            <select value={role} disabled={busy || roleLocked} onChange={(e) => changeRole(e.target.value)}>
                {options.map((r) => <option key={r} value={r} disabled={!ROLES.includes(r)}>{t('lks.users.roles.' + r, r)}</option>)}
            </select>
        </Field>

        {error && <StaffError>{error}</StaffError>}
        <Btn variant="secondary" block icon={ArrowRight} to={`/builder/${u.id}`}>{t('lks.users.viewProfile')}</Btn>
        {/* App access without a membership: admins give it, in the member app; staff have it already. */}
        {isAdmin && MEMBER_TEST && !staffRole && <>
            <Btn block icon={KeyRound} disabled={busy} aria-pressed={granted}
                onClick={() => window.confirm(t(granted ? 'lks.users.confirmRemove' : 'lks.users.confirmGive', { name }))
                    && run(() => adminApi.setAppAccess(u.id, !granted))}>
                {t(granted ? 'lks.users.removeAccess' : 'lks.users.giveAccess')}</Btn>
            <StaffNote>{t('lks.users.accessHint')}</StaffNote>
        </>}
        {isAdmin && <Btn variant="secondary" block icon={u.isBanned ? RotateCcw : Ban} disabled={busy}
            onClick={() => window.confirm(t(u.isBanned ? 'lks.users.confirmUnsuspend' : 'lks.users.confirmSuspend', { name }))
                && run(() => adminApi.banUser(u.id, !u.isBanned))}>
            {t(u.isBanned ? 'lks.users.unsuspend' : 'lks.users.suspend')}</Btn>}
        {isAdmin && <button type="button" className="lk-textlink lks-quiet" disabled={busy}
            onClick={() => window.confirm(t('lks.users.confirmTrash', { name })) && run(() => adminApi.deleteUser(u.id), async () => { await onChanged(); onClose(); })}>
            <Trash2 strokeWidth={STROKE} aria-hidden="true" />{t('lks.users.trash')}</button>}
    </BottomSheet>;
}

/** Deleted accounts: the trash, where staff restore an account or delete it for good. */
function DeletedAccounts() {
    const { t, i18n } = useTranslation();
    const [search, setSearch] = useState('');
    const query = useDebounced(search.trim());
    const [openId, setOpenId] = useState(null);
    const [{ rows, total, page, status }, load] = useLoader((p) => adminApi.trashedUsers({ page: p, limit: PAGE, ...(query && { search: query }) }), [query]);
    const open = rows.find((u) => u.id === openId);
    return <>
        <PageTitle title={t('lks.users.trashPage')} lede={t('lks.users.trashLede')} />
        <SearchField value={search} onChange={setSearch} placeholder={t('lks.users.trashSearch')} />
        {status === 'error' && !rows.length ? <StaffError onRetry={() => load(1)}>{t('lks.queue.failed')}</StaffError>
            : status === 'loading' && !rows.length ? <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>
                : rows.length ? <GroupBox>{rows.map((u) => <Row key={u.id} lead={<MemberAvatar person={u} />}
                    title={nameOf(u) || t('lks.users.unnamed')} meta={u.email || shortKey(u.nostrPubkey)}
                    end={u.deletedAt ? <Tag tone="warm">{dayLabel(u.deletedAt, t, i18n.language)}</Tag> : undefined}
                    onClick={() => setOpenId(u.id)} aria-haspopup="dialog" />)}</GroupBox>
                    : <Empty icon={Trash2} title={t('lks.users.trashEmpty')}>{t('lks.users.trashEmptyHint')}</Empty>}
        {rows.length < total && <MoreButton busy={status === 'loading'} onClick={() => load(page + 1)} />}
        {open && <DeletedSheet user={open} lang={i18n.language} onClose={() => setOpenId(null)} onChanged={async () => { await load(1); setOpenId(null); }} />}
    </>;
}

function DeletedSheet({ user: u, lang, onClose, onChanged }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const name = nameOf(u) || t('lks.users.unnamed');
    async function run(confirms, action) {
        if (!confirms.every((text) => window.confirm(text))) return;
        setBusy(true);
        setError('');
        try {
            await action();
            await onChanged();
        } catch (err) {
            setError(err?.data?.error || err?.response?.data?.error || t('lks.queue.failedAction'));
            setBusy(false);
        }
    }
    return <BottomSheet title={name} onClose={onClose} className="lks-sheet">
        <div className="lks-person">
            <MemberAvatar person={u} />
            <span className="lk-rowtext"><strong>{t('lks.users.roles.' + u.role, u.role)}</strong><small>{u.email || shortKey(u.nostrPubkey)}</small></span>
        </div>
        <div className="lks-facts">
            {u.deletedAt && <span>{t('lks.users.deleted', { date: dayLabel(u.deletedAt, t, lang) })}</span>}
        </div>
        {error && <StaffError>{error}</StaffError>}
        <Btn block icon={RotateCcw} disabled={busy} onClick={() => run([t('lks.users.confirmRestore', { name })], () => adminApi.restoreUser(u.id))}>
            {t('lks.users.restore')}</Btn>
        <Btn variant="danger" block icon={Trash2} disabled={busy}
            onClick={() => run([t('lks.users.confirmPurge', { name }), t('lks.users.confirmFinal', { name })], () => adminApi.purgeUser(u.id))}>
            {t('lks.users.purge')}</Btn>
        <StaffNote>{t('lks.users.purgeHint')}</StaffNote>
        <Btn variant="danger" block icon={UserX} disabled={busy}
            onClick={() => run([t('lks.users.confirmPurgeRequest', { name }), t('lks.users.confirmFinal', { name })], () => adminApi.purgeUser(u.id, { deletionRequest: true }))}>
            {t('lks.users.purgeRequest')}</Btn>
        <StaffNote>{t('lks.users.purgeRequestHint')}</StaffNote>
    </BottomSheet>;
}

/** Sync two accounts: everything one has moves to the other (admins only). */
function SyncSheet({ users, onClose, onSynced }) {
    const { t } = useTranslation();
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [step, setStep] = useState(1);
    const [deleteSource, setDeleteSource] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const label = (u) => [nameOf(u) || t('lks.users.unnamed'), u.email || shortKey(u.nostrPubkey)].join(' · ');
    const pick = (value, onChange, exclude, title) => <Field label={title}>
        <select value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="" disabled>{t('lks.users.syncChoose')}</option>
            {users.filter((u) => u.id !== exclude).map((u) => <option key={u.id} value={u.id}>{label(u)}</option>)}
        </select>
    </Field>;
    async function sync() {
        setBusy(true);
        try {
            const res = await adminApi.syncAccounts(from, to, deleteSource);
            setResult({ ok: true, lines: res?.results || [] });
            onSynced();
        } catch (err) {
            setResult({ ok: false, lines: [err?.data?.error || err?.response?.data?.error || t('lks.users.syncFailed')] });
        } finally {
            setBusy(false);
        }
    }
    const source = users.find((u) => u.id === from);
    const target = users.find((u) => u.id === to);
    return <BottomSheet title={t('lks.users.sync')} onClose={onClose} className="lks-sheet">
        {result ? <>
            {result.ok ? <Tag tone="good">{t('lks.users.syncDone')}</Tag> : <StaffError>{result.lines[0]}</StaffError>}
            {result.ok && result.lines.length > 0 && <ul className="lks-note">{result.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
            <Btn block onClick={onClose}>{t('lks.queue.done')}</Btn>
        </> : step === 1 ? <>
            <StaffNote>{t('lks.users.syncLede')}</StaffNote>
            {pick(from, setFrom, to, t('lks.users.syncFrom'))}
            {pick(to, setTo, from, t('lks.users.syncTo'))}
            <Btn block disabled={!from || !to} onClick={() => setStep(2)}>{t('lks.users.syncNext')}</Btn>
        </> : <>
            <div className="lks-facts">
                <span>{t('lks.users.syncFrom')}: <strong>{label(source)}</strong></span>
                <span>{t('lks.users.syncTo')}: <strong>{label(target)}</strong></span>
            </div>
            <label className="lk-check-field">
                <input type="checkbox" checked={deleteSource} onChange={(e) => setDeleteSource(e.target.checked)} />
                <span>{t('lks.users.syncDelete')}{deleteSource && <small>{t('lks.users.syncDeleteWarning')}</small>}</span>
            </label>
            <Btn variant="danger" block disabled={busy} onClick={sync}>{busy ? t('lks.users.syncing') : t('lks.users.syncNow')}</Btn>
            <Btn variant="secondary" block disabled={busy} onClick={() => setStep(1)}>{t('lks.users.syncBack')}</Btn>
        </>}
    </BottomSheet>;
}
