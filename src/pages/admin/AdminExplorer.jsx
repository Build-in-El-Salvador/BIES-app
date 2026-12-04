import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, Inbox, Search, Send, UserRound, X, Bot } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Empty, Field, GroupBox, PageTitle, Row, SectionHead, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import buildyArt from '../../assets/buildy.webp';
import { copyText } from '../../utils/clipboard';
import { StaffError, StaffNote, StaffQueue, dayLabel, fullDate, useDebounced } from './staffParts';
import { AgreementChart, DecisionLog } from './BuildyScoreReport';
import { ChatThread, Composer, deliveryText } from './BuildyChatParts';

const FILTERS = ['review', 'decided', 'all'];
const TONES = { interview: 'ongoing', withStaff: 'warm', review: 'warm', approved: 'good', invited: 'good', declined: 'declined' };
const FIT_TONES = { strong: 'good', good: 'good', unclear: 'warm', weak: 'declined' };
const LIST = '/admin/buildy/explorer';
export const SCORE_PAGE = LIST + '/score';

/** An application's status as its pill: [label, tone]. Approved and invited to the group shows as invited; an interview staff took over, as with staff. */
export const statusTag = (t, status, groupInvited = false, withStaff = false) => {
    const shown = status === 'approved' && groupInvited ? 'invited' : status === 'interview' && withStaff ? 'withStaff' : status;
    return [t('lks.explorer.status.' + shown, { defaultValue: shown }), TONES[shown]];
};

/** Buildy's notes are lowercase: "i run a surf school in el salvador" reads "I run a surf school in El Salvador". */
const tidy = (value) => String(value || '').trim().replace(/\bi\b/g, 'I').replace(/\bel salvador\b/gi, 'El Salvador').replace(/'/g, '’');
export function sentence(value) {
    const text = tidy(value);
    return text ? text[0].toUpperCase() + text.slice(1) : '';
}
const summaryLine = (summary) => String(summary || '').split(' · ').map(sentence).filter(Boolean).join(' · ');

// What the server sends (server/src/services/explorerInterview.ts callInviteText,
// groupInviteText and declineText), for the preview. Buildy writes to applicants in English.
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || name;
const callMessage = (name, link, callWith) => 'Hi ' + firstName(name) + '! We think you’re a great fit for the BIES community. Here’s your link to book a short call with '
    + (String(callWith || '').trim() || 'the BIES team') + ':\n' + link
    + '\n\nPick any time that works for you. We look forward to learning more about you and exploring how you can be part of the BIES community!';
const groupMessage = (name, link) => 'Welcome to Explorer, ' + firstName(name) + '! Here’s your invitation to Builders in El Salvador, the BIES community WhatsApp group:\n' + link
    + '\n\nA group admin approves new members, so your request to join may take a little while.';
const declineMessage = (name, reason) => 'Hi ' + firstName(name) + ', thanks for telling us about yourself. We’ve reviewed your application'
    + ' and decided to decline Explorer membership for now.\n\n' + reason + '\n\nYou’re welcome to apply again if your circumstances change.';


/**
 * Staff → Buildy → Explorer applications: the applicants Buildy interviewed
 * on WhatsApp. The queue is /admin/buildy/explorer (?show=review|decided|all,
 * &q=), and each application a page of its own, /admin/buildy/explorer/:id,
 * which admins' notifications link to. /admin/buildy/explorer/score is how
 * often Buildy's calls matched the team's decisions.
 */
export default function AdminExplorer() {
    return <Routes>
        <Route index element={<ExplorerQueue />} />
        <Route path="score" element={<BuildyScore />} />
        <Route path=":id" element={<ExplorerApplicationRoute />} />
        <Route path="*" element={<Navigate to={LIST} replace />} />
    </Routes>;
}

function ExplorerQueue() {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const filter = FILTERS.includes(params.get('show')) ? params.get('show') : 'review';
    const [search, setSearch] = useState(params.get('q') || '');
    const q = useDebounced(search.trim());
    const [data, setData] = useState({ applications: [], counts: null, status: 'loading' });
    const ask = useRef(0);

    const load = useCallback(async () => {
        const n = ++ask.current;
        setData((d) => ({ ...d, status: 'loading' }));
        try {
            const res = await adminApi.explorerApplications({ filter, q });
            if (n === ask.current) setData({ applications: res?.applications || [], counts: res?.counts || null, status: 'ready' });
        } catch {
            if (n === ask.current) setData((d) => ({ ...d, status: 'error' }));
        }
    }, [filter, q]);
    useEffect(() => { load(); }, [load]);

    // The queue and the search stay in the address, so Back from an application returns to them.
    const remember = (changes) => setParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value); else next.delete(key);
        }
        return next;
    }, { replace: true });
    useEffect(() => { if ((params.get('q') || '') !== q) remember({ q }); }, [q]);

    const count = (key) => data.counts?.[key];
    const empty = q ? { icon: Search, title: t('lks.explorer.empty.match'), hint: t('lks.explorer.empty.matchHint') }
        : { icon: Inbox, title: t('lks.explorer.empty.' + filter), hint: t('lks.explorer.empty.' + filter + 'Hint') };

    return <StaffQueue title={t('lks.explorer.title')}
        search={search} onSearch={setSearch} searchLabel={t('lks.explorer.search')}
        seg={{
            items: FILTERS.map((key) => [key, <>{t('lks.explorer.filters.' + key)}{count(key) != null && <span className="lks-seg-count">{count(key)}</span>}</>]),
            value: filter, onChange: (key) => remember({ show: key === 'review' ? '' : key }),
        }}
        state={data.status} onRetry={load} empty={empty}
        rows={data.applications.map((app) => {
            const [tag, tone] = statusTag(t, app.status, app.groupInvited);
            const score = app.score == null ? '' : t('lks.explorer.profile.short', { score: app.score });
            return { id: app.id, title: app.name, meta: [score, summaryLine(app.summary)].filter(Boolean).join(' · ') || tag, tag, tone, className: 'lks-oneline',
                lead: <MemberAvatar person={{ name: app.name }} />, to: LIST + '/' + encodeURIComponent(app.id) };
        })} />;
}

function ExplorerApplicationRoute() {
    const { id } = useParams();
    return <ExplorerApplication key={id} id={id} />;
}

function useApplication(id) {
    const [state, setState] = useState({ app: null, status: 'loading' });
    const ask = useRef(0);
    const load = useCallback(async () => {
        const n = ++ask.current;
        try {
            const app = await adminApi.explorerApplication(id);
            if (n === ask.current) setState({ app, status: 'ready' });
        } catch (err) {
            if (n === ask.current) setState((s) => ({ app: s.app, status: err?.status === 404 ? 'missing' : 'error' }));
        }
    }, [id]);
    useEffect(() => { load(); }, [load]);
    return { ...state, load };
}

/**
 * One application: who applied, why Buildy handed it over, the decision,
 * what Buildy learned, the WhatsApp conversation and how to reach them.
 */
function ExplorerApplication({ id }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const { app, status, load } = useApplication(id);
    const [deciding, setDeciding] = useState('');
    const [outcome, setOutcome] = useState(null);

    if (status === 'missing') return <Empty icon={Inbox} title={t('lks.explorer.missing')}>
        <p>{t('lks.explorer.missingHint')}</p>
        <Btn variant="secondary" to={LIST}>{t('lks.explorer.title')}</Btn>
    </Empty>;
    if (!app) return status === 'error' ? <StaffError onRetry={load}>{t('lks.explorer.loadFailed')}</StaffError>
        : <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>;

    const [tag, tone] = statusTag(t, app.status, Boolean(app.groupInvitedAt), Boolean(app.withStaff));
    // "Applied today", not "Applied Today"; dates keep their capitals ("Applied Dec 1").
    const day = dayLabel(app.createdAt, t, lang);
    const applied = [t('lks.dates.today'), t('lks.dates.yesterday')].includes(day) ? day.toLowerCase() : day;
    const decided = (result) => {
        setOutcome({ ...result, kind: deciding });
        setDeciding('');
        load();
    };

    return <>
        <div className="lks-applicant">
            <MemberAvatar person={{ name: app.name }} />
            <div>
                <h1 className="lk-title">{app.name}</h1>
                <p className="lk-meta">
                    <Tag tone={tone}>{tag}</Tag>
                    <span>{[app.code, t('lks.explorer.applied', { date: applied })].join(' · ')}</span>
                </p>
            </div>
        </div>
        {status === 'error' && <StaffError onRetry={load}>{t('lks.explorer.loadFailed')}</StaffError>}
        {outcome?.conflict && <StaffNote role="status">{t('lks.explorer.conflict')}</StaffNote>}
        {app.status === 'review' && app.reviewReason && <div className="lks-callout">
            <strong>{t('lks.explorer.why')}</strong>
            <p>{app.reviewReason}</p>
        </div>}
        <Profile app={app} />
        <Decision app={app} outcome={outcome?.conflict || outcome?.kind === 'invite' ? null : outcome} lang={lang} onDecide={setDeciding} />
        <Handling app={app} onChange={load} />
        <AfterCall app={app} outcome={outcome?.kind === 'invite' ? outcome : null} lang={lang} onInvite={() => setDeciding('invite')} />
        <CallNotes app={app} />
        <BuildyCall key={app.status} app={app} />
        <Learned app={app} />
        <Introduction app={app} />
        <SectionHead title={t('lks.explorer.conversation')} />
        <ChatThread messages={app.messages} contactName={app.preferredName || firstName(app.name)} lang={lang} />
        {app.status !== 'awaiting' && <Composer windowOpen={app.windowOpen} closed={t('lks.explorer.windowClosed')}
            hint={app.status === 'interview' && !app.withStaff ? t('lks.inbox.takesOver') : undefined}
            onSend={async (text) => { const res = await adminApi.replyExplorer(app.id, text); load(); return res; }} />}
        <SectionHead title={t('lks.explorer.contact')} />
        <Facts rows={[
            [t('lks.explorer.fields.goesBy'), app.preferredName],
            [t('lks.explorer.fields.email'), app.email],
            [t('lks.explorer.fields.whatsapp'), app.phone],
            [t('lks.explorer.fields.events'), t(app.eventEmails ? 'lks.explorer.optedIn' : 'lks.explorer.notOptedIn')],
        ]} />
        {deciding && <DecisionSheet app={app} kind={deciding} onClose={() => setDeciding('')} onDone={decided} />}
    </>;
}

// Buildy's profile lines: a key the locale words, with the applicant's words as the value.
const profileValue = (item) => (item.value ? sentence(item.value) : '');
const signalText = (t, item) => t('lks.explorer.profile.signal.' + item.key, { value: profileValue(item) || (item.key === 'lives' || item.key === 'building' ? 'El Salvador' : ''), defaultValue: item.key });
// Mid-sentence, their words keep their own case (“how their coffee roastery is going”).
const noteText = (t, group, item) => t('lks.explorer.profile.' + group + '.' + (item.key === 'owner' && !item.value ? 'ownerPlain' : item.key), { value: tidy(item.value), defaultValue: item.key });
const askedText = (question) => '“' + sentence(question).replace(/[?.!]*$/, '?') + '”';

/**
 * Buildy's compatibility score: how well the applicant fits BIES (0–100), and
 * what added to it or was missing. Staff see it from the start; they decide.
 */
function Profile({ app }) {
    const { t } = useTranslation();
    const p = app.profile;
    if (!p) return null;
    return <>
        <SectionHead title={t('lks.explorer.profile.title')} />
        <div className="lk-groupbox lks-profile">
            <div className="lks-profile-head">
                <div className="lks-profile-score" role="img" aria-label={t('lks.explorer.profile.scoreLabel', { score: p.score })}>
                    <strong>{p.score}</strong><span>/100</span>
                </div>
                <div>
                    <Tag tone={FIT_TONES[p.fit]}>{t('lks.explorer.profile.fit.' + p.fit)}</Tag>
                    <p className="lk-meta">{t('lks.explorer.profile.lede')}</p>
                </div>
            </div>
            <ul className="lks-profile-signals">
                {p.signals.map((item, i) => <li key={item.key + i} className={item.points > 0 ? 'lks-up' : item.points < 0 ? 'lks-down' : 'lks-gap'}>
                    <span>{signalText(t, item)}</span>
                    <b>{item.points > 0 ? '+' + item.points : item.points < 0 ? '−' + Math.abs(item.points) : '0'}</b>
                </li>)}
            </ul>
        </div>
    </>;
}

/**
 * Notes for the call with Michael: what to ask, who to introduce, openings for a
 * paid plan, and the questions Buildy left for later. A Copy button takes them
 * to wherever the call happens.
 */
function CallNotes({ app }) {
    const { t } = useTranslation();
    const [copied, setCopied] = useState(null);
    const p = app.profile;
    if (!p || app.status === 'declined') return null;
    const talking = (p.talkingPoints || []).map((item) => noteText(t, 'talking', item));
    const upsell = (p.upsell || []).map((item) => noteText(t, 'upsell', item));
    const questions = (p.questions || []).map(askedText);
    const lists = [['talkingTitle', talking], ['upsellTitle', upsell], ['questionsTitle', questions]].filter(([, items]) => items.length);
    const copy = async () => setCopied(await copyText([
        app.name + ' — ' + t('lks.explorer.profile.short', { score: p.score }) + ' (' + t('lks.explorer.profile.fit.' + p.fit) + ')',
        ...lists.map(([title, items]) => t('lks.explorer.profile.' + title) + '\n' + items.map((line) => '• ' + line).join('\n')),
    ].join('\n\n')));
    return <>
        <SectionHead title={t('lks.explorer.profile.callTitle')} />
        <div className="lk-groupbox lks-callnotes">
            {lists.map(([title, items]) => <div key={title}>
                <h3>{t('lks.explorer.profile.' + title)}</h3>
                <ul>{items.map((line, i) => <li key={i}>{line}</li>)}</ul>
            </div>)}
            <div className="lks-intro-foot">
                <small>{t('lks.explorer.profile.copyHint')}</small>
                <Btn variant="secondary" onClick={copy}>{t('lks.explorer.intro.copy')}</Btn>
            </div>
            {copied !== null && <p className="lk-meta" role="status">{t(copied ? 'lks.explorer.profile.copied' : 'lks.explorer.intro.copyFailed')}</p>}
        </div>
    </>;
}

/** After the call: send the invitation to the community group, once. */
function AfterCall({ app, outcome, lang, onInvite }) {
    const { t } = useTranslation();
    if (app.status !== 'approved') return null;
    const sent = outcome && (deliveryText(t, outcome.delivery, outcome.error) || t('lks.explorer.delivery.sent'));
    if (app.groupInvitedAt) return <div className="lks-decided lks-approved">
        <Send strokeWidth={STROKE} aria-hidden="true" />
        <div>
            <strong>{t('lks.explorer.group.sent')}</strong>
            <small>{fullDate(app.groupInvitedAt, lang)}</small>
            {sent && <div role="status">
                <p className="lks-delivery">{sent}</p>
                {outcome.delivery === 'held' && outcome.error && <p>{outcome.error}</p>}
            </div>}
        </div>
    </div>;
    return <>
        <StaffNote>{t('lks.explorer.group.hint')}</StaffNote>
        <div className="lk-actions lks-decide">
            <Btn icon={Send} aria-haspopup="dialog" onClick={onInvite}>{t('lks.explorer.group.send')}</Btn>
        </div>
    </>;
}

/** The decision: the buttons while it waits for the team, else who decided and how it went out. */
function Decision({ app, outcome, lang, onDecide }) {
    const { t } = useTranslation();
    if (app.status === 'review' || app.status === 'interview' && app.withStaff) return <div className="lk-actions lks-decide">
        <Btn icon={Check} aria-haspopup="dialog" onClick={() => onDecide('approve')}>{t('lks.explorer.approve')}</Btn>
        <Btn variant="secondary" icon={X} aria-haspopup="dialog" onClick={() => onDecide('decline')}>{t('lks.explorer.decline')}</Btn>
    </div>;
    // An interview in progress: Handling says Buildy is talking and offers the hand-off.
    if (app.status === 'interview') return null;
    if (app.status !== 'approved' && app.status !== 'declined') return <StaffNote>{t('lks.explorer.notStarted')}</StaffNote>;
    const approved = app.status === 'approved';
    const who = approved ? (app.decidedBy === 'buildy' ? 'approvedBuildy' : 'approvedTeam') : 'declinedTeam';
    const Icon = approved ? Check : X;
    const sent = outcome && (deliveryText(t, outcome.delivery, outcome.error) || t('lks.explorer.delivery.sent'));
    return <div className={'lks-decided ' + (approved ? 'lks-approved' : 'lks-declined')}>
        <Icon strokeWidth={STROKE} aria-hidden="true" />
        <div>
            <strong>{t('lks.explorer.' + who)}</strong>
            {app.decidedAt && <small>{fullDate(app.decidedAt, lang)}</small>}
            {!approved && app.declineReason && <p>{app.declineReason}</p>}
            {sent && <div role="status">
                <p className="lks-delivery">{sent}</p>
                {outcome.delivery === 'held' && outcome.error && <p>{outcome.error}</p>}
            </div>}
        </div>
    </div>;
}

/**
 * What Buildy would have decided on its own, and once the team has decided,
 * whether they agreed; where they didn't, a note on what Buildy should learn
 * (listed on the score page).
 */
function BuildyCall({ app }) {
    const { t } = useTranslation();
    const call = app.buildy;
    const [saved, setSaved] = useState(call?.note || '');
    const [draft, setDraft] = useState(null);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState('');
    if (!call || call.hidden || app.decidedBy === 'buildy') return null;
    const differs = call.agreed === false;
    const note = draft ?? saved;

    async function save(event) {
        event.preventDefault();
        if (busy || note.trim() === saved) return;
        setBusy(true);
        setResult('');
        try {
            const res = await adminApi.saveExplorerNote(app.id, note.trim());
            setSaved(res?.note ?? note.trim());
            setDraft(null);
            setResult('saved');
        } catch {
            setResult('failed');
        } finally {
            setBusy(false);
        }
    }

    return <>
        <SectionHead title={t('lks.explorer.call.title')} />
        <div className="lk-groupbox lks-call">
            <div className="lks-call-head">
                <img src={buildyArt} alt="" />
                <div>
                    <div className="lks-call-title">
                        <strong>{t('lks.explorer.call.' + call.call)}</strong>
                        {call.agreed !== null && <Tag tone={differs ? 'warm' : 'good'}>{t(differs ? 'lks.explorer.call.differs' : 'lks.explorer.call.agrees')}</Tag>}
                    </div>
                    {call.reason && <p>{call.reason}</p>}
                </div>
            </div>
            {differs && <form onSubmit={save} noValidate>
                <Field label={t('lks.explorer.call.note')} hint={t('lks.explorer.call.noteHint')} as="textarea" rows={2} maxLength={500}
                    value={note} disabled={busy} onChange={(e) => { setDraft(e.target.value); setResult(''); }} />
                {result === 'failed' && <StaffError>{t('lks.explorer.call.noteFailed')}</StaffError>}
                {result === 'saved' && <p className="lk-meta" role="status">{t('lks.explorer.call.noteSaved')}</p>}
                <Btn type="submit" variant="secondary" disabled={busy || note.trim() === saved}>{t('lks.explorer.call.saveNote')}</Btn>
            </form>}
        </div>
    </>;
}

/**
 * Buildy's calls (/admin/buildy/explorer/score): how often Buildy agreed with
 * the team's last decisions, against the 95% it needs before auto-approval is
 * worth switching on, and the applications where the team decided otherwise.
 */
function BuildyScore() {
    const { t, i18n } = useTranslation();
    const [state, setState] = useState({ score: null, autoApprove: null, status: 'loading' });
    const load = useCallback(async () => {
        setState((s) => ({ ...s, status: 'loading' }));
        try {
            const [score, settings] = await Promise.all([adminApi.explorerScore(), adminApi.explorerSettings().catch(() => null)]);
            setState({ score, autoApprove: settings?.autoApprove ?? null, status: 'ready' });
        } catch {
            setState((s) => ({ ...s, status: 'error' }));
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    const s = state.score;
    const target = Math.round((s?.target ?? 0.95) * 100);
    const title = <PageTitle title={t('lks.explorer.score.title')}
        lede={t('lks.explorer.score.lede', { target, window: s?.window ?? 50, minimum: s?.minimum ?? 20 })} />;
    if (!s) return <>{title}{state.status === 'error' ? <StaffError onRetry={load}>{t('lks.explorer.score.loadFailed')}</StaffError>
        : <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>}</>;

    const short = Math.max(0, s.minimum - s.decisions);
    const status = short ? t('lks.explorer.score.needMore', { count: short })
        : s.ready ? t('lks.explorer.score.readyHint', { target }) : t('lks.explorer.score.belowHint', { target });
    const when = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' });

    return <>
        {title}
        <div className="lk-groupbox lks-score">
            <div className="lks-score-top">
                <div className="lks-score-big">
                    <strong>{s.percent == null ? '—' : s.percent + '%'}</strong>
                    <span>{s.decisions ? t('lks.explorer.score.agreed', { agreed: s.agreed, count: s.decisions }) : t('lks.explorer.score.none')}</span>
                </div>
                <Tag tone={s.ready ? 'good' : 'warm'}>{t(s.ready ? 'lks.explorer.score.ready' : 'lks.explorer.score.learning')}</Tag>
            </div>
            <div className="lks-meter" role="img" aria-label={t('lks.explorer.score.meter', { percent: s.percent ?? 0, target })}>
                <span style={{ width: Math.min(100, s.percent ?? 0) + '%' }} />
                <i style={{ left: target + '%' }} />
            </div>
            <p className="lk-meta">{status}</p>
        </div>
        {s.ready && state.autoApprove === false && <div className="lk-actions">
            <Btn variant="secondary" to="/admin/buildy/interview">{t('lks.explorer.score.toSettings')}</Btn>
        </div>}
        <SectionHead title={t('lks.explorer.score.chartTitle')} />
        <div className="lk-groupbox lks-chart-card">
            <AgreementChart history={s.history || []} target={target} />
            <p className="lk-meta">{t('lks.explorer.score.chartHint', { target, window: s.window, minimum: s.minimum })}</p>
        </div>
        <Facts rows={[
            [t('lks.explorer.score.rows.agreed'), String(s.agreed)],
            [t('lks.explorer.score.rows.wouldApprove'), String(s.wouldApprove)],
            [t('lks.explorer.score.rows.wouldDecline'), String(s.wouldDecline)],
            [t('lks.explorer.score.rows.noCall'), String(s.noCall)],
        ]} />
        <StaffNote>{t('lks.explorer.score.never')}</StaffNote>
        <SectionHead title={t('lks.explorer.score.differences')} />
        {s.differences.length ? <GroupBox>
            {s.differences.map((d) => <Row key={d.id} lead={<MemberAvatar person={{ name: d.name }} />} title={d.name}
                meta={[t('lks.explorer.score.versus', { buildy: t('lks.explorer.call.' + d.call), team: t('lks.explorer.status.' + d.decision) }),
                    d.decidedAt ? when.format(new Date(d.decidedAt)) : '', d.note ? '“' + d.note + '”' : t('lks.explorer.score.noNote')].filter(Boolean).join(' · ')}
                to={LIST + '/' + encodeURIComponent(d.id)} />)}
        </GroupBox> : <StaffNote>{t('lks.explorer.score.noDifferences')}</StaffNote>}
        {s.history?.length > 0 && <>
            <SectionHead title={t('lks.explorer.score.log.title')} />
            <DecisionLog history={s.history} list={LIST} />
        </>}
    </>;
}

/**
 * The introduction an admin posts in the community group when the applicant
 * joins. Buildy drafts it from the interview (a draft while it waits for review).
 * Buildy can't post in the group itself, so it comes with a Copy button.
 */
function Introduction({ app }) {
    const { t } = useTranslation();
    const [copied, setCopied] = useState(null);
    if (!app.introduction) return null;
    const copy = async () => setCopied(await copyText(app.introduction));
    return <>
        <SectionHead title={t('lks.explorer.intro.title')} />
        <div className="lk-groupbox lks-intro">
            <p className="lks-intro-text">{app.introduction}</p>
            <div className="lks-intro-foot">
                <small>{t(app.status === 'review' ? 'lks.explorer.intro.draft' : 'lks.explorer.intro.ready')}</small>
                <Btn variant="secondary" onClick={copy}>{t('lks.explorer.intro.copy')}</Btn>
            </div>
            {copied !== null && <p className="lk-meta" role="status">{t(!copied ? 'lks.explorer.intro.copyFailed' : app.status === 'review' ? 'lks.explorer.intro.copiedDraft' : 'lks.explorer.intro.copied')}</p>}
        </div>
    </>;
}

/** Label and value lines; empty values are left out. */
function Facts({ rows }) {
    const shown = rows.filter(([, value]) => value);
    if (!shown.length) return null;
    return <dl className="lk-groupbox lks-kv">
        {shown.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>;
}

function Learned({ app }) {
    const { t } = useTranslation();
    const l = app.learned || {};
    const work = l.venture || l.work;
    const background = l.experience && l.experience !== l.work && l.experience !== l.stage ? l.experience : '';
    const followUp = ['asked', 'yes', 'no'].includes(app.followUp) ? app.followUp : 'none';
    const rows = [
        [t('lks.explorer.fields.where'), sentence(l.where)],
        [t('lks.explorer.fields.working'), work ? sentence(work) + (l.stage ? ' — ' + tidy(l.stage) : '') : ''],
        [t('lks.explorer.fields.background'), sentence(background)],
        [t('lks.explorer.fields.help'), sentence(l.contribution)],
        [t('lks.explorer.fields.looking'), sentence(l.goal)],
        [t('lks.explorer.fields.paid'), app.paidInterest ? t('lks.explorer.followUp.' + followUp, { offer: sentence(app.paidInterest) }) : ''],
    ];
    if (!rows.some(([, value]) => value) && !l.offRecord) return null;
    return <>
        <SectionHead title={t('lks.explorer.learned')} />
        {l.offRecord && <StaffNote>{t('lks.explorer.offRecord')}</StaffNote>}
        <Facts rows={rows} />
    </>;
}

/**
 * Who is talking to the applicant: Buildy, or staff. "Hand off to staff" stops
 * Buildy replying; "Hand back to Buildy" lets it pick the interview up again.
 */
function Handling({ app, onChange }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const buildyTalking = app.status === 'interview' && !app.withStaff;
    if (!buildyTalking && !app.withStaff && !app.canHandBack) return null;
    async function act(kind) {
        setBusy(true);
        setError('');
        try {
            await (kind === 'take' ? adminApi.takeOverExplorer(app.id) : adminApi.handBackExplorer(app.id));
            onChange();
        } catch (err) {
            setError(err?.status === 409 ? t('lks.inbox.handlingChanged') : t('lks.queue.failedAction'));
            onChange();
        } finally {
            setBusy(false);
        }
    }
    return <div className="lks-handling">
        <StaffNote>{buildyTalking ? t('lks.inbox.buildyTalking')
            : app.withStaffBy ? t('lks.inbox.staffTalkingBy', { name: app.withStaffBy }) : t('lks.inbox.staffTalking')}</StaffNote>
        {error && <StaffError>{error}</StaffError>}
        <div className="lk-actions">
            {buildyTalking && <Btn variant="secondary" icon={UserRound} disabled={busy} onClick={() => act('take')}>{t('lks.inbox.takeOver')}</Btn>}
            {app.canHandBack && <Btn variant="secondary" icon={Bot} disabled={busy} onClick={() => act('back')}>{t('lks.inbox.handBack')}</Btn>}
        </div>
    </div>;
}

/**
 * Approve (the link to book a call), decline (with a reason), or after the call,
 * invite to the group: the WhatsApp message the applicant gets, then send it.
 */
function DecisionSheet({ app, kind, onClose, onDone }) {
    const { t, i18n } = useTranslation();
    const approving = kind === 'approve', inviting = kind === 'invite';
    const [reason, setReason] = useState('');
    const [settings, setSettings] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // The message carries a link from Interview settings: show the one that will go out.
    useEffect(() => {
        if (!approving && !inviting) return undefined;
        let live = true;
        adminApi.explorerSettings().then((s) => { if (live) setSettings(s || {}); }).catch(() => { if (live) setSettings({}); });
        return () => { live = false; };
    }, [approving, inviting]);

    const text = reason.trim();
    const invite = settings ? settings.inviteLink || '' : null;
    // No group invitation without the group's link: it's what the applicant is sent.
    const ready = approving ? settings !== null : inviting ? Boolean(invite) : text.length >= 3 && text.length <= 550;
    const preview = approving ? callMessage(app.name, settings?.callLink || t('lks.explorer.callLinkMissing'), settings?.callWith)
        : inviting ? groupMessage(app.name, invite || t('lks.explorer.inviteMissing'))
            : declineMessage(app.name, text || t('lks.explorer.reasonEmpty'));

    async function submit(event) {
        event.preventDefault();
        if (busy || !ready) return;
        setBusy(true);
        setError('');
        try {
            const result = approving ? await adminApi.approveExplorer(app.id) : inviting ? await adminApi.inviteExplorerToGroup(app.id)
                : await adminApi.declineExplorer(app.id, text);
            onDone({ delivery: result?.delivery, error: result?.error || '' });
        } catch (err) {
            // Someone else got there first: the page reloads and shows what they did.
            if (err?.status === 409) { onDone({ conflict: true }); return; }
            if (err?.status === 422) { setSettings((s) => ({ ...s, inviteLink: '' })); setBusy(false); return; }
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }

    const titleKey = approving ? 'approveTitle' : inviting ? 'group.title' : 'declineTitle';
    const sendKey = approving ? 'approveSend' : inviting ? 'group.send' : 'declineSend';
    return <BottomSheet title={t('lks.explorer.' + titleKey, { name: firstName(app.name) })}
        onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            {!approving && !inviting && <Field label={t('lks.explorer.reason')} hint={t('lks.explorer.reasonHint')} as="textarea" rows={3} maxLength={550}
                required value={reason} disabled={busy} placeholder={t('lks.explorer.reasonPlaceholder')}
                onChange={(e) => { setReason(e.target.value); setError(''); }} />}
            <div className="lks-preview">
                <span>{t('lks.explorer.preview')}</span>
                <p>{preview}</p>
            </div>
            {!i18n.language?.startsWith('en') && <StaffNote>{t('lks.explorer.english')}</StaffNote>}
            {inviting && invite === '' && <StaffError>{t('lks.explorer.noInvite')}</StaffError>}
            <StaffNote>{t(app.windowOpen ? 'lks.explorer.windowOpen' : 'lks.explorer.windowClosed')}</StaffNote>
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" disabled={busy || !ready}>{t('lks.explorer.' + sendKey)}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}
