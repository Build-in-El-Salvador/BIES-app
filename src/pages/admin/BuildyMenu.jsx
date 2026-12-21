import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Archive, Bell, Bot, Check, Clock, Inbox, Send, Trash2, UserRound, X } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Field, STROKE } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import { StaffError, StaffNote } from './staffParts';

export { MenuRow, RowMenuButton, MenuHint } from './staffParts';

/*
 * The ⋯ menu on Staff → Buildy's rows and pages (Explorer applications and
 * the WhatsApp inbox): press and hold a row, right-click it, or tap ⋯.
 * Alert another admin, mark the call link as sent without a message (someone
 * sent the link from the phone), decline at review without a message (a
 * screening that stopped early), approve after the call without a message
 * (the team adds them to the group), send a reminder, hand the chat over or
 * back, archive, or delete for good (tests and spam).
 *
 * A record here: { kind: application | enquiry, id, name, sub, status,
 * withStaff, groupInvited, owesReply, canHandBack, archived, application }.
 */

/** What the menu offers for this record, in order. */
function items(r) {
    const list = ['alert'];
    if (r.kind === 'application') {
        if (r.status === 'review' || (r.status === 'interview' && r.withStaff)) list.push('approveQuiet', 'declineQuiet');
        if (r.status === 'scheduled') list.push('inviteQuiet');
        if (r.owesReply) list.push('remind');
        if (r.status === 'interview' && !r.withStaff) list.push('take');
        else if (r.canHandBack) list.push('handBack');
    } else if (!r.application) {
        if (r.canHandBack) list.push('handBack');
        else if (!r.withStaff) list.push('take');
    }
    list.push(r.archived ? 'unarchive' : 'archive', 'delete');
    return list;
}
const ICONS = { alert: Bell, approveQuiet: Check, declineQuiet: X, inviteQuiet: Send, remind: Clock, take: UserRound, handBack: Bot, archive: Archive, unarchive: Inbox, delete: Trash2 };
// Picking these asks first; the others happen at once.
const STEPS = ['alert', 'approveQuiet', 'declineQuiet', 'inviteQuiet', 'delete'];

/**
 * The menu for one record. `onDone({ notice, deleted, decided })` after
 * something changed: the page reloads (or leaves, once it's deleted).
 */
export function BuildyMenu({ record: r, onClose, onDone }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [step, setStep] = useState('list');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // Declining without a message: the team's note on why (never sent).
    const [note, setNote] = useState('');
    const first = String(r.name || '').trim().split(/\s+/)[0] || r.name;
    const app = r.kind === 'application';
    const link = app ? '/admin/buildy/explorer/' + encodeURIComponent(r.id) : '/admin/buildy/inbox/' + encodeURIComponent(r.id);

    async function run(request, result) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await request();
            onDone(result);
        } catch (err) {
            setBusy(false);
            setError(err?.status === 409 ? t('lks.menu.changed') : err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
        }
    }

    function pick(key) {
        setError('');
        if (STEPS.includes(key)) { setStep(key); return; }
        if (key === 'remind') { onClose(); navigate(link + '?do=remind'); return; }
        if (key === 'take') run(() => (app ? adminApi.takeOverExplorer(r.id) : adminApi.takeOverExplorerChat(r.id)), { notice: t('lks.menu.done.take') });
        if (key === 'handBack') run(() => (app ? adminApi.handBackExplorer(r.id) : adminApi.handBackExplorerChat(r.id)), { notice: t('lks.menu.done.handBack') });
        if (key === 'archive') run(() => adminApi.archiveBuildy(r.kind, r.id, true), { notice: t('lks.menu.done.archive'), archived: true });
        if (key === 'unarchive') run(() => adminApi.archiveBuildy(r.kind, r.id, false), { notice: t('lks.menu.done.unarchive'), archived: false });
    }

    const back = <Btn variant="secondary" disabled={busy} onClick={() => (step === 'list' ? onClose() : setStep('list'))}>{t('lks.explorer.cancel')}</Btn>;
    let body;
    if (step === 'alert') {
        body = <AlertStep record={r} busy={busy} back={back} onSend={(to, note, names) => run(() => adminApi.alertBuildy(r.kind, r.id, to, note),
            { notice: t('lks.menu.done.alert', { names }) })} />;
    } else if (step === 'approveQuiet' || step === 'inviteQuiet') {
        const approving = step === 'approveQuiet';
        body = <div className="lks-menu-step">
            <p>{t(approving ? 'lks.menu.approveQuiet.text' : 'lks.menu.inviteQuiet.text', { name: first })}</p>
            <div className="lk-actions">
                <Btn disabled={busy} onClick={() => run(() => (approving ? adminApi.approveExplorer(r.id, { quiet: true }) : adminApi.inviteExplorerToGroup(r.id, { quiet: true })),
                    { notice: t(approving ? 'lks.menu.done.approveQuiet' : 'lks.menu.done.inviteQuiet', { name: first }), decided: approving })}>
                    {t(approving ? 'lks.menu.approveQuiet.label' : 'lks.menu.inviteQuiet.confirm')}</Btn>
                {back}
            </div>
        </div>;
    } else if (step === 'declineQuiet') {
        body = <div className="lks-menu-step">
            <p>{t('lks.menu.declineQuiet.text', { name: first })}</p>
            <Field label={t('lks.explorer.declineSheet.note')} hint={t('lks.explorer.declineSheet.noteHint', { name: first })} as="textarea" rows={2} maxLength={550}
                value={note} disabled={busy} placeholder={t('lks.explorer.declineSheet.notePlaceholder')} onChange={(e) => { setNote(e.target.value); setError(''); }} />
            <div className="lk-actions">
                <Btn className="lks-stop" icon={X} disabled={busy} onClick={() => run(() => adminApi.declineExplorer(r.id, note.trim(), { quiet: true }),
                    { notice: t('lks.menu.done.declineQuiet', { name: first }), decided: true })}>{t('lks.menu.declineQuiet.confirm')}</Btn>
                {back}
            </div>
        </div>;
    } else if (step === 'delete') {
        body = <div className="lks-menu-step">
            <p>{t(app ? 'lks.menu.delete.application' : r.application ? 'lks.menu.delete.chatSignedUp' : 'lks.menu.delete.chat')}</p>
            <div className="lk-actions">
                <Btn className="lks-danger" disabled={busy} onClick={() => run(() => adminApi.deleteBuildy(r.kind, r.id), { notice: t('lks.menu.done.delete', { name: r.name || first }), deleted: true })}>
                    {t('lks.menu.delete.label')}</Btn>
                {back}
            </div>
        </div>;
    } else {
        body = <>
            {r.sub && <p className="lk-meta lks-menu-sub">{r.sub}</p>}
            <ul className="lks-menu-items">
                {items(r).map((key) => {
                    const Icon = ICONS[key];
                    const help = key === 'delete' ? t(app ? 'lks.menu.delete.helpApplication' : 'lks.menu.delete.helpChat') : t('lks.menu.' + key + '.help');
                    return <li key={key}>
                        <button type="button" className={key === 'delete' ? 'lks-danger' : undefined} disabled={busy} onClick={() => pick(key)}>
                            <Icon strokeWidth={STROKE} aria-hidden="true" />
                            <span><strong>{t('lks.menu.' + key + '.label')}</strong><small>{help}</small></span>
                        </button>
                    </li>;
                })}
            </ul>
        </>;
    }
    const title = step === 'list' ? t('lks.menu.title', { name: r.name || first })
        : step === 'alert' ? t('lks.menu.alert.title')
            : step === 'delete' ? t('lks.menu.delete.title', { name: r.name || first })
                : t('lks.menu.' + step + '.title', { name: first });
    return <BottomSheet title={title} onClose={onClose} className="lks-sheet lks-menu">
        {body}
        {error && <StaffError>{error}</StaffError>}
    </BottomSheet>;
}

/** Who to alert: the admins who can see Staff → Buildy, an optional note, and the notification they'll get. */
function AlertStep({ record: r, busy, back, onSend }) {
    const { t } = useTranslation();
    const [team, setTeam] = useState(null);
    const [failed, setFailed] = useState(false);
    const [picked, setPicked] = useState([]);
    const [note, setNote] = useState('');
    useEffect(() => {
        let live = true;
        adminApi.buildyTeam().then((res) => { if (live) setTeam(res?.team || []); }).catch(() => { if (live) setFailed(true); });
        return () => { live = false; };
    }, []);
    const me = team?.find((a) => a.me)?.name || t('lks.menu.alert.someone');
    const others = (team || []).filter((a) => !a.me);
    const first = String(r.name || '').trim().split(/\s+/)[0] || r.name;
    const push = t(r.kind === 'application' ? 'lks.menu.alert.pushApplication' : 'lks.menu.alert.pushChat', { me, name: r.name || first })
        + (note.trim() ? '\n“' + note.trim() + '”' : '');
    const toggle = (id) => setPicked((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
    const names = others.filter((a) => picked.includes(a.id)).map((a) => a.name).join(', ');
    return <form className="lks-menu-step" onSubmit={(event) => { event.preventDefault(); if (picked.length && !busy) onSend(picked, note.trim(), names); }} noValidate>
        <p>{t(r.kind === 'application' ? 'lks.menu.alert.leadApplication' : 'lks.menu.alert.leadChat', { name: first })}</p>
        {failed ? <StaffError>{t('lks.menu.alert.teamFailed')}</StaffError>
            : !team ? <p className="lk-meta" role="status">{t('lks.queue.loading')}</p>
                : others.length ? <fieldset className="lks-picks">
                    <legend>{t('lks.menu.alert.who')}</legend>
                    {others.map((a) => <label key={a.id} className="lks-pick">
                        <input type="checkbox" checked={picked.includes(a.id)} disabled={busy} onChange={() => toggle(a.id)} />
                        <MemberAvatar person={{ name: a.name || '?' }} />
                        <span>{a.name || t('lks.menu.alert.noName')}</span>
                    </label>)}
                </fieldset> : <StaffNote>{t('lks.menu.alert.nobody')}</StaffNote>}
        <Field label={t('lks.menu.alert.note')} hint={t('lks.menu.alert.noteHint')} as="textarea" rows={2} maxLength={300}
            value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} />
        <div className="lks-preview lks-push">
            <span>{t('lks.menu.alert.preview')}</span>
            <p>{push}</p>
        </div>
        <div className="lk-actions">
            <Btn type="submit" icon={Bell} disabled={busy || !picked.length}>{t('lks.menu.alert.send')}</Btn>
            {back}
        </div>
    </form>;
}

/** Who asked whom to look at this, on its page. */
export function AlertedNotes({ alerts, lang }) {
    const { t } = useTranslation();
    if (!alerts?.length) return null;
    const when = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return <div className="lks-alerted">
        {alerts.map((a, i) => <p key={i}>
            <Bell strokeWidth={STROKE} aria-hidden="true" />
            <span>
                <b>{t('lks.menu.alerted', { by: a.by || t('lks.menu.alert.someone'), to: a.to.filter(Boolean).join(', ') || t('lks.menu.alert.someone') })}</b>
                {a.at && !Number.isNaN(new Date(a.at).getTime()) && <> · <time dateTime={a.at}>{when.format(new Date(a.at))}</time></>}
                {a.note && <><br />“{a.note}”</>}
            </span>
        </p>)}
    </div>;
}

/** A line saying what just happened (archived, alert sent…), for a few seconds. */
export function useNotice() {
    const [notice, setNotice] = useState('');
    useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setNotice(''), 7000);
        return () => clearTimeout(timer);
    }, [notice]);
    return [notice, setNotice];
}

export const Notice = ({ text }) => (text ? <p className="lks-notice" role="status">{text}</p> : null);
