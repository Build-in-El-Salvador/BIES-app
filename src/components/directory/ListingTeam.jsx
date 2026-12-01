import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, Plus, X } from 'lucide-react';
import { directoryApi, profilesApi } from '../../services/api';
import Avatar from '../Avatar';
import { isPlaceholderName } from '../../utils/profileComplete';
import ModerationSheet from '../moderation/ModerationSheet';
import { runnerIdOf, runnerOf, runsListing } from './listingRoles';
import '../moderation/Moderation.css';
import './ListingOwnership.css';
import InitialAvatar from '../InitialAvatar';
import { Row, SectionHead } from '../../design/kit';

/**
 * A business's team on its page: the member who runs it (Owner), then the
 * members who represent it (Team: they host events as it). Shown whenever
 * there's anyone to show, or to whoever can add people. Who runs it manages
 * the team here; someone on it can leave. Server: listingTeam.controller.
 */

const nameOf = (person, t) => {
    const name = person?.profile?.name;
    return isPlaceholderName(name) ? t('directory.ownership.aMember') : name.trim();
};

const errorText = (err, t) => err?.message || t('directory.team.error');

/**
 * @param {object} props.listing  from GET /directory/:id (with `team`)
 * @param {() => void} props.onChanged  refetch the listing
 */
export default function ListingTeam({ listing, user, isAdmin, onChanged }) {
    const { t } = useTranslation();
    const [sheet, setSheet] = useState(null); // 'manage' | 'leave'
    const team = listing.team || [];
    const runner = runnerOf(listing);
    const canManage = runsListing(listing, user?.id) || !!isAdmin;
    const onTeam = team.some((m) => m.userId === user?.id);
    if (!runner && team.length === 0 && !canManage) return null;

    const people = [
        ...(runner ? [{ id: runner.id, user: runner, role: t('directory.team.owner'), owner: true }] : []),
        ...team.map((m) => ({ id: m.userId, user: m.user, role: t('directory.team.member') })),
    ];
    const done = () => { setSheet(null); onChanged(); };

    return (
        <section className="lkd-team" aria-labelledby="dir-team-title">
            <SectionHead id="dir-team-title" title={t('directory.team.title')}
                action={canManage ? { label: t(team.length ? 'lkd.team.edit' : 'lkd.team.add'), onClick: () => setSheet('manage') }
                    : onTeam ? { label: t('directory.team.leave'), onClick: () => setSheet('leave') } : undefined} />
            {people.map((p) => (
                <Row key={p.id} to={`/builder/${p.user.nostrPubkey || p.user.id}`} title={nameOf(p.user, t)} meta={p.role}
                    lead={<span className="lk-avatar" aria-hidden="true"><Avatar src={p.user.profile?.avatar} fallback={<InitialAvatar name={p.user.profile?.name} />} /></span>} />
            ))}
            {canManage && team.length === 0 && <p className="lkd-quiet">{t('directory.team.empty', { name: listing.name })}</p>}

            {sheet === 'manage' && <TeamSheet listing={listing} user={user} onClose={() => setSheet(null)} onChanged={onChanged} />}
            {sheet === 'leave' && <LeaveSheet listing={listing} user={user} onClose={() => setSheet(null)} onDone={done} />}
        </section>
    );
}

/** Add members to the team, or take them off. */
export function TeamSheet({ listing, user, onClose, onChanged }) {
    const { t } = useTranslation();
    const [team, setTeam] = useState(listing.team || []);
    const [query, setQuery] = useState('');
    const [results, setResults] = useState(null); // null: nothing searched yet
    const [busy, setBusy] = useState(''); // the userId being added or removed
    const [error, setError] = useState('');
    const runnerId = runnerIdOf(listing);

    useEffect(() => {
        const q = query.trim();
        if (q.length < 2) { setResults(null); return undefined; }
        let cancelled = false;
        const timer = setTimeout(() => {
            profilesApi.list({ search: q, limit: 8 })
                .then((res) => { if (!cancelled) setResults((res?.data || []).filter((p) => p.user?.id)); })
                .catch(() => { if (!cancelled) setResults([]); });
        }, 250);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [query]);

    const add = async (p) => {
        setBusy(p.user.id);
        setError('');
        try {
            const row = await directoryApi.addTeamMember(listing.id, p.user.id);
            setTeam((list) => [...list, row]);
            setQuery('');
            onChanged();
        } catch (err) {
            setError(errorText(err, t));
        } finally {
            setBusy('');
        }
    };
    const remove = async (userId) => {
        setBusy(userId);
        setError('');
        try {
            await directoryApi.removeTeamMember(listing.id, userId);
            setTeam((list) => list.filter((m) => m.userId !== userId));
            onChanged();
        } catch (err) {
            setError(errorText(err, t));
        } finally {
            setBusy('');
        }
    };

    const taken = new Set([runnerId, ...team.map((m) => m.userId)]);
    const shown = (results || []).filter((p) => !taken.has(p.user.id));
    return (
        <ModerationSheet title={t('directory.team.sheetTitle', { name: listing.name })} onClose={onClose}>
            <p className="mod-muted">{t('directory.team.sheetBody', { name: listing.name })}</p>
            {team.length > 0 && (
                <ul className="team-list">
                    {team.map((m) => (
                        <li key={m.userId} className="team-member">
                            <span className="own-avatar"><Avatar src={m.user?.profile?.avatar} size={36} fallback={<InitialAvatar name={m.user?.profile?.name} />} /></span>
                            <span className="own-person-text"><span className="own-person-name">{nameOf(m.user, t)}</span></span>
                            <button
                                type="button"
                                className="team-remove"
                                aria-label={t('directory.team.remove', { name: nameOf(m.user, t) })}
                                onClick={() => remove(m.userId)}
                                disabled={!!busy}
                            >
                                {busy === m.userId ? <Loader2 size={18} className="mod-spin" /> : <X size={18} />}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <label className="mod-label" htmlFor="team-search">{t('directory.team.searchLabel')}</label>
            <input
                id="team-search"
                className="own-search"
                type="search"
                value={query}
                autoComplete="off"
                placeholder={t('directory.team.searchPlaceholder')}
                onChange={(e) => setQuery(e.target.value)}
            />
            {results && shown.length === 0 && <p className="mod-hint">{t('directory.team.noMatches')}</p>}
            {shown.length > 0 && (
                <ul className="own-results" aria-label={t('directory.team.searchLabel')}>
                    {shown.map((p) => {
                        const sub = [p.title, p.company].filter(Boolean).join(' · ') || p.location;
                        return (
                            <li key={p.user.id}>
                                <button type="button" className="own-person" onClick={() => add(p)} disabled={!!busy}>
                                    <span className="own-avatar"><Avatar src={p.avatar} size={36} fallback={<InitialAvatar name={p.name} />} /></span>
                                    <span className="own-person-text">
                                        <span className="own-person-name">{p.name}</span>
                                        {sub && <span className="own-person-sub">{sub}</span>}
                                    </span>
                                    {busy === p.user.id ? <Loader2 size={18} className="mod-spin" /> : <Plus size={18} className="own-check" aria-hidden="true" />}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
            {error && <div className="mod-error" role="alert"><AlertCircle size={16} /><span>{error}</span></div>}
            {user?.id && !runsListing(listing, user.id) && (
                <p className="mod-hint">{t('directory.team.asAdmin')}</p>
            )}

            <style jsx>{`
                .team-list { list-style: none; margin: 0 0 6px; padding: 0; display: flex; flex-direction: column; gap: 6px; }
                .team-member {
                    display: flex; align-items: center; gap: 10px; padding: 8px 10px;
                    border: 1px solid var(--color-gray-200); border-radius: var(--radius-md);
                }
                .team-member .own-person-text { flex: 1; min-width: 0; }
                .team-remove {
                    width: 36px; height: 36px; border-radius: 50%; border: 0; cursor: pointer;
                    display: flex; align-items: center; justify-content: center;
                    background: var(--color-gray-100); color: var(--color-gray-600);
                }
                .own-avatar :global(img) { width: 100%; height: 100%; object-fit: cover; }
            `}</style>
        </ModerationSheet>
    );
}

/** Leave the team (someone on it, not the member who runs it). */
function LeaveSheet({ listing, user, onClose, onDone }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const leave = async () => {
        setBusy(true);
        setError('');
        try {
            await directoryApi.removeTeamMember(listing.id, user.id);
            onDone();
        } catch (err) {
            setError(errorText(err, t));
            setBusy(false);
        }
    };
    return (
        <ModerationSheet title={t('directory.team.leaveTitle', { name: listing.name })} onClose={onClose}>
            <p className="mod-muted">{t('directory.team.leaveBody', { name: listing.name })}</p>
            {error && <div className="mod-error" role="alert"><AlertCircle size={16} /><span>{error}</span></div>}
            <div className="mod-actions">
                <button type="button" className="mod-button" onClick={leave} disabled={busy}>
                    {busy && <Loader2 size={18} className="mod-spin" />}
                    {t('directory.team.leaveSend')}
                </button>
            </div>
        </ModerationSheet>
    );
}
