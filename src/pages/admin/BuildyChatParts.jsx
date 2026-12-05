import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Send } from 'lucide-react';
import { Btn, Field } from '../../design/kit';
import buildyArt from '../../assets/buildy.webp';
import { StaffError, StaffNote } from './staffParts';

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
 * the box off.
 */
export function Composer({ windowOpen, closed, blocked = false, hint, onSend }) {
    const { t } = useTranslation();
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState('');
    const body = text.trim();
    const off = blocked && !windowOpen;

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

    return <form className="lks-form lks-composer" onSubmit={submit} noValidate>
        <Field label={t('lks.inbox.reply')} hint={hint} as="textarea" rows={3} maxLength={4096} value={text}
            disabled={busy || off} placeholder={t('lks.inbox.replyPlaceholder')}
            onChange={(e) => { setText(e.target.value); setError(''); setResult(''); }} />
        <StaffNote>{windowOpen ? t('lks.inbox.windowOpen') : closed}</StaffNote>
        {error && <StaffError>{error}</StaffError>}
        {result && <p className="lk-meta" role="status">{result}</p>}
        <Btn type="submit" icon={Send} disabled={busy || !body || off}>{t('lks.inbox.send')}</Btn>
    </form>;
}
