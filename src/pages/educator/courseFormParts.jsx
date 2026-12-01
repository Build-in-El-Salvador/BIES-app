// The course forms' shared parts on the design kit: the Team row (members
// who work on the course, each with an optional role) and its picker sheet,
// and how a course's photos map to its cover and gallery.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pencil, Plus, UserPlus, X } from 'lucide-react';
import { profilesApi } from '../../services/api';
import { isPlaceholderName } from '../../utils/profileComplete';
import { Btn, Row, SearchField, STROKE } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import { ExtrasField } from '../directory/editorParts';
import '../../design/areas/courses.css';

export const MAX_PHOTOS = 7; // the cover and six in the gallery

/** The form's photos: the cover first, then the gallery. */
export const photosOf = (course) => [course?.coverImage, ...(course?.listingDetails?.photos || [])].filter(Boolean)
    .filter((p, i, all) => all.indexOf(p) === i);

/** What a course stores for them: the first is its cover, the rest its gallery. */
export const photosPayload = (photos) => ({ coverImage: photos[0] || '', photos: photos.slice(1, MAX_PHOTOS) });

/** The team as the server stores it: ids and roles. */
export const teamPayload = (team) => team.map((m) => (m.role?.trim() ? { userId: m.id, role: m.role.trim() } : { userId: m.id }));

const nameOf = (m, t) => (isPlaceholderName(m?.name) ? t('profileView.newMember') : m.name.trim());

/** Team: chips of who's on it, and "Add members" / "Edit team" to change it. */
export function CourseTeamField({ team, onChange, exclude = [] }) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    return <ExtrasField title={t('directory.team.title')} note={t('lkco.form.teamHint')} empty={!team.length}
        action={{ label: t(team.length ? 'lkd.team.edit' : 'lkd.team.add'), icon: team.length ? Pencil : UserPlus, onClick: () => setOpen(true) }}>
        {team.length > 0 && <div className="lkd-team-chips">{team.map((m) =>
            <span key={m.id}><MemberAvatar person={{ profile: m }} /><span>{nameOf(m, t)}{m.role && <small>{m.role}</small>}</span></span>)}</div>}
        {open && <TeamSheet team={team} exclude={exclude} onChange={onChange} onClose={() => setOpen(false)} />}
    </ExtrasField>;
}

/** Who's on the team (with their role, which can be changed), then a search to add members. */
function TeamSheet({ team, exclude, onChange, onClose }) {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState(null);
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
    const taken = new Set([...exclude, ...team.map((m) => m.id)]);
    const shown = (results || []).filter((p) => !taken.has(p.user.id));
    const setRole = (id, role) => onChange(team.map((m) => (m.id === id ? { ...m, role } : m)));
    return <BottomSheet title={t('lkd.form.teamTitle')} onClose={onClose}>
        <p className="lkco-sheet-text">{t('lkco.form.teamSheetHint')}</p>
        {team.length > 0 && <div className="lk-list lkco-team-list">{team.map((m) => <div key={m.id} className="lkco-team-member">
            <Row title={nameOf(m, t)} lead={<MemberAvatar person={{ profile: m }} />}
                end={<button type="button" className="lkd-row-remove" aria-label={t('directory.team.remove', { name: nameOf(m, t) })}
                    onClick={() => onChange(team.filter((x) => x.id !== m.id))}><X strokeWidth={STROKE} aria-hidden="true" /></button>} />
            <label className="lk-field lkco-role">
                <span>{t('lkco.form.role')} <small>{t('lkco.form.optional')}</small></span>
                <input value={m.role || ''} maxLength={70} placeholder={t('lkco.form.roleHint')} onChange={(e) => setRole(m.id, e.target.value)} />
            </label>
        </div>)}</div>}
        <SearchField value={query} onChange={setQuery} label={t('directory.team.searchLabel')} placeholder={t('directory.team.searchPlaceholder')} />
        {results && !shown.length && <p className="lkco-sheet-text">{t('directory.team.noMatches')}</p>}
        <div className="lk-list">{shown.map((p) => <Row key={p.user.id} title={nameOf(p, t)} lead={<MemberAvatar person={{ profile: p }} />}
            end={<Plus className="lk-arrow" strokeWidth={STROKE} aria-hidden="true" />}
            onClick={() => { onChange([...team, { id: p.user.id, name: p.name, avatar: p.avatar, role: '' }]); setQuery(''); }} />)}</div>
        <Btn block variant="secondary" onClick={onClose}>{t('lkd.form.done')}</Btn>
    </BottomSheet>;
}
