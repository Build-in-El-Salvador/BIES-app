import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Send, X } from 'lucide-react';
import { Btn, Field, Switch } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { StaffError, StaffNote, dayLabel, stamp } from './staffParts';
import { deliveryText } from './BuildyChatParts';
import { followUpDay, svDay } from './FollowUpParts';

/*
 * The sheets for deciding about someone and reminding them, for Staff →
 * Buildy's pages: "Not yet", Decline, and the reminder to book their call.
 * Each takes the person ({ name, first, windowOpen }, and for a media lead
 * `theirLanguage`: the message is in it, and `neverWrote`), its standard messages,
 * and `onSubmit(decision)`, which asks the server; `onDone(answer)` gets what
 * it said, or { conflict: true } when someone else decided first.
 */

/** What's wrong with a message staff rewrote, or '' when it can go (as the server checks it). The link it carries stays in it. */
export function messageProblem(t, text, link) {
    const body = text.trim();
    if (!body) return t('lks.explorer.message.empty');
    if (body.length > 4096) return t('lks.explorer.message.tooLong');
    if (link && !body.includes(link)) return t('lks.explorer.message.keepLink', { link });
    return '';
}

// Why "Not yet" (server: crm.service NOT_YET_CODES), and how long until the team checks in, unless they pick a day.
export const NOT_YET_REASONS = ['moving_later', 'event_first', 'not_paying', 'other'];
const CHECK_IN_DAYS = { moving_later: 90, event_first: 30, not_paying: 60, other: 90 };
const EXPLORER_REASONS = { days: CHECK_IN_DAYS, words: 'lks.notYet.reasons.', lede: 'lks.notYet.lede', reminds: 'lks.notYet.checkInHint' };

/** What saving "Not yet" came to, as a notice: whether the message went, or `conflict` when someone else decided first. */
export function notYetNotice(t, result, conflict) {
    if (result.conflict) return { text: conflict, warn: true };
    const problem = ['not_sent', 'failed'].includes(result.delivery);
    const sent = result.delivery === 'none' || !result.delivery ? t('lks.notYet.saved.none') : result.delivery === 'held' ? t('lks.notYet.saved.held')
        : problem ? deliveryText(t, result.delivery, result.error) + '.' : t('lks.notYet.saved.sent');
    return { text: [t('lks.notYet.saved.done'), sent, result.followUpError].filter(Boolean).join(' '), warn: Boolean(result.followUpError) || problem };
}

/** What the reminder to book their call came to, as a notice. */
export function callReminderNotice(t, result, name) {
    const problem = result?.conflict ? t(result.already ? 'lks.callReminder.already' : 'lks.callReminder.changed') : deliveryText(t, result?.delivery, result?.error);
    return problem ? { text: problem, warn: true } : t('lks.callReminder.sent', { name });
}

/** Sends the sheet's decision: busy, what went wrong, and the conflict when someone else got there first. */
function useSubmit(onSubmit, onDone) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function submit(decision) {
        setBusy(true);
        setError('');
        try {
            const res = await onSubmit(decision);
            onDone({ ...res, delivery: res?.delivery, error: res?.error || '' });
        } catch (err) {
            if (err?.status === 409) { onDone({ conflict: true }); return; }
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }
    return { busy, error, setError, submit };
}

/** "Send a message on WhatsApp", and the message, theirs to rewrite (`standard` to start from). */
function MessagePart({ person, sending, setSending, standard, message, setMessage, problem, busy }) {
    const { t, i18n } = useTranslation();
    const label = t('lks.notYet.send');
    return <>
        <label className="lks-crm-filter lks-sheet-switch">
            <Switch checked={sending} disabled={busy} onChange={setSending} label={label} />
            <span>{label}</span>
        </label>
        {sending ? <>
            <Field className="lks-message" label={t('lks.explorer.message.label')} as="textarea" rows={7} maxLength={4096}
                value={message ?? standard} disabled={busy} onChange={(e) => setMessage(e.target.value)} />
            <div className="lks-message-tools">
                <span className="lks-message-problem" role="status">{problem}</span>
                {message !== null && message !== standard && <button type="button" className="lk-textlink" disabled={busy} onClick={() => setMessage(null)}>{t('lks.explorer.message.reset')}</button>}
            </div>
            {!person.theirLanguage && !i18n.language?.startsWith('en') && <StaffNote>{t('lks.explorer.english')}</StaffNote>}
            <StaffNote>{t(person.windowOpen ? 'lks.notYet.sendsNow' : person.neverWrote ? 'lks.leads.neverWrote' : 'lks.notYet.sendsLater')}</StaffNote>
        </> : <StaffNote>{t('lks.notYet.sendsNothing', { name: person.first })}</StaffNote>}
    </>;
}

/**
 * "Not yet": not a fit now, but could be later. Why, the day the team is
 * reminded to check in (Buildy's `suggestion` from the call, { on, why }, when
 * it read one), a WhatsApp message (on to start with unless `called`: they've
 * usually been told on the call) and a note for the team. `messages` has one
 * for each reason; `more` is anything else worth knowing. `reasons`: the codes
 * (each with its `days` until the check-in) and their words, for Media Leads.
 */
export function NotYetSheet({ person, messages, reasons = EXPLORER_REASONS, called = false, suggestion, more, onSubmit, onClose, onDone }) {
    const { t, i18n } = useTranslation();
    const codes = Object.keys(reasons.days);
    const [code, setCode] = useState(codes[0]);
    // null: the day that goes with the reason.
    const [day, setDay] = useState(null);
    const [sending, setSending] = useState(!called);
    const [message, setMessage] = useState(null);
    const [note, setNote] = useState('');
    const { busy, error, setError, submit } = useSubmit(onSubmit, onDone);
    const first = svDay(0), last = svDay(365);
    const suggested = suggestion?.on >= first && suggestion.on <= last ? suggestion : null;
    const on = day ?? suggested?.on ?? svDay(reasons.days[code]);
    const standard = messages[code];
    const problem = sending ? messageProblem(t, message ?? standard, '') : '';
    const noteNeeded = code === 'other' && note.trim().length < 3;
    const badDay = Boolean(on) && (on < first || on > last);
    const change = (set) => (value) => { set(value); setError(''); };

    function send(event) {
        event.preventDefault();
        if (busy || problem || noteNeeded || badDay) return;
        submit({
            code, note: note.trim(), ...(sending ? { message: (message ?? standard).trim() } : { quiet: true }),
            ...(on ? { followUp: { on, ...(suggested && on === suggested.on && suggested.why ? { note: suggested.why } : {}) } } : {}),
        });
    }

    return <BottomSheet title={t('lks.notYet.title', { name: person.name })} onClose={onClose} className="lks-sheet">
        <form onSubmit={send} noValidate>
            <p className="lk-meta lks-sheet-lede">{t(reasons.lede)}</p>
            <fieldset className="lks-crm-stages lks-why">
                <legend>{t('lks.notYet.why')}</legend>
                {codes.map((key) => <label key={key} className="lks-crm-stage">
                    <input type="radio" name="why" checked={code === key} disabled={busy} onChange={() => { setCode(key); setError(''); }} />
                    <span><strong>{t(reasons.words + key)}</strong></span>
                </label>)}
            </fieldset>
            <Field label={t('lks.notYet.checkIn')} hint={on && !badDay ? followUpDay(on, i18n.language) : undefined} type="date" min={first} max={last}
                value={on} disabled={busy} onChange={(e) => change(setDay)(e.target.value)} />
            <p className="lk-meta">{badDay ? t('lks.notYet.badDay') : !on ? t('lks.notYet.noDay')
                : suggested && on === suggested.on ? t('lks.notYet.suggested') + (suggested.why ? ' ' + suggested.why : '') : t(reasons.reminds)}</p>
            <MessagePart person={person} sending={sending} setSending={change(setSending)} standard={standard} message={message} setMessage={change(setMessage)} problem={problem} busy={busy} />
            <Field label={t('lks.explorer.declineSheet.note')} hint={t(code === 'other' ? 'lks.notYet.noteNeeded' : 'lks.notYet.noteHint')} as="textarea" rows={2} maxLength={550}
                value={note} disabled={busy} onChange={(e) => change(setNote)(e.target.value)} />
            {more && <StaffNote>{more}</StaffNote>}
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" disabled={busy || Boolean(problem) || noteNeeded || badDay}>{t('lks.notYet.submit')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}

/**
 * Decline: for people who aren't a fit. A WhatsApp message (on to start with
 * unless `called`), all of it theirs to rewrite, and a note for the team.
 */
export function DeclineSheet({ person, standard, lede = 'lks.explorer.declineSheet.lede', called = false, more, onSubmit, onClose, onDone }) {
    const { t } = useTranslation();
    const [sending, setSending] = useState(!called);
    const [message, setMessage] = useState(null);
    const [note, setNote] = useState('');
    const { busy, error, setError, submit } = useSubmit(onSubmit, onDone);
    const problem = sending ? messageProblem(t, message ?? standard, '') : '';
    const change = (set) => (value) => { set(value); setError(''); };

    function send(event) {
        event.preventDefault();
        if (busy || problem) return;
        submit({ note: note.trim(), message: sending ? (message ?? standard).trim() : null });
    }

    return <BottomSheet title={t('lks.explorer.declineTitle', { name: person.name })} onClose={onClose} className="lks-sheet">
        <form onSubmit={send} noValidate>
            <p className="lk-meta lks-sheet-lede">{t(lede)}</p>
            <MessagePart person={person} sending={sending} setSending={change(setSending)} standard={standard} message={message} setMessage={change(setMessage)} problem={problem} busy={busy} />
            <Field label={t('lks.explorer.declineSheet.note')} hint={t('lks.notYet.noteHint')} as="textarea" rows={2} maxLength={550}
                value={note} disabled={busy} onChange={(e) => change(setNote)(e.target.value)} />
            {more && <StaffNote>{more}</StaffNote>}
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" className="lks-stop" icon={X} disabled={busy || Boolean(problem)}>{t(sending ? 'lks.explorer.declineSend' : 'lks.explorer.decline')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}

/**
 * A reminder to book their call. While WhatsApp's 24 hours are open, the
 * whole message can be rewritten; after that it's the text Meta approved, as
 * it is. `reminder`: { at (the last one), language, link, en, es };
 * `lastInAt`: when they last wrote; `linkSentAt`: when the call link went;
 * `ready`: whether the approved template is set up (null while it loads).
 * `onSubmit({ language, text, seen })`: text only when it can be rewritten;
 * `seen` is how many reminders had gone when the sheet opened.
 */
export function CallReminderSheet({ person, reminder, lastInAt, linkSentAt, ready, onSubmit, onClose, onDone }) {
    const { t, i18n } = useTranslation();
    const [language, setLanguage] = useState(reminder.language);
    const [message, setMessage] = useState(null);
    // The 24 hours ran out while the sheet was open.
    const [ranOut, setRanOut] = useState(false);
    const [noTemplate, setNoTemplate] = useState(false);
    const [seen] = useState(reminder.count);
    // They wrote again: another 24 hours.
    useEffect(() => { setRanOut(false); setNoTemplate(false); }, [lastInAt]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const lang = i18n.language;
    const open = person.windowOpen && !ranOut;
    const standard = reminder[language];
    const text = message ?? standard;
    const missing = !open && (noTemplate || ready === false);
    const days = Math.max(1, Math.floor((Date.now() - new Date(lastInAt).getTime()) / 864e5));

    async function send(event) {
        event.preventDefault();
        if (busy || missing || (open && !text.trim()) || (!open && ready === null)) return;
        setBusy(true);
        setError('');
        try {
            onDone(await onSubmit({ language, seen, ...(open ? { text: text.trim() } : {}) }));
        } catch (err) {
            setBusy(false);
            if (err?.status === 409 && err.data?.error === 'window_closed') { setRanOut(true); return; }
            if (err?.status === 409) { onDone({ conflict: true, already: err.data?.error === 'already_reminded' }); return; }
            if (err?.status === 422 && err.data?.error === 'no_call_link') { setError(t('lks.leads.noLink')); return; }
            // The 24 hours ran out, and there's no approved text to send instead.
            if (err?.status === 422) { setRanOut(true); setNoTemplate(true); return; }
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
        }
    }

    const sentOn = linkSentAt ? dayLabel(linkSentAt, t, lang) : '';
    const midDay = [t('lks.dates.today'), t('lks.dates.yesterday')].includes(sentOn) ? sentOn.toLowerCase() : sentOn;
    return <BottomSheet title={t('lks.callReminder.title', { name: person.first })} onClose={onClose} className="lks-sheet">
        <form onSubmit={send} noValidate>
            <p className="lk-meta lks-sheet-lede">{[sentOn && t('lks.callReminder.linkSent', { when: midDay }), t('lks.callReminder.notBooked')].filter(Boolean).join(' · ')}</p>
            {reminder.at && <p className="lks-warnline"><span>{t('lks.callReminder.last', { when: stamp(reminder.at, t, lang, true) })}. {lastInAt && new Date(lastInAt) > new Date(reminder.at)
                ? t('lks.callReminder.wroteSince', { name: person.first }) : t('lks.callReminder.noAnswer')}</span></p>}
            <div className="lk-seg lks-languages" role="group" aria-label={t('lks.explorer.fields.language')}>
                {[['en', 'English'], ['es', 'Español']].map(([key, label]) => <button key={key} type="button" lang={key} aria-pressed={language === key} disabled={busy}
                    onClick={() => { if (key !== language) { setLanguage(key); setMessage(null); } }}>{label}</button>)}
            </div>
            {open ? <>
                <Field className="lks-message" label={t('lks.explorer.message.label')} as="textarea" rows={12} maxLength={4096} lang={language}
                    value={text} disabled={busy} onChange={(e) => { setMessage(e.target.value); setError(''); }} />
                <div className="lks-message-tools">
                    <span className="lks-message-problem" role="status">{!text.trim() ? t('lks.explorer.message.empty') : !text.includes(reminder.link) ? t('lks.callReminder.noLink') : ''}</span>
                    {message !== null && message !== standard && <button type="button" className="lk-textlink" disabled={busy} onClick={() => setMessage(null)}>{t('lks.callReminder.standard')}</button>}
                </div>
                <StaffNote>{t('lks.explorer.windowOpen')}</StaffNote>
            </> : <>
                <div className="lks-preview"><span>{t('lks.callReminder.preview')}</span><p lang={language}>{standard}</p></div>
                {missing ? <StaffError>{t('lks.callReminder.noTemplate')}</StaffError>
                    : <StaffNote>{t('lks.callReminder.late', { name: person.first, count: days })}</StaffNote>}
            </>}
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" className="lks-nudge" icon={Send} disabled={busy || missing || (open ? !text.trim() : ready === null)}>{t('lks.callReminder.button')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}
