import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Archive, ArrowLeftRight, Bell, Bot, Check, CheckCheck, Clapperboard, Clock, Inbox, Send, Trash2, UserRound, X } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Field, STROKE } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import { StaffError, StaffNote } from './staffParts';
import { statusChoices } from './explorerSteps';

export { MenuRow, RowMenuButton, MenuHint } from './staffParts';

/*
 * The ⋯ menu on Staff → Buildy's rows and pages (Membership applications and
 * the WhatsApp inbox): press and hold a row, right-click it, or tap ⋯.
 * Mark a chat as replied (nothing is sent) or put it back in Needs reply,
 * alert another admin, mark the call link as sent without a message (someone
 * sent the link from the phone), decline at review without a message (a
 * screening that stopped early), approve after the call without a message
 * (the team adds them to the group), send a reminder (to finish the interview,
 * or to book the call), change the status of someone declined or "Not yet",
 * hand the chat over or back, add an enquiry about the Media Engine to Media
 * Leads, archive, or delete for good (tests and spam). A lead's own menu is
 * AdminMediaLeads.jsx's LeadMenu.
 *
 * A record here: { kind: application | enquiry, id, name, sub, status,
 * withStaff, groupInvited, owesReply, needsReply, replied ({ by }, or true),
 * canRemindCall, canHandBack, archived, application, lead, business, lastId
 * (its last message) }.
 */

/** Their first name; a phone number (nobody's name yet) in full. */
export const shortName = (name) => { const text = String(name || '').trim(); return /^[+\d]/.test(text) ? text : text.split(/\s+/)[0]; };

/** What the menu offers for this record, in order. */
function items(r) {
    const list = r.application || r.lead ? [] : r.needsReply ? ['replied'] : r.replied ? ['needsReply'] : [];
    if (r.canRemindCall) list.push('remindCall');
    list.push('alert');
    if (r.kind === 'application') {
        if (statusChoices(r.status).length) list.push('status');
        if (r.status === 'review' || (r.status === 'interview' && r.withStaff)) list.push('approveQuiet', 'declineQuiet');
        if (r.status === 'scheduled') list.push('inviteQuiet');
        if (r.owesReply) list.push('remind');
        if (r.status === 'interview' && !r.withStaff) list.push('take');
        else if (r.canHandBack) list.push('handBack');
    } else if (!r.application && !r.lead) {
        if (r.canHandBack) list.push('handBack');
        else if (!r.withStaff) list.push('take');
        list.push('toMedia');
    }
    list.push(r.archived ? 'unarchive' : 'archive', 'delete');
    return list;
}
const ICONS = { replied: CheckCheck, needsReply: Inbox, remindCall: Clock, status: ArrowLeftRight, alert: Bell, approveQuiet: Check, declineQuiet: X, inviteQuiet: Send, remind: Clock, take: UserRound, handBack: Bot, toMedia: Clapperboard, archive: Archive, unarchive: Inbox, delete: Trash2 };
// Picking these asks first; the others happen at once.
const STEPS = ['alert', 'status', 'approveQuiet', 'declineQuiet', 'inviteQuiet', 'toMedia', 'delete'];

// ⋯ → Change status: what each choice is drawn with. Each opens its sheet on the application's page.
const STATUS_ICONS = { notyet: Clock, approve: Send, invite: Check, decline: X };

/** Go to a page and open one of its sheets (?do=). On that page already, Back still leaves it. */
export function useOpenAction() {
    const navigate = useNavigate();
    const { pathname } = useLocation();
    return (page, action, from) => navigate(page + '?do=' + action + (from ? '&from=' + encodeURIComponent(from) : ''), { replace: pathname === page });
}

/** The statuses someone declined or "Not yet" can be moved to, by hand: from the one they saw when this opened, so one that changes meanwhile is a conflict. */
export function StatusChoices({ applicationId, status, onPicked }) {
    const { t } = useTranslation();
    const open = useOpenAction();
    const [from] = useState(status);
    return <ul className="lks-menu-items">
        {statusChoices(from).map((key) => {
            const Icon = STATUS_ICONS[key];
            return <li key={key}>
                <button type="button" className={key === 'decline' ? 'lks-danger' : undefined}
                    onClick={() => { onPicked(); open('/admin/buildy/explorer/' + encodeURIComponent(applicationId), key, from); }}>
                    <Icon strokeWidth={STROKE} aria-hidden="true" />
                    <span><strong>{t('lks.menu.status.' + key + '.label')}</strong><small>{t('lks.menu.status.' + key + '.help')}</small></span>
                </button>
            </li>;
        })}
    </ul>;
}

/**
 * What handing a chat back came to, as a notice: Buildy answers what was left
 * open, had nothing to answer, answers when they next write, or can't, and the
 * chat stays with the team.
 */
export function handBackNotice(t, res, name) {
    if (!res?.outcome) return t('lks.menu.done.handBack');
    if (['failed', 'not_sent'].includes(res.delivery)) return { text: t('lks.handBack.undelivered', { name }), warn: true };
    const text = res.outcome === 'answered' && !res.about ? t('lks.handBack.answeredPlain', { name })
        : res.outcome === 'cannot' && !res.question ? t('lks.handBack.cannotPlain')
            : t('lks.handBack.' + res.outcome, { name, about: res.about, question: res.question });
    return res.outcome === 'cannot' ? { text, warn: true } : text;
}

/** Why handing back didn't happen, in words. */
export const handBackError = (t, err) => (err?.status === 503 ? t('lks.handBack.unavailable')
    : err?.status === 409 ? t(err.data?.error === 'menu_off' ? 'lks.inbox.menuOff' : 'lks.inbox.handlingChanged') : t('lks.queue.failedAction'));

/**
 * The menu for one record. `onDone({ notice, deleted, decided })` after
 * something changed: the page reloads (or leaves, once it's deleted).
 */
export function BuildyMenu({ record: r, onClose, onDone }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const open = useOpenAction();
    const [step, setStep] = useState('list');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // Declining without a message: the team's note on why (never sent).
    const [note, setNote] = useState('');
    // Adding them to Media Leads: their business, when it's known.
    const [business, setBusiness] = useState(r.business || '');
    // What they saw when the menu opened: a message or a decision that came in since isn't covered by what they pick.
    const [seen] = useState({ lastId: r.lastId, status: r.status });
    // Something changed first: closing the menu loads the page as it is now.
    const [stale, setStale] = useState(false);
    const close = () => (stale ? onDone({}) : onClose());
    // A step replaces the button that had the focus.
    const steps = useRef(step);
    useEffect(() => {
        if (steps.current !== step) document.querySelector('.lks-menu')?.focus({ preventScroll: true });
        steps.current = step;
    }, [step]);
    const first = shortName(r.name);
    const app = r.kind === 'application';
    const link = app ? '/admin/buildy/explorer/' + encodeURIComponent(r.id) : '/admin/buildy/inbox/' + encodeURIComponent(r.id);

    // `result`: what to tell the page, or a function of what the server answered.
    async function run(request, result, failed) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            const res = await request();
            onDone(typeof result === 'function' ? result(res) : result);
        } catch (err) {
            setBusy(false);
            if (err?.status === 409) setStale(true);
            setError(failed ? failed(err) : err?.status === 409 ? t('lks.menu.changed') : err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
        }
    }

    function pick(key) {
        setError('');
        if (STEPS.includes(key)) { setStep(key); return; }
        if (key === 'remind' || key === 'remindCall') { onClose(); open(link, key === 'remind' ? 'remind' : 'remindcall'); return; }
        if (key === 'replied' || key === 'needsReply') {
            const mark = (replied) => adminApi.setReplied(r.kind, r.id, replied, seen.lastId);
            run(() => mark(key === 'replied'), { notice: key === 'replied'
                ? { text: t('lks.menu.done.replied', { name: first }), undo: () => mark(false).then(() => ({ text: t('lks.menu.done.needsReply', { name: first }) })) }
                : t('lks.menu.done.needsReply', { name: first }) });
        }
        if (key === 'take') run(() => (app ? adminApi.takeOverExplorer(r.id) : adminApi.takeOverExplorerChat(r.id)), { notice: t('lks.menu.done.take') });
        if (key === 'handBack') run(() => (app ? adminApi.handBackExplorer(r.id) : adminApi.handBackExplorerChat(r.id)), (res) => ({ notice: handBackNotice(t, res, first) }), (err) => handBackError(t, err));
        if (key === 'archive') run(() => adminApi.archiveBuildy(r.kind, r.id, true), { notice: t('lks.menu.done.archive'), archived: true });
        if (key === 'unarchive') run(() => adminApi.archiveBuildy(r.kind, r.id, false), { notice: t('lks.menu.done.unarchive'), archived: false });
    }

    const back = <Btn variant="secondary" disabled={busy} onClick={() => (step === 'list' ? close() : setStep('list'))}>{t('lks.explorer.cancel')}</Btn>;
    let body;
    if (step === 'alert') {
        body = <AlertStep record={r} busy={busy} back={back} onSend={(to, note, names) => run(() => adminApi.alertBuildy(r.kind, r.id, to, note),
            { notice: t('lks.team.sent', { names }) })} />;
    } else if (step === 'status') {
        body = <><StatusChoices applicationId={r.id} status={seen.status} onPicked={onClose} /><div className="lk-actions">{back}</div></>;
    } else if (step === 'approveQuiet' || step === 'inviteQuiet') {
        const approving = step === 'approveQuiet';
        body = <div className="lks-menu-step">
            <p>{t(approving ? 'lks.menu.approveQuiet.text' : 'lks.menu.inviteQuiet.text', { name: first })}</p>
            <div className="lk-actions">
                <Btn disabled={busy} onClick={() => run(() => (approving ? adminApi.approveExplorer(r.id, { quiet: true, from: seen.status }) : adminApi.inviteExplorerToGroup(r.id, { quiet: true, from: seen.status })),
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
                <Btn className="lks-stop" icon={X} disabled={busy} onClick={() => run(() => adminApi.declineExplorer(r.id, note.trim(), { quiet: true, from: seen.status }),
                    { notice: t('lks.menu.done.declineQuiet', { name: first }), decided: true })}>{t('lks.menu.declineQuiet.confirm')}</Btn>
                {back}
            </div>
        </div>;
    } else if (step === 'toMedia') {
        body = <form className="lks-menu-step" noValidate onSubmit={(event) => {
            event.preventDefault();
            run(() => adminApi.mediaLeadFromChat(r.id, business.trim()).then((res) => navigate('/admin/buildy/media-leads/' + encodeURIComponent(res.id), { replace: pathname === link })), {});
        }}>
            <p>{t('lks.menu.toMedia.text', { name: first })}</p>
            <Field label={t('lks.menu.toMedia.business')} hint={t('lks.menu.toMedia.businessHint')} maxLength={120} autoComplete="off" value={business} disabled={busy}
                onChange={(e) => { setBusiness(e.target.value); setError(''); }} />
            <div className="lk-actions">
                <Btn type="submit" disabled={busy}>{t('lks.menu.toMedia.confirm')}</Btn>
                {back}
            </div>
        </form>;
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
                    const help = key === 'delete' ? t(app ? 'lks.menu.delete.helpApplication' : 'lks.menu.delete.helpChat')
                        : key === 'needsReply' && r.replied?.by ? t('lks.menu.needsReply.helpBy', { name: r.replied.by }) : t('lks.menu.' + key + '.help');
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
    return <BottomSheet title={title} onClose={close} className="lks-sheet lks-menu">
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
    const first = shortName(r.name);
    // Someone in the CRM who applied for Explorer: it opens their application.
    const what = r.applied ? 'Application' : { application: 'Application', person: 'Person', lead: 'Lead' }[r.kind] || 'Chat';
    const push = t('lks.menu.alert.push' + what, { me, name: r.name || first })
        + (note.trim() ? '\n“' + note.trim() + '”' : '');
    const toggle = (id) => setPicked((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
    const names = others.filter((a) => picked.includes(a.id)).map((a) => a.name || t('lks.menu.alert.noName')).join(', ');
    return <form className="lks-menu-step" onSubmit={(event) => { event.preventDefault(); if (picked.length && !busy) onSend(picked, note.trim(), names); }} noValidate>
        <p>{t('lks.menu.alert.lead' + what, { name: first })}</p>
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

/** "Alert a team member" on its own, from a page's Team actions or the CRM. `onDone(notice)`. */
export function AlertSheet({ record: r, onClose, onDone }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function send(to, note, names) {
        setBusy(true);
        setError('');
        try {
            await adminApi.alertBuildy(r.kind, r.id, to, note);
            onDone(t('lks.team.sent', { names }));
        } catch (err) {
            setBusy(false);
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
        }
    }
    return <BottomSheet title={t('lks.menu.alert.title')} onClose={onClose} className="lks-sheet lks-menu">
        <AlertStep record={r} busy={busy} onSend={send} back={<Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>} />
        {error && <StaffError>{error}</StaffError>}
    </BottomSheet>;
}

/**
 * A line saying what just happened (archived, alert sent…), for a few
 * seconds: the words, or { text, undo, warn }. `undo` puts it back, and may
 * answer with the next notice; `warn` is for something that didn't happen.
 */
export function useNotice() {
    const [notice, setNotice] = useState('');
    useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setNotice(''), notice.undo || notice.warn ? 12000 : 7000);
        return () => clearTimeout(timer);
    }, [notice]);
    return [notice, setNotice];
}

/** `onUndone(next notice)` after its Undo. It scrolls into view, for something done further down the page. */
export function Notice({ text: notice, onUndone }) {
    const { t } = useTranslation();
    const line = useRef(null);
    // The page as it is when Undo finishes: they may have picked another filter meanwhile.
    const undone = useRef(onUndone);
    undone.current = onUndone;
    const [undoing, setUndoing] = useState(false);
    useEffect(() => {
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (notice) line.current?.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
    }, [notice]);
    if (!notice) return null;
    const { text, undo, warn } = typeof notice === 'string' ? { text: notice } : notice;
    return <p ref={line} className={'lks-notice' + (warn ? ' lks-caution' : '')} role={warn ? 'alert' : 'status'}><span>{text}</span>
        {undo && <button type="button" className="lk-textlink" disabled={undoing} onClick={async () => {
            setUndoing(true);
            let next;
            try { next = await undo(); } catch { next = { text: t('lks.queue.failedAction'), warn: true }; }
            setUndoing(false);
            undone.current?.(next);
        }}>{t('lks.team.undo')}</button>}</p>;
}
