import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, Check, Clock, Reply } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, SectionHead, STROKE } from '../../design/kit';
import { StaffError, stamp } from './staffParts';
import { AlertSheet, Notice, useNotice } from './BuildyMenu';

/*
 * Team actions (server/src/services/teamActions.service.ts): an admin alerts
 * others about someone, and they answer each other there. `actions` are the
 * page's threads as its request sends them; a thread's `mine` is the message
 * waiting for me. Nothing here goes to the person it's about.
 */

/** "Ana", "Ana and Leo", with me as "you" (`object`: after "by" or "for", which Spanish words differently). */
const people = (t, list, lang, object = false) => new Intl.ListFormat(lang, { type: 'conjunction' })
    .format(list.map((p) => (p.me ? t(object ? 'lks.team.youObject' : 'lks.team.you') : p.name || t('lks.menu.alert.someone'))));
const start = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * What I can do in a thread: mark it as done (with Undo), or answer. `say`
 * shows what happened, `onChange` reloads the page.
 */
function useThread({ lang, onChange, say }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function act(request, notice) {
        if (busy) return false;
        setBusy(true);
        setError('');
        try {
            await request();
            say(notice);
            onChange();
            return true;
        } catch (err) {
            setError(err?.data?.error === 'no_admin' ? t('lks.team.noAdmin') : err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            return false;
        } finally {
            setBusy(false);
        }
    }
    return {
        busy, error,
        tick: (id) => act(() => adminApi.setAlertDone(id, true),
            { text: t('lks.team.ticked'), undo: () => adminApi.setAlertDone(id, false).then(() => '') }),
        send: (reply, note) => act(() => adminApi.replyToAlert(reply.id, note), t('lks.team.sent', { names: people(t, reply.to, lang) })),
    };
}

/** `onSend({ id, to }, note)`: an answer to the message that was there when they started writing, whoever writes meanwhile. */
function ReplyForm({ thread, lang, busy, onSend, onCancel }) {
    const { t } = useTranslation();
    const [text, setText] = useState('');
    const [reply] = useState(() => ({ id: thread.mine || thread.items.at(-1).id, to: thread.replyTo }));
    const to = people(t, reply.to, lang);
    return <form className="lks-team-reply" onSubmit={(event) => { event.preventDefault(); if (text.trim() && !busy) onSend(reply, text.trim()); }}>
        <textarea rows={2} maxLength={300} value={text} disabled={busy} autoFocus aria-label={t('lks.team.replyTo', { names: to })}
            placeholder={t('lks.team.replyTo', { names: to }) + '…'} onChange={(event) => setText(event.target.value)} />
        <div className="lk-actions">
            <Btn type="submit" disabled={busy || !text.trim()}>{t('lks.team.send')}</Btn>
            <Btn variant="secondary" disabled={busy} onClick={onCancel}>{t('lks.explorer.cancel')}</Btn>
        </div>
    </form>;
}

/** At the top of the page, only for whoever it's waiting on: who needs them, what they said, and Reply or Done. */
export function AlertBoxes({ actions, lang, onChange, setNotice }) {
    const waiting = (actions || []).filter((thread) => thread.mine);
    return waiting.map((thread) => <AlertBox key={thread.id} thread={thread} lang={lang} onChange={onChange} setNotice={setNotice} />);
}

function AlertBox({ thread, lang, onChange, setNotice }) {
    const { t } = useTranslation();
    const [replying, setReplying] = useState(false);
    const { busy, error, tick, send } = useThread({ lang, onChange, say: setNotice });
    const at = Math.max(0, thread.items.findIndex((i) => i.id === thread.mine));
    const item = thread.items[at];
    const before = thread.items[at - 1];
    const name = item.by.name || t('lks.menu.alert.someone');
    return <section className="lks-alertbox" aria-label={t('lks.team.alertFrom', { name })}>
        <div className="lks-alert-head">
            <Bell strokeWidth={STROKE} aria-hidden="true" />
            <div>
                <strong>{t(before ? 'lks.team.repliedToYou' : 'lks.team.needsYou', { name })}</strong>
                <small>{stamp(item.at, t, lang)}</small>
            </div>
            <button type="button" className="lks-alert-key" aria-label={t('lks.team.replyTo', { names: name })} title={t('lks.team.reply')} aria-expanded={replying}
                disabled={busy} onClick={() => setReplying((now) => !now)}><span><Reply strokeWidth={STROKE} aria-hidden="true" /></span></button>
            <button type="button" className="lks-alert-key lks-ok" aria-label={t('lks.team.done')} title={t('lks.team.done')}
                disabled={busy} onClick={() => tick(thread.mine)}><span><Check strokeWidth={2.4} aria-hidden="true" /></span></button>
        </div>
        {before?.note && <p className="lks-alert-was">{before.by.me ? start(t('lks.team.you')) : before.by.name}: “{before.note}”</p>}
        <p>{item.note || t('lks.team.look')}</p>
        {replying && <ReplyForm thread={thread} lang={lang} busy={busy} onCancel={() => setReplying(false)}
            onSend={async (reply, note) => { if (await send(reply, note)) setReplying(false); }} />}
        {error && <StaffError>{error}</StaffError>}
    </section>;
}

/**
 * The section at the bottom of the page: every alert about this person and
 * the answers, newest first, and Alert a team member. `record`: { kind
 * (application | enquiry | person), id, name }.
 */
export function TeamActions({ actions, record, first, lang, onChange }) {
    const { t } = useTranslation();
    const [alerting, setAlerting] = useState(false);
    const [notice, setNotice] = useNotice();
    return <>
        <SectionHead title={t('lks.team.title')} />
        <p className="lk-meta lks-team-lede">{/^[+\d]/.test(first) ? t('lks.team.ledeNoName') : t('lks.team.lede', { name: first })}</p>
        <Notice text={notice} onUndone={(next) => { setNotice(next || ''); onChange(); }} />
        {actions?.length ? actions.map((thread) => <Thread key={thread.id} thread={thread} lang={lang} onChange={onChange} setNotice={setNotice} />)
            : <p className="lk-groupbox lks-team-none">{t('lks.team.none')}</p>}
        <div className="lk-actions">
            <Btn variant="secondary" icon={Bell} aria-haspopup="dialog" onClick={() => setAlerting(true)}>{t('lks.team.alert')}</Btn>
        </div>
        {alerting && <AlertSheet record={record} onClose={() => setAlerting(false)} onDone={(text) => { setAlerting(false); setNotice(text); onChange(); }} />}
    </>;
}

function Thread({ thread, lang, onChange, setNotice }) {
    const { t } = useTranslation();
    const [replying, setReplying] = useState(false);
    const { busy, error, tick, send } = useThread({ lang, onChange, say: setNotice });
    const { waiting, done } = thread;
    return <div className="lk-groupbox lks-thread-box">
        <ol>{thread.items.map((item) => <li key={item.id}>
            <strong>{start(people(t, [item.by], lang)) + ' → ' + people(t, item.to, lang)}</strong> <small>{stamp(item.at, t, lang)}</small>
            <p>{item.note || t('lks.team.look')}</p>
        </li>)}</ol>
        <div className="lks-thread-foot">
            {waiting.length ? <span><Clock strokeWidth={STROKE} aria-hidden="true" />{t('lks.team.waiting', { names: people(t, waiting, lang, true) })}</span>
                : <span className="lks-ok"><Check strokeWidth={STROKE} aria-hidden="true" />{done ? t('lks.team.doneBy', { name: people(t, [done.by], lang, true), when: stamp(done.at, t, lang, true) }) : t('lks.team.doneState')}</span>}
            <div>
                {thread.replyTo.length > 0 && <button type="button" className="lk-textlink" disabled={busy} aria-expanded={replying} onClick={() => setReplying((now) => !now)}>{t('lks.team.reply')}</button>}
                {thread.mine && <button type="button" className="lk-textlink" disabled={busy} onClick={() => tick(thread.mine)}>{t('lks.team.done')}</button>}
            </div>
        </div>
        {replying && <ReplyForm thread={thread} lang={lang} busy={busy} onCancel={() => setReplying(false)}
            onSend={async (reply, note) => { if (await send(reply, note)) setReplying(false); }} />}
        {error && <StaffError>{error}</StaffError>}
    </div>;
}
