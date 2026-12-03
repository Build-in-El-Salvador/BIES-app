import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, Inbox, Search, X } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Empty, Field, GroupBox, PageTitle, Row, SectionHead, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import buildyArt from '../../assets/buildy.webp';
import { copyText } from '../../utils/clipboard';
import { StaffError, StaffNote, StaffQueue, dayLabel, fullDate, useDebounced } from './staffParts';
import { AgreementChart, DecisionLog } from './BuildyScoreReport';

const FILTERS = ['review', 'decided', 'all'];
const TONES = { interview: 'ongoing', review: 'warm', approved: 'good', declined: 'declined' };
const LIST = '/admin/buildy/explorer';
export const SCORE_PAGE = LIST + '/score';
// Outgoing messages that didn't reach the applicant (yet): their bubble says so.
const UNDELIVERED = ['held', 'not_sent', 'failed'];

/** An application's status as its pill: [label, tone]. */
export const statusTag = (t, status) => [t('lks.explorer.status.' + status, { defaultValue: status }), TONES[status]];

/** Buildy's notes are lowercase: "i run a surf school in el salvador" reads "I run a surf school in El Salvador". */
const tidy = (value) => String(value || '').trim().replace(/\bi\b/g, 'I').replace(/\bel salvador\b/gi, 'El Salvador').replace(/'/g, '’');
export function sentence(value) {
    const text = tidy(value);
    return text ? text[0].toUpperCase() + text.slice(1) : '';
}
const summaryLine = (summary) => String(summary || '').split(' · ').map(sentence).filter(Boolean).join(' · ');

// What the server sends (server/src/services/explorerInterview.ts approvalText
// and declineText), for the preview. Buildy writes to applicants in English.
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || name;
const approvalMessage = (name, link) => 'We’ve reviewed your application. Welcome to Explorer, ' + firstName(name)
    + '! You’re approved for free membership. Here’s your invitation to Builders in El Salvador, the BIES community WhatsApp group:\n' + link
    + '\n\nA group admin approves new members, so your request to join may take a little while.';
const declineMessage = (name, reason) => 'Hi ' + firstName(name) + ', thanks for telling us about yourself. We’ve reviewed your application'
    + ' and decided to decline Explorer membership for now.\n\n' + reason + '\n\nYou’re welcome to apply again if your circumstances change.';

/** Whether a WhatsApp message went out, in words ('' for one that did). */
function deliveryText(t, delivery, error) {
    if (delivery === 'held') return t('lks.explorer.delivery.held');
    if (delivery === 'not_sent') return t('lks.explorer.delivery.notSent');
    if (delivery === 'failed') return error ? t('lks.explorer.delivery.failed', { error }) : t('lks.explorer.delivery.failedPlain');
    return '';
}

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
            const [tag, tone] = statusTag(t, app.status);
            return { id: app.id, title: app.name, meta: summaryLine(app.summary) || tag, tag, tone, className: 'lks-oneline',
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

    const [tag, tone] = statusTag(t, app.status);
    // "Applied today", not "Applied Today"; dates keep their capitals ("Applied Dec 1").
    const day = dayLabel(app.createdAt, t, lang);
    const applied = [t('lks.dates.today'), t('lks.dates.yesterday')].includes(day) ? day.toLowerCase() : day;
    const decided = (result) => {
        setDeciding('');
        setOutcome(result);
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
        <Decision app={app} outcome={outcome?.conflict ? null : outcome} lang={lang} onDecide={setDeciding} />
        <BuildyCall key={app.status} app={app} />
        <Introduction app={app} />
        <Learned app={app} />
        <SectionHead title={t('lks.explorer.conversation')} />
        <Conversation app={app} lang={lang} />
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

/** The decision: the buttons while it waits for the team, else who decided and how it went out. */
function Decision({ app, outcome, lang, onDecide }) {
    const { t } = useTranslation();
    if (app.status === 'review') return <div className="lk-actions lks-decide">
        <Btn icon={Check} aria-haspopup="dialog" onClick={() => onDecide('approve')}>{t('lks.explorer.approve')}</Btn>
        <Btn variant="secondary" icon={X} aria-haspopup="dialog" onClick={() => onDecide('decline')}>{t('lks.explorer.decline')}</Btn>
    </div>;
    if (app.status !== 'approved' && app.status !== 'declined') {
        return <StaffNote>{t(app.status === 'awaiting' ? 'lks.explorer.notStarted' : 'lks.explorer.interviewing')}</StaffNote>;
    }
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
 * What Buildy would have decided on its own. While the team decides every
 * application it stays hidden until they have, so it can't sway them; then it
 * shows whether they agreed, and where they didn't, a note on what Buildy
 * should learn (listed on the score page).
 */
function BuildyCall({ app }) {
    const { t } = useTranslation();
    const call = app.buildy;
    const [saved, setSaved] = useState(call?.note || '');
    const [draft, setDraft] = useState(null);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState('');
    if (!call || app.decidedBy === 'buildy') return null;
    if (call.hidden) return <StaffNote>{t('lks.explorer.call.hidden')}</StaffNote>;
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

/** The WhatsApp chat: the applicant on the right, Buildy and the team on the left. */
function Conversation({ app, lang }) {
    const { t } = useTranslation();
    const messages = app.messages || [];
    if (!messages.length) return <StaffNote>{t('lks.explorer.noMessages')}</StaffNote>;
    const applicant = app.preferredName || firstName(app.name);
    const when = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return <ol className="lks-thread">
        {messages.map((m) => {
            const author = m.direction === 'in' ? 'applicant' : m.author === 'team' ? 'team' : 'buildy';
            const note = m.direction === 'out' && UNDELIVERED.includes(m.delivery) ? deliveryText(t, m.delivery, m.error) : '';
            const date = new Date(m.createdAt);
            return <li key={m.id} className={'lks-msg lks-msg-' + author}>
                {author === 'buildy' && <img src={buildyArt} alt="" />}
                <div>
                    <span className="lks-msg-who">{author === 'applicant' ? applicant : t('lks.explorer.who.' + author)}
                        {!Number.isNaN(date.getTime()) && <time dateTime={m.createdAt}>{when.format(date)}</time>}</span>
                    <p>{m.body}</p>
                    {note && <small className={'lks-msg-delivery' + (m.delivery === 'failed' ? ' lks-failed' : '')}>{note}</small>}
                </div>
            </li>;
        })}
    </ol>;
}

/** Approve or decline: the WhatsApp message the applicant gets, then send it. */
function DecisionSheet({ app, kind, onClose, onDone }) {
    const { t, i18n } = useTranslation();
    const approving = kind === 'approve';
    const [reason, setReason] = useState('');
    const [invite, setInvite] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // The approval carries the group's invite link: show the one that will go out.
    useEffect(() => {
        if (!approving) return undefined;
        let live = true;
        adminApi.explorerSettings().then((s) => { if (live) setInvite(s?.inviteLink || ''); }).catch(() => {});
        return () => { live = false; };
    }, [approving]);

    const text = reason.trim();
    // No approval without the group link: it's what the applicant is sent.
    const ready = approving ? invite !== '' : text.length >= 3 && text.length <= 550;
    const preview = approving ? approvalMessage(app.name, invite || t('lks.explorer.inviteMissing'))
        : declineMessage(app.name, text || t('lks.explorer.reasonEmpty'));

    async function submit(event) {
        event.preventDefault();
        if (busy || !ready) return;
        setBusy(true);
        setError('');
        try {
            const result = approving ? await adminApi.approveExplorer(app.id) : await adminApi.declineExplorer(app.id, text);
            onDone({ delivery: result?.delivery, error: result?.error || '' });
        } catch (err) {
            // Someone else decided first: the page reloads and shows their decision.
            if (err?.status === 409) { onDone({ conflict: true }); return; }
            if (err?.status === 422) { setInvite(''); setBusy(false); return; }
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }

    return <BottomSheet title={t(approving ? 'lks.explorer.approveTitle' : 'lks.explorer.declineTitle', { name: firstName(app.name) })}
        onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            {!approving && <Field label={t('lks.explorer.reason')} hint={t('lks.explorer.reasonHint')} as="textarea" rows={3} maxLength={550}
                required value={reason} disabled={busy} placeholder={t('lks.explorer.reasonPlaceholder')}
                onChange={(e) => { setReason(e.target.value); setError(''); }} />}
            <div className="lks-preview">
                <span>{t('lks.explorer.preview')}</span>
                <p>{preview}</p>
            </div>
            {!i18n.language?.startsWith('en') && <StaffNote>{t('lks.explorer.english')}</StaffNote>}
            {approving && invite === '' && <StaffError>{t('lks.explorer.noInvite')}</StaffError>}
            <StaffNote>{t(app.windowOpen ? 'lks.explorer.windowOpen' : 'lks.explorer.windowClosed')}</StaffNote>
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" disabled={busy || !ready}>{t(approving ? 'lks.explorer.approveSend' : 'lks.explorer.declineSend')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}
