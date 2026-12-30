import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarClock, Check, Pencil } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Field } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import { StaffError } from './staffParts';

// Why someone was declined after the call (server: crm.service DECLINE_CODES). Since "Not yet", only not_fit is new.
export const DECLINE_REASONS = ['not_paying', 'event_first', 'moving_later', 'not_fit', 'other'];

const DAY = 864e5;
/** Today in El Salvador (UTC−6, no daylight saving), yyyy-mm-dd: the server reminds by that day. */
export const svToday = () => new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * DAY).toISOString().slice(0, 10);
/** The day `n` days from today, there. */
export const svDay = (n) => addDays(svToday(), n);
const addMonths = (day, n) => {
    const d = new Date(day + 'T12:00:00Z');
    const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1, 12));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0, 12)).getUTCDate();
    target.setUTCDate(Math.min(d.getUTCDate(), last));
    return target.toISOString().slice(0, 10);
};

/** "Fri, 9 Jan" for a yyyy-mm-dd day, with the year when it isn't this one. */
export function followUpDay(day, lang) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return '';
    const other = day.slice(0, 4) !== svToday().slice(0, 4);
    return new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC', ...(other ? { year: 'numeric' } : {}) })
        .format(new Date(day + 'T12:00:00Z'));
}

/** "9 Jan" for a yyyy-mm-dd day (a list row), with the year when it isn't this one. */
export function followUpShortDay(day, lang) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return '';
    const other = day.slice(0, 4) !== svToday().slice(0, 4);
    return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', timeZone: 'UTC', ...(other ? { year: 'numeric' } : {}) }).format(new Date(day + 'T12:00:00Z'));
}

/** The day to check in on a "Not yet" ({ on, due }), in a list row: "check in 9 Jan", or "Check in now" once it has come. */
export const checkInShort = (t, checkIn, lang) => (checkIn ? t('lks.notYet.checkInShort.' + (checkIn.due ? 'due' : 'day'), { date: followUpShortDay(checkIn.on, lang) }) : '');

/**
 * Whether a follow-up can be saved: a day from today, within a year, and
 * someone to remind. With no team to pick from (it didn't load), nobody picked
 * is fine: the server reminds whoever set it.
 */
export function followUpReady(value, team) {
    const today = svToday();
    return /^\d{4}-\d{2}-\d{2}$/.test(value.on) && value.on >= today && value.on <= addDays(today, 365)
        && (value.to.length > 0 || (Array.isArray(team) && team.length === 0));
}

/** The admins Buildy can remind (Staff → Buildy's team), me first. null while loading. */
export function useTeam() {
    const [team, setTeam] = useState(null);
    useEffect(() => {
        let live = true;
        adminApi.buildyTeam().then((res) => { if (live) setTeam([...(res?.team || [])].sort((a, b) => Number(b.me) - Number(a.me))); })
            .catch(() => { if (live) setTeam([]); });
        return () => { live = false; };
    }, []);
    return team;
}

/**
 * A follow-up's fields: the day (a few quick picks, or any date), why, and who
 * Buildy reminds that morning (me, until someone else is picked). Buildy's
 * suggestion from the call, when there is one, is a tap away. `noTeam`: who is
 * reminded when there's no team to pick from, if it isn't me.
 */
export function FollowUpFields({ value, onChange, team, noTeam, suggestion, disabled, lang }) {
    const { t } = useTranslation();
    const today = svToday();
    const set = (changes) => onChange({ ...value, ...changes });
    // Me, once the team is known, unless someone was already picked.
    const picked = useRef(value.to.length > 0);
    useEffect(() => {
        const me = team?.find((a) => a.me);
        if (me && !picked.current) { picked.current = true; set({ to: [me.id] }); }
    }, [team]);
    const toggle = (id) => { picked.current = true; set({ to: value.to.includes(id) ? value.to.filter((x) => x !== id) : [...value.to, id] }); };
    const picks = [['twoWeeks', addDays(today, 14)], ['month', addMonths(today, 1)], ['threeMonths', addMonths(today, 3)]];
    return <div className="lks-followup-fields">
        {suggestion && <div className="lks-suggestion">
            <p><strong>{t('lks.followUp.suggests', { date: followUpDay(suggestion.on, lang) })}</strong>{suggestion.why ? ' ' + suggestion.why : ''}</p>
            {value.on !== suggestion.on && <button type="button" className="lk-textlink" disabled={disabled}
                onClick={() => set({ on: suggestion.on, note: value.note.trim() ? value.note : suggestion.why })}>{t('lks.followUp.useSuggestion')}</button>}
        </div>}
        <div className="lk-chips" role="group" aria-label={t('lks.followUp.quick')}>
            {picks.map(([key, day]) => <button key={key} type="button" className="lk-chip" aria-pressed={value.on === day} disabled={disabled}
                onClick={() => set({ on: day })}>{t('lks.followUp.picks.' + key)}</button>)}
        </div>
        <Field label={t('lks.followUp.day')} hint={value.on ? followUpDay(value.on, lang) : undefined} type="date" min={today} max={addDays(today, 365)}
            value={value.on} disabled={disabled} required onChange={(e) => set({ on: e.target.value })} />
        <Field label={t('lks.followUp.note')} hint={t('lks.followUp.noteHint')} as="textarea" rows={2} maxLength={300} value={value.note} disabled={disabled}
            placeholder={t('lks.followUp.notePlaceholder')} onChange={(e) => set({ note: e.target.value })} />
        {team === null ? <p className="lk-meta" role="status">{t('lks.queue.loading')}</p>
            : team.length === 0 ? <p className="lk-meta">{noTeam || t('lks.followUp.youOnly')}</p>
            : <fieldset className="lks-picks">
                <legend>{t('lks.followUp.who')}</legend>
                {team.map((a) => <label key={a.id} className="lks-pick">
                    <input type="checkbox" checked={value.to.includes(a.id)} disabled={disabled} onChange={() => toggle(a.id)} />
                    <MemberAvatar person={{ name: a.name || '?' }} />
                    <span>{a.me ? t('lks.followUp.me', { name: a.name || t('lks.menu.alert.noName') }) : a.name || t('lks.menu.alert.noName')}</span>
                </label>)}
            </fieldset>}
    </div>;
}

/** Set or move someone's follow-up (Staff → CRM), or a media lead's day to check in (`onSave` asks the server). */
export function FollowUpSheet({ person, noTeam, onSave, onClose, onDone }) {
    const { t, i18n } = useTranslation();
    const team = useTeam();
    const current = person.followUp;
    const [value, setValue] = useState({ on: current?.on || '', note: current?.note || '', to: current ? current.to.map((a) => a.id) : [] });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const first = /^[+\d]/.test(person.name || '') ? person.name : String(person.name || '').trim().split(/\s+/)[0]; // a number stays whole
    async function submit(event) {
        event.preventDefault();
        if (busy || !followUpReady(value, team)) return;
        setBusy(true);
        try {
            const followUp = { on: value.on, note: value.note.trim(), to: value.to };
            await (onSave ? onSave(followUp) : adminApi.setCrmFollowUp(person.id, followUp));
            onDone();
        } catch (err) {
            setError(err?.status === 409 ? t('lks.explorer.changed') : err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }
    return <BottomSheet title={t('lks.followUp.sheetTitle', { name: first })} onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            <p className="lk-meta">{t('lks.followUp.lede')}</p>
            <FollowUpFields value={value} onChange={(v) => { setValue(v); setError(''); }} team={team} noTeam={noTeam} suggestion={person.suggestion} disabled={busy} lang={i18n.language} />
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" icon={CalendarClock} disabled={busy || !followUpReady(value, team)}>{t('lks.followUp.save')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}

/** Who Buildy reminds, as a sentence: "you", "Michael Ruiz", "you and Michael Ruiz". */
function remindsWhom(t, to, lang) {
    const names = to.map((a) => a.name || t('lks.menu.alert.noName'));
    return names.length ? new Intl.ListFormat(lang, { type: 'conjunction' }).format(names) : t('lks.followUp.nobody');
}

/**
 * A follow-up as it stands: the day (due once it comes), why, who Buildy
 * reminds, and Done / Change. `compact` leaves the buttons out.
 */
export function FollowUpCard({ followUp: f, lang, onChange, onDone, busy, compact = false }) {
    const { t } = useTranslation();
    const date = followUpDay(f.on, lang);
    return <div className={'lk-groupbox lks-followup-card' + (f.due ? ' lks-due' : '')}>
        <div className="lks-crm-emails-head">
            <CalendarClock aria-hidden="true" />
            <div>
                <strong>{t(f.due ? 'lks.followUp.dueTitle' : 'lks.followUp.onTitle', { date })}</strong>
                {f.note && <p className="lks-crm-quote">{f.note}</p>}
                <p className="lk-meta">{[t('lks.followUp.reminds', { names: remindsWhom(t, f.to, lang) }), f.by && t('lks.followUp.setBy', { name: f.by })].filter(Boolean).join(' · ')}</p>
                {f.sentAt && <p className="lk-meta">{t('lks.followUp.sent')}</p>}
            </div>
        </div>
        {!compact && <div className="lk-actions">
            <Btn variant="secondary" icon={Check} disabled={busy} onClick={onDone}>{t('lks.followUp.done')}</Btn>
            <Btn variant="secondary" icon={Pencil} disabled={busy} aria-haspopup="dialog" onClick={onChange}>{t('lks.followUp.change')}</Btn>
        </div>}
    </div>;
}
