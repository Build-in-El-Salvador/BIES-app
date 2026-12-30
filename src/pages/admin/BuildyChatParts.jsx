import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Check, Clock, Send, UserRound } from 'lucide-react';
import { Btn, Field, STROKE } from '../../design/kit';
import buildyArt from '../../assets/buildy.webp';
import { StaffError, StaffNote, stamp } from './staffParts';
import { handBackError } from './BuildyMenu';

// Outgoing messages that didn't reach them (yet): their bubble says so.
const UNDELIVERED = ['held', 'not_sent', 'failed'];

/** Whether a WhatsApp message went out, in words ('' for one that did). */
export function deliveryText(t, delivery, error) {
    if (delivery === 'held') return t('lks.explorer.delivery.held');
    if (delivery === 'not_sent') return t('lks.explorer.delivery.notSent');
    if (delivery === 'failed') return error ? t('lks.explorer.delivery.failed', { error }) : t('lks.explorer.delivery.failedPlain');
    return '';
}

/**
 * A WhatsApp chat on the BIES number: the person on the right; Buildy, the
 * team (from the app, with who wrote it, or from the phone) and the WhatsApp
 * Business app's automatic replies on the left.
 */
export function ChatThread({ messages, contactName, lang }) {
    const { t } = useTranslation();
    if (!messages?.length) return <StaffNote>{t('lks.explorer.noMessages')}</StaffNote>;
    const when = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return <ol className="lks-thread">
        {messages.map((m) => {
            const author = m.direction === 'in' ? 'applicant' : m.author === 'team' ? 'team' : m.author === 'auto' ? 'auto' : 'buildy';
            const note = m.direction === 'out' && UNDELIVERED.includes(m.delivery) ? deliveryText(t, m.delivery, m.error) : '';
            const date = new Date(m.createdAt);
            const who = author === 'applicant' ? contactName
                : author === 'team' && m.sentBy ? t('lks.explorer.who.teamBy', { name: m.sentBy }) : t('lks.explorer.who.' + author);
            return <li key={m.id} className={'lks-msg lks-msg-' + (author === 'auto' ? 'team' : author)}>
                {author === 'buildy' && <img src={buildyArt} alt="" />}
                <div>
                    <span className="lks-msg-who">{who}
                        {!Number.isNaN(date.getTime()) && <time dateTime={m.createdAt}>{when.format(date)}</time>}</span>
                    <p>{m.body}</p>
                    {note && <small className={'lks-msg-delivery' + (m.delivery === 'failed' ? ' lks-failed' : '')}>{note}</small>}
                </div>
            </li>;
        })}
    </ol>;
}

/**
 * Write a WhatsApp message from the app. Within 24 hours of their last
 * message it goes out at once. After that, `closed` says what happens instead
 * (held for their next message, or reply from the phone); `blocked` turns
 * the box off. `last` is the chat's last message. While the chat needs a
 * reply, `onReplied(true, its id)` marks it as
 * replied without sending anything; `replied` ({ by }) is that mark, and
 * `onReplied(false)` takes it back. `onRemind` opens the reminder to book the
 * call, when there's one to send; `remindedAt` is the last one.
 */
export function Composer({ windowOpen, closed, blocked = false, hint, onSend, last, needsReply = false, replied = null, onReplied, onRemind, remindedAt }) {
    const { t, i18n } = useTranslation();
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState('');
    const body = text.trim();
    const off = blocked && !windowOpen;
    // It was accepted, and then it failed: its bubble says so, and this no longer says it went.
    const lost = last?.direction === 'out' && last.delivery === 'failed';
    // Nor once they've written again: how it went is on its bubble from then on.
    useEffect(() => { if (lost || last?.direction === 'in') setResult(''); }, [lost, last?.id]);
    // The 24 hours ran out while they were writing: the line under the box says so now.
    useEffect(() => { if (off) setError(''); }, [off]);

    async function submit(event) {
        event.preventDefault();
        if (busy || !body || off) return;
        setBusy(true);
        setError('');
        setResult('');
        try {
            const res = await onSend(body);
            setText('');
            setResult(deliveryText(t, res?.delivery, res?.error) || t('lks.explorer.delivery.sent'));
        } catch (err) {
            setError(err?.status === 409 && err.data?.error === 'window_closed' ? t('lks.inbox.windowClosedPhone')
                : err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
        } finally {
            setBusy(false);
        }
    }

    async function mark(next) {
        if (busy) return;
        setBusy(true);
        setError('');
        setResult('');
        try {
            await onReplied(next, last?.id);
        } catch (err) {
            setError(t(err?.status === 409 ? 'lks.inbox.repliedChanged' : 'lks.queue.failedAction'));
        } finally {
            setBusy(false);
        }
    }

    return <form className="lks-form lks-composer" onSubmit={submit} noValidate>
        <Field label={t('lks.inbox.reply')} hint={hint} as="textarea" rows={3} maxLength={4096} value={text}
            disabled={busy || off} placeholder={t('lks.inbox.replyPlaceholder')}
            onChange={(e) => { setText(e.target.value); setError(''); setResult(''); }} />
        <StaffNote>{windowOpen ? t('lks.inbox.windowOpen') : closed}</StaffNote>
        {error && <StaffError>{error}</StaffError>}
        {result && !lost && <p className="lk-meta" role="status">{result}</p>}
        <div className="lks-send-row">
            <Btn type="submit" icon={Send} disabled={busy || !body || off}>{t('lks.inbox.send')}</Btn>
            {needsReply && onReplied && <Btn variant="secondary" disabled={busy} onClick={() => mark(true)}>{t('lks.inbox.markReplied')}</Btn>}
            {onRemind && <Btn className="lks-nudge" icon={Clock} aria-haspopup="dialog" disabled={busy} onClick={onRemind}>{t('lks.callReminder.button')}</Btn>}
        </div>
        {replied && <p className="lks-replied" role="status"><Check strokeWidth={STROKE} aria-hidden="true" />
            <span>{replied.by ? t('lks.inbox.repliedBy', { name: replied.by }) : t('lks.inbox.replied')}</span>
            {onReplied && <button type="button" className="lk-textlink" disabled={busy} onClick={() => mark(false)}>{t('lks.team.undo')}</button>}</p>}
        {onRemind && remindedAt && <p className="lk-meta">{t('lks.callReminder.last', { when: stamp(remindedAt, t, i18n.language, true) })}</p>}
    </form>;
}

/**
 * Reload when a WhatsApp chat changes on the server, so staff watch it as it
 * happens: admins hear about every change over the app's live connection
 * (AuthContext, "bies:buildy-chat"). `match` picks this screen's chat; leave
 * it out to hear about all of them.
 */
export function useBuildyLive(reload, match) {
    const latest = useRef({ reload, match });
    latest.current = { reload, match };
    useEffect(() => {
        let timer = null;
        const changed = (event) => {
            const { match: wanted } = latest.current;
            if (wanted && !wanted(event.detail || {})) return;
            clearTimeout(timer);
            timer = setTimeout(() => latest.current.reload(), 250);
        };
        window.addEventListener('bies:buildy-chat', changed);
        return () => { clearTimeout(timer); window.removeEventListener('bies:buildy-chat', changed); };
    }, []);
}

/**
 * Who has the chat: Buildy, with Hand off to staff, or the team, with Hand
 * back to Buildy when Buildy can carry on. `take` and `back` ask the server;
 * `showStaff` shows the team's line even when Buildy can't take the chat back.
 * `onHandedBack(answer)`: what handing back came to (BuildyMenu's handBackNotice).
 */
export function Handling({ buildyTalking, showStaff, withStaffBy, canHandBack, buildyText, take, back, onChange, onHandedBack }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    if (!buildyTalking && !showStaff && !canHandBack) return null;
    async function act(request, done) {
        setBusy(true);
        setError('');
        try {
            const res = await request();
            done?.(res);
        } catch (err) {
            setError(handBackError(t, err));
        } finally {
            setBusy(false);
            onChange();
        }
    }
    return <div className="lks-handling">
        <StaffNote>{buildyTalking ? buildyText
            : [withStaffBy ? t('lks.inbox.staffTalkingBy', { name: withStaffBy }) : t('lks.inbox.staffTalking'), canHandBack && t('lks.inbox.handBackHint')].filter(Boolean).join(' ')}</StaffNote>
        {error && <StaffError>{error}</StaffError>}
        <div className="lk-actions">
            {buildyTalking && <Btn variant="secondary" icon={UserRound} disabled={busy} onClick={() => act(take)}>{t('lks.inbox.takeOver')}</Btn>}
            {canHandBack && <Btn variant="secondary" icon={Bot} disabled={busy} onClick={() => act(back, onHandedBack)}>{t(busy ? 'lks.inbox.handingBack' : 'lks.inbox.handBack')}</Btn>}
        </div>
    </div>;
}

/** A sponsorship or media enquiry: what Buildy asked them, for whoever calls them back. */
/** Someone who asked to talk to the team: the topic they picked, and what they wrote. */
export function RequestCard({ request }) {
    const { t } = useTranslation();
    if (!request) return null;
    return <div className="lks-callout lks-lead">
        <strong>{t('lks.inbox.request.title', { topic: t('lks.inbox.request.topics.' + request.topic) })}</strong>
        {request.details && <dl><div><dt>{t('lks.inbox.request.details')}</dt><dd>{request.details}</dd></div></dl>}
    </div>;
}

export function LeadCard({ lead }) {
    const { t } = useTranslation();
    if (!lead) return null;
    const rows = [[t('lks.inbox.lead.company'), lead.company], [t('lks.inbox.lead.idea'), lead.idea]].filter(([, value]) => value);
    return <div className="lks-callout lks-lead">
        <strong>{t('lks.inbox.lead.' + (lead.topic === 'media' ? 'media' : 'sponsor'))}</strong>
        {rows.length > 0 && <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
        <p>{t(lead.linkSent ? 'lks.inbox.lead.linkSent' : 'lks.inbox.lead.noLink')}</p>
    </div>;
}
