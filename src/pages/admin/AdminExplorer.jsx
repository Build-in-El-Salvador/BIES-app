import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Archive, Bell, Check, ChevronDown, ChevronRight, FileText, Inbox, Pencil, Search, Send, Upload, X } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Empty, Field, GroupBox, PageTitle, Row, SectionHead, STROKE, Switch, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import buildyArt from '../../assets/buildy.webp';
import { copyText } from '../../utils/clipboard';
import { StaffError, StaffNote, StaffQueue, ago, dayLabel, fullDate, useDebounced } from './staffParts';
import { AlertedNotes, BuildyMenu, MenuHint, Notice, RowMenuButton, useNotice } from './BuildyMenu';
import { AgreementChart, DecisionLog } from './BuildyScoreReport';
import { ChatThread, Composer, Handling, deliveryText, useBuildyLive } from './BuildyChatParts';
import { CallSheet } from './AdminCrm';
import { DECLINE_REASONS, FollowUpCard, FollowUpFields, followUpReady, useTeam } from './FollowUpParts';
import { STEP_KEYS, callOver, canToggleStep, currentStep, decisionProfile, detailsChanges, languageLabel, stepState, transcriptMissing } from './explorerSteps';

const FILTERS = ['review', 'scheduled', 'decided', 'all'];
const TONES = { interview: 'ongoing', withStaff: 'warm', review: 'warm', scheduled: 'ongoing', approved: 'good', declined: 'declined' };
const FIT_TONES = { strong: 'good', good: 'good', unclear: 'warm', weak: 'declined' };
const LIST = '/admin/buildy/explorer';
export const SCORE_PAGE = LIST + '/score';

/** An application's status as its pill: [label, tone]. An interview staff took over shows as with staff. */
export const statusTag = (t, status, _groupInvited = false, withStaff = false) => {
    const shown = status === 'interview' && withStaff ? 'withStaff' : status;
    return [t('lks.explorer.status.' + shown, { defaultValue: shown }), TONES[shown]];
};

/** Buildy's notes are lowercase: "i run a surf school in el salvador" reads "I run a surf school in El Salvador". */
const tidy = (value) => String(value || '').trim().replace(/\bi\b/g, 'I').replace(/\bel salvador\b/gi, 'El Salvador').replace(/'/g, '’');
export function sentence(value) {
    const text = tidy(value);
    return text ? text[0].toUpperCase() + text.slice(1) : '';
}
const summaryLine = (summary) => String(summary || '').split(' · ').map(sentence).filter(Boolean).join(' · ');

/** When a booked call starts: "Wed, Dec 17, 3:00 PM", with the year only when it isn't this one. */
export function callTime(value, lang) {
    const date = new Date(value);
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return new Intl.DateTimeFormat(lang, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit' }).format(date);
}

/** When something happened, short: "Today, 3:04 PM", "Dec 15, 3:04 PM" ("today, 3:04 PM" mid-sentence). */
function stamp(value, t, lang, midSentence = false) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return '';
    const day = dayLabel(value, t, lang);
    const lower = midSentence && [t('lks.dates.today'), t('lks.dates.yesterday')].includes(day);
    return (lower ? day.toLowerCase() : day) + ', ' + new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(date);
}
const cx = (...names) => names.filter(Boolean).join(' ');

// What the server sends (server/src/services/explorerInterview.ts callInviteText,
// groupInviteText and declineText), as the message staff can rewrite or preview. Buildy writes to applicants in English.
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || name;
const callMessage = (name, link) => 'Hi ' + firstName(name) + ', Thanks for applying! We’re excited to get to know you better.\n\n'
    + 'Here’s a link to book a short call with a member of the Build in El Salvador core team. Pick a time that works for you.\n' + link
    + '\n\nLooking forward to connecting and seeing how you can play a part in BIES! 🇸🇻';
const groupMessage = (name, link) => 'Welcome to Explorer, ' + firstName(name) + '! Here’s your invitation to Builders in El Salvador, the BIES community WhatsApp group:\n' + link
    + '\n\nA group admin approves new members, so your request to join may take a little while.';
// Declining before the call: Buildy's words to start from (declineText without the reason, which the team writes in).
const declineMessage = (name) => 'Hi ' + firstName(name) + ', thanks for telling us about yourself. We’ve reviewed your application'
    + ' and decided to decline Explorer membership for now.\n\nYou’re welcome to apply again if your circumstances change.';
// After the call, a message only if the team chooses to send one (they've usually told them on the call): a start for each reason.
const EVENTS_URL = 'https://buildinelsalvador.com/events';
const notNowMessages = {
    not_paying: (first) => 'Hi ' + first + ', thanks again for taking the time to talk with us! Whenever you’re ready to join Explorer, just message us here and we’ll get you set up. 🇸🇻',
    event_first: (first) => 'Hi ' + first + ', thanks again for the chat! Coming to a BIES event first is a great way to meet the community. Our upcoming events are here:\n'
        + EVENTS_URL + '\n\nHope to see you there! When you’re ready to join Explorer, just message us here. 🇸🇻',
    moving_later: (first) => 'Hi ' + first + ', thanks again for the chat! Once you’re settled in El Salvador, message us here and we’ll pick things up. In the meantime, our upcoming events are here:\n'
        + EVENTS_URL + ' 🇸🇻',
    not_fit: (first) => 'Hi ' + first + ', thanks for taking the time to talk with us. We’ve decided Explorer isn’t the right fit for now, but we wish you all the best with your plans in El Salvador.',
    other: (first) => 'Hi ' + first + ', thanks again for taking the time to talk with us.',
};

/** What's wrong with a message staff rewrote, or '' when it can go (as the server checks it). The link it carries stays in it. */
function messageProblem(t, text, link) {
    const body = text.trim();
    if (!body) return t('lks.explorer.message.empty');
    if (body.length > 4096) return t('lks.explorer.message.tooLong');
    if (link && !body.includes(link)) return t('lks.explorer.message.keepLink', { link });
    return '';
}

/** An application as the ⋯ menu sees it (BuildyMenu.jsx). */
const menuRecord = (t, app) => {
    const [tag] = statusTag(t, app.status, app.groupInvited ?? Boolean(app.groupInvitedAt), app.status === 'interview' && app.withStaff);
    return { kind: 'application', id: app.id, name: app.name, sub: [tag, app.code].filter(Boolean).join(' · '), status: app.status, withStaff: app.withStaff,
        groupInvited: app.groupInvited ?? Boolean(app.groupInvitedAt), owesReply: app.owesReply, canHandBack: app.canHandBack, archived: app.archived ?? Boolean(app.archivedAt) };
};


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
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const location = useLocation();
    const [params, setParams] = useSearchParams();
    const archivedView = params.get('show') === 'archived';
    const filter = archivedView ? 'archived' : FILTERS.includes(params.get('show')) ? params.get('show') : 'review';
    const [menu, setMenu] = useState(null);
    // What just happened (from the menu here, or an application deleted from its page).
    const [notice, setNotice] = useNotice();
    useEffect(() => { if (location.state?.notice) setNotice(location.state.notice); }, [location.state]);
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
    useBuildyLive(load, event => event.kind === 'application' || event.kind === 'person');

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
        : { icon: archivedView ? Archive : Inbox, title: t('lks.explorer.empty.' + filter), hint: t('lks.explorer.empty.' + filter + 'Hint') };
    const archived = count('archived');

    return <StaffQueue title={t(archivedView ? 'lks.explorer.archivedTitle' : 'lks.explorer.title')}
        before={<>
            {archivedView && <button type="button" className="lk-textlink lks-back-link" onClick={() => { setNotice(''); remember({ show: '' }); }}>{t('lks.explorer.backToList')}</button>}
            <Notice text={notice} />
        </>}
        search={search} onSearch={setSearch} searchLabel={t('lks.explorer.search')}
        seg={archivedView ? undefined : {
            items: FILTERS.map((key) => [key, <>{t('lks.explorer.filters.' + key)}{count(key) != null && <span className="lks-seg-count">{count(key)}</span>}</>]),
            value: filter, onChange: (key) => remember({ show: key === 'review' ? '' : key }),
        }}
        state={data.status} onRetry={load} empty={empty}
        rows={data.applications.map((app) => {
            const [tag, tone] = statusTag(t, app.status, app.groupInvited, app.status === 'interview' && app.withStaff);
            // The booked call is over and its transcript isn't in: said on a line of its own.
            const missing = transcriptMissing(app, app.transcript);
            const info = rowInfo(t, app, lang);
            return { id: app.id, name: app.name, tag, tone, className: 'lks-app-row',
                title: <span className="lks-row-title"><span className="lks-row-name">{app.name}</span><span className="lks-row-date">{dayLabel(app.createdAt, t, lang)}</span></span>,
                meta: <span className="lks-row-meta">
                    {(app.score != null || info) && <span className="lks-row-line">
                        {app.score != null && <span className={'lks-pill lks-pill-' + (FIT_TONES[app.fit] || 'warm')}>{app.score}</span>}
                        {info && <span className="lks-row-info">{info}</span>}
                    </span>}
                    {missing && <span className="lks-row-warn"><AlertCircle strokeWidth={STROKE} aria-hidden="true" /><span>{t('lks.explorer.transcript.listMissing')}</span></span>}
                </span>,
                lead: <ApplicantAvatar app={app} />, to: LIST + '/' + encodeURIComponent(app.id), onMenu: () => setMenu(menuRecord(t, app)) };
        })}>
        {data.applications.length > 0 && <MenuHint />}
        {!archivedView && archived > 0 && <button type="button" className="lk-textlink lks-archived-link" onClick={() => { setNotice(''); remember({ show: 'archived' }); }}>
            {t('lks.explorer.archivedLink', { count: archived })}</button>}
        {menu && <BuildyMenu record={menu} onClose={() => setMenu(null)} onDone={(result) => { setMenu(null); setNotice(result?.notice || ''); load(); }} />}
    </StaffQueue>;
}

/** A list row's second line, after the score: the call, how it was declined, or what they do. */
function rowInfo(t, app, lang) {
    if (app.status === 'scheduled') {
        if (!app.callStartAt) return t('lks.explorer.list.notBooked');
        if (app.callCanceledAt) return t('lks.explorer.booking.listCanceled');
        return t(callOver(app) ? 'lks.explorer.list.callWas' : 'lks.explorer.booking.listBooked', { when: callTime(app.callStartAt, lang) });
    }
    if (app.status === 'declined') return app.declineCode ? t('lks.declineReasons.' + app.declineCode)
        : app.afterCall ? t('lks.explorer.afterCall.declined')
            : t(app.decidedQuietly ? 'lks.explorer.list.declinedQuiet' : 'lks.explorer.list.declinedEarly');
    if (app.status === 'interview' && !app.withStaff) return t('lks.explorer.list.interviewing');
    return summaryLine(app.summary);
}

/** Their initials, with ESP under them when they'd rather speak Spanish. */
function ApplicantAvatar({ app }) {
    const { t } = useTranslation();
    if (app.language !== 'es') return <MemberAvatar person={{ name: app.name }} />;
    return <span className="lks-av">
        <MemberAvatar person={{ name: app.name }} />
        <span className="lks-esp" aria-hidden="true">{t('lks.explorer.language.tag')}</span>
        <span className="lk-sr">{t('lks.explorer.language.prefers')}</span>
    </span>;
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
    // Buildy's interview, as it happens, and its CRM record (a call read in moves the score).
    useBuildyLive(load, (chat) => (chat.kind === 'application' && chat.id === id) || (chat.kind === 'person' && Boolean(chat.id) && chat.id === state.app?.crm?.id));
    return { ...state, load };
}

/**
 * One application, as six numbered steps under what Buildy learned: 1 the
 * screening, 2 review (send the call link, or decline), 3 the interview call,
 * 4 its transcript, 5 the final decision, 6 their welcome in the group. The
 * bar at the top shows where it is, and takes you to a step. Then the
 * WhatsApp conversation and how to reach them.
 */
function ExplorerApplication({ id }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const { app, status, load } = useApplication(id);
    const [deciding, setDeciding] = useState('');
    const [outcome, setOutcome] = useState(null);
    const [menu, setMenu] = useState(false);
    const [notice, setNotice] = useNotice();
    // Steps opened or folded by hand; the step to do now and a decline stay open.
    const [opened, setOpened] = useState({});
    // A booked call ending moves the steps on: look again each minute.
    const [, setMinute] = useState(0);
    useEffect(() => {
        const timer = setInterval(() => setMinute((n) => n + 1), 60e3);
        return () => clearInterval(timer);
    }, []);
    // "Send a reminder" in a list's menu opens it here.
    useEffect(() => {
        if (!app || params.get('do') !== 'remind') return;
        if (app.owesReply) setDeciding('remind');
        setParams((prev) => { const next = new URLSearchParams(prev); next.delete('do'); return next; }, { replace: true });
    }, [app, params]);

    if (status === 'missing') return <Empty icon={Inbox} title={t('lks.explorer.missing')}>
        <p>{t('lks.explorer.missingHint')}</p>
        <Btn variant="secondary" to={LIST}>{t('lks.explorer.title')}</Btn>
    </Empty>;
    if (!app) return status === 'error' ? <StaffError onRetry={load}>{t('lks.explorer.loadFailed')}</StaffError>
        : <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>;

    const [tag, tone] = statusTag(t, app.status, Boolean(app.groupInvitedAt), Boolean(app.withStaff));
    const first = app.preferredName || firstName(app.name);
    const transcript = Boolean(app.crm?.transcriptAt);
    const stateOf = (n) => stepState(app, n, transcript);
    // A step still to come opens only when it has something to do early: the final decision, or the introduction's draft.
    const canOpen = (n) => canToggleStep(app, n, stateOf(n));
    // While the team decides, the score they decide on is open: at review (step 2) the
    // screening's, with Buildy's call; at the final decision (step 5) the one after the call.
    const openAtFirst = (n) => (n === 1 && stateOf(2) === 'now' && Boolean(app.profile || app.buildy))
        || (n === 4 && stateOf(5) === 'now' && Boolean(app.crm?.score));
    const isOpen = (n) => ['now', 'declined'].includes(stateOf(n)) || (canOpen(n) && Boolean(opened[n] ?? openAtFirst(n)));
    const toggle = (n) => setOpened((o) => ({ ...o, [n]: !isOpen(n) }));
    const goTo = (n) => {
        if (canOpen(n)) setOpened((o) => ({ ...o, [n]: true }));
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        requestAnimationFrame(() => document.getElementById('lks-step-' + n)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }));
    };
    const decided = (result) => {
        setOutcome({ ...result, kind: deciding });
        // The step it was decided in stays open, to show whether the message went.
        const where = { approve: 2, decline: 2, invite: 5, declineAfter: 5 }[deciding];
        if (where) setOpened((o) => ({ ...o, [where]: true }));
        setDeciding('');
        load();
    };
    const menuDone = (result) => {
        setMenu(false);
        if (result?.deleted) { navigate(LIST, { replace: true, state: { notice: result.notice } }); return; }
        setNotice(result?.notice || '');
        load();
    };
    const step = (n, line, body, extra = {}) => <Step key={n} n={n} state={stateOf(n)} line={line} tag={extra.tag} alert={extra.alert}
        open={isOpen(n)} canOpen={canOpen(n) && !['now', 'declined'].includes(stateOf(n))} onToggle={() => toggle(n)}>{body}</Step>;
    const lines = stepLines(t, app, lang, transcript, stateOf);
    const transcriptAlert = stateOf(4) === 'now';
    const unfinished = app.status === 'interview' || app.canHandBack;

    return <>
        <div className="lks-applicant lks-applicant-head">
            <ApplicantAvatar app={app} />
            <div>
                <h1 className="lk-title">{app.name}</h1>
                <p className="lk-meta"><Tag tone={tone}>{tag}</Tag></p>
            </div>
            <RowMenuButton name={app.name} onClick={() => setMenu(true)} />
            <p className="lk-meta lks-applicant-code">{[app.code, t('lks.explorer.applied', { date: stamp(app.createdAt, t, lang, true) })].join(' · ')}</p>
        </div>
        {status === 'error' && <StaffError onRetry={load}>{t('lks.explorer.loadFailed')}</StaffError>}
        <Notice text={notice} />
        {app.archivedAt && <StaffNote>{t('lks.explorer.archivedNote')}</StaffNote>}
        <AlertedNotes alerts={app.alerts} lang={lang} />
        {outcome?.conflict && <StaffNote role="status">{t('lks.explorer.conflict')}</StaffNote>}
        <StepBar app={app} transcript={transcript} stateOf={stateOf} onGo={goTo} />
        <LearnedCard app={app} onScore={() => goTo(app.crm?.score ? 4 : 1)} />
        <ScoreAgain app={app} onScored={load} />

        <div className="lks-steps">
            {step(1, lines[1], stateOf(1) === 'now' ? <>
                {app.status === 'awaiting' ? <StaffNote>{t('lks.explorer.notStarted')}</StaffNote> : <p>{t('lks.explorer.steps.screeningNow')}</p>}
                <Handling buildyTalking={app.status === 'interview' && !app.withStaff} showStaff={false} canHandBack={false}
                    buildyText={t('lks.inbox.buildyTalking')} onChange={load} take={() => adminApi.takeOverExplorer(app.id)} back={() => adminApi.handBackExplorer(app.id)} />
                <FollowUp app={app} outcome={outcome?.kind === 'remind' ? outcome : null} onRemind={() => setDeciding('remind')} />
            </> : <>
                <BuildyCall app={app} />
                <Breakdown app={app} />
                <p className="lk-meta lks-step-aside">{t('lks.explorer.steps.screeningDone')}</p>
            </>, { tag: stateOf(1) === 'done' && unfinished ? <Tag tone="warm">{t('lks.explorer.steps.notFinished')}</Tag> : null })}

            {step(2, lines[2], <>
                {stateOf(2) === 'now' && app.reviewReason && <div className="lks-callout">
                    <strong>{t('lks.explorer.why')}</strong>
                    <p>{app.reviewReason}</p>
                </div>}
                {stateOf(2) === 'now' && <Handling buildyTalking={false} showStaff={app.withStaff} withStaffBy={app.withStaffBy} canHandBack={app.canHandBack}
                    buildyText={t('lks.inbox.buildyTalking')} onChange={load} take={() => adminApi.takeOverExplorer(app.id)} back={() => adminApi.handBackExplorer(app.id)} />}
                <Decision app={app} outcome={outcome?.kind === 'approve' || outcome?.kind === 'decline' ? outcome : null} lang={lang} onDecide={setDeciding} />
                <BuildyLesson key={app.status} app={app} />
            </>)}

            {step(3, lines[3], <>
                <CallBooking app={app} lang={lang} />
                {stateOf(3) === 'now' && !transcript && <p className="lk-meta lks-step-aside">{t('lks.explorer.steps.otherWay')}{' '}
                    <button type="button" className="lk-textlink" aria-haspopup="dialog" onClick={() => setDeciding('transcript')}>{t('lks.explorer.steps.uploadLink')}</button></p>}
                <CallNotes app={app} />
            </>)}

            {step(4, lines[4], <TranscriptStep app={app} state={stateOf(4)} lang={lang} onUpload={() => setDeciding('transcript')} />,
                { alert: transcriptAlert, tag: transcriptAlert ? <Tag tone="missing">{t('lks.explorer.steps.missing')}</Tag> : null })}

            {step(5, lines[5], <AfterCall app={app} outcome={outcome?.kind === 'invite' || outcome?.kind === 'declineAfter' ? outcome : null} lang={lang}
                transcript={transcript} early={!transcript && !callOver(app)} onDecide={setDeciding} />)}

            {step(6, lines[6], app.introduction ? <Introduction app={app} lang={lang} onChange={load} />
                : <p>{t('lks.explorer.steps.line.welcomeNext')}</p>)}
        </div>

        <SectionHead title={t('lks.explorer.conversation')} />
        <ChatThread messages={app.messages} contactName={app.preferredName || firstName(app.name)} lang={lang} />
        {app.status !== 'awaiting' && <Composer windowOpen={app.windowOpen} closed={t('lks.explorer.windowClosed')}
            hint={app.status === 'interview' && !app.withStaff ? t('lks.inbox.takesOver') : undefined}
            onSend={async (text) => { const res = await adminApi.replyExplorer(app.id, text); load(); return res; }} />}
        <SectionHead title={t('lks.explorer.contact')} action={{ onClick: () => setDeciding('details'), label: t('lks.explorer.details.edit') }} />
        <Facts rows={[
            [t('lks.explorer.fields.goesBy'), app.preferredName],
            [t('lks.explorer.fields.email'), app.email],
            [t('lks.explorer.fields.whatsapp'), app.phone],
            [t('lks.explorer.fields.language'), t('lks.explorer.language.' + languageLabel(app.language))],
            [t('lks.explorer.fields.events'), t(app.eventEmails ? 'lks.explorer.optedIn' : 'lks.explorer.notOptedIn')],
            [t('lks.explorer.fields.terms'), termsLine(t, app, lang)],
        ]} />
        {deciding === 'declineAfter' ? <NotNowSheet app={app} onClose={() => setDeciding('')} onDone={decided} />
            : deciding === 'decline' ? <DeclineSheet app={app} onClose={() => setDeciding('')} onDone={decided} />
                : deciding === 'details' ? <DetailsSheet app={app} onClose={() => setDeciding('')} onDone={() => { setDeciding(''); setNotice(t('lks.explorer.details.saved')); load(); }} />
                        : deciding === 'transcript' ? <CallSheet explorerId={app.id} name={first} onClose={() => setDeciding('')}
                            onDone={() => { setDeciding(''); setNotice(t('lks.crm.call.added')); load(); }} />
                            : deciding && <DecisionSheet app={app} kind={deciding} onClose={() => setDeciding('')} onDone={decided} />}
        {menu && <BuildyMenu record={menuRecord(t, app)} onClose={() => setMenu(false)} onDone={menuDone} />}
    </>;
}

/** Each step's line under its title: what's to do, or what happened and when. */
function stepLines(t, app, lang, transcript, stateOf) {
    const first = app.preferredName || firstName(app.name);
    const L = (key, values) => t('lks.explorer.steps.line.' + key, values);
    const st = (n) => stateOf(n);
    const off = (n) => st(n) === 'off' && t('lks.explorer.steps.notReached');
    const booking = !app.callStartAt ? null : app.callCanceledAt ? L('callCanceled')
        : L(callOver(app) ? 'callWas' : 'callBooked', { when: callTime(app.callStartAt, lang) });
    return {
        1: st(1) === 'now' ? L(app.status === 'awaiting' ? 'screeningWaiting' : 'screeningNow')
            : app.status === 'interview' ? L('screeningStaff') : app.profile ? L('screeningScored', { score: app.profile.score }) : L('screeningUnscored'),
        2: st(2) === 'declined' ? L('reviewDeclined', { when: stamp(app.decidedAt, t, lang) })
            : st(2) === 'done' ? L(app.decidedBy === 'buildy' ? 'reviewSentBuildy' : 'reviewSent', { when: stamp(app.decidedAt, t, lang) }) : L('review'),
        3: off(3) || (st(3) === 'next' ? L('callNext') : booking || (st(3) === 'now' && app.calendly ? L('callWaiting', { name: first }) : L('callNoBooking'))),
        4: off(4) || (st(4) === 'done' ? L('transcriptAdded', { when: stamp(app.crm?.transcriptAt, t, lang, true) })
            : st(4) === 'skipped' ? L('transcriptSkipped')
                : st(4) === 'now' && app.callStartAt ? L('transcriptNow', { when: stamp(app.callStartAt, t, lang, true) }) : L('transcriptNext')),
        5: off(5) || (st(5) === 'declined' ? (app.declineCode ? t('lks.declineReasons.' + app.declineCode) : t('lks.explorer.afterCall.declined'))
            : st(5) === 'done' ? L('finalApproved', { when: stamp(app.afterCallAt || app.groupInvitedAt, t, lang) }) : L('final')),
        6: off(6) || (st(6) === 'done' ? L('welcomeDone', { when: stamp(app.introducedAt, t, lang) }) : st(6) === 'now' ? L('welcomeNow', { name: first }) : L('welcomeNext')),
    };
}

/** The bar at the top: where the application is, and a button for each step that scrolls to it. */
/**
 * On a phone, once the step bar is stuck and the page scrolls on, it shrinks
 * to its six bars, floating just under the header with nothing behind them
 * (staff.css, .is-mini). The whole bar comes back at the top of the page.
 * Only a transform moves the bars, so the page under them doesn't shift.
 */
function useFloatingBar() {
    const mark = useRef(null);
    const bar = useRef(null);
    const [mini, setMini] = useState(false);
    useEffect(() => {
        const nav = bar.current;
        const spot = mark.current;
        if (!nav || !spot) return undefined;
        const phone = window.matchMedia('(max-width: 768px)');
        let stickyTop = 0, gap = 0, small = false, frame = 0;
        const set = (next) => { small = next; setMini(next); };
        const measure = () => {
            stickyTop = parseFloat(getComputedStyle(nav).top) || 0;
            const header = document.querySelector('.lk-appbar-wrap');
            const first = nav.querySelector('.lks-seg i');
            if (!header || !first) return;
            // offsetTop leaves out the transform, so this holds while the bars are moved.
            const shift = header.getBoundingClientRect().bottom + 2 - (stickyTop + first.offsetTop);
            nav.style.setProperty('--lks-shift', Math.round(shift) + 'px');
        };
        const check = () => {
            frame = 0;
            if (!phone.matches) { if (small) set(false); return; }
            const top = nav.getBoundingClientRect().top;
            const spotTop = spot.getBoundingClientRect().top;
            // Not stuck yet: how far the bar sits below its mark (folded margins can make it 0).
            if (top > stickyTop + 0.5) gap = top - spotTop;
            // How far the page has scrolled since the bar stuck.
            const past = top - spotTop - gap;
            const next = small ? past > 2 : past > 12;
            if (next !== small) set(next);
        };
        const onScroll = () => { if (!frame) frame = requestAnimationFrame(check); };
        const refresh = () => { measure(); check(); };
        refresh();
        document.fonts?.ready.then(refresh).catch(() => {});
        // The header grows with a call banner or a sub-menu.
        const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(refresh) : null;
        const header = document.querySelector('.lk-appbar-wrap');
        if (sizes) { sizes.observe(nav); if (header) sizes.observe(header); }
        // Capture: a scroll inside any scroller reaches here too.
        document.addEventListener('scroll', onScroll, { passive: true, capture: true });
        window.addEventListener('resize', refresh);
        phone.addEventListener?.('change', refresh);
        return () => {
            cancelAnimationFrame(frame);
            sizes?.disconnect();
            document.removeEventListener('scroll', onScroll, { capture: true });
            window.removeEventListener('resize', refresh);
            phone.removeEventListener?.('change', refresh);
        };
    }, []);
    return { mark, bar, mini };
}

function StepBar({ app, transcript, stateOf, onGo }) {
    const { t } = useTranslation();
    const { mark, bar, mini } = useFloatingBar();
    const current = currentStep(app, transcript);
    const name = (n) => t('lks.explorer.steps.names.' + n);
    const label = app.status === 'declined' ? t('lks.explorer.steps.declinedAt', { n: current, name: name(current) })
        : current > 6 ? t(transcriptMissing(app, transcript) ? 'lks.explorer.steps.allButTranscript' : 'lks.explorer.steps.allDone')
            : t('lks.explorer.steps.progress', { n: current, name: name(current) });
    return <><div ref={mark} className="lks-stepbar-mark" aria-hidden="true" />
    <nav ref={bar} className={cx('lks-stepbar', mini && 'is-mini')} aria-label={t('lks.explorer.steps.label')}>
        <p>{label}</p>
        <ol>
            {STEP_KEYS.map((_, i) => {
                const n = i + 1;
                const st = stateOf(n);
                return <li key={n}>
                    <button type="button" className={cx('lks-seg', 'lks-seg-' + st, n === 4 && st === 'now' && 'lks-seg-alert')} onClick={() => onGo(n)}
                        aria-current={n === current ? 'step' : undefined}
                        aria-label={t('lks.explorer.steps.goTo', { n, name: name(n), state: t('lks.explorer.steps.state.' + st) })}>
                        <span aria-hidden="true">{n}</span><i aria-hidden="true" />
                    </button>
                </li>;
            })}
        </ol>
    </nav></>;
}

/** One step: its number (a tick once done), title and line, and what to do in it. A step done can be folded open. */
function Step({ n, state, line, tag, alert, open, canOpen, onToggle, children }) {
    const { t } = useTranslation();
    const title = n + '. ' + t('lks.explorer.steps.names.' + n);
    const Mark = state === 'done' ? Check : state === 'declined' ? X : null;
    const inner = <>
        <span className="lks-step-num" aria-hidden="true">{Mark ? <Mark strokeWidth={2.4} /> : n}</span>
        <span className="lks-step-text"><strong>{title}</strong><small>{line}</small></span>
        {(tag || canOpen) && <span className="lks-step-end">{tag}{canOpen && (open ? <ChevronDown strokeWidth={STROKE} aria-hidden="true" /> : <ChevronRight strokeWidth={STROKE} aria-hidden="true" />)}</span>}
    </>;
    return <section id={'lks-step-' + n} className={cx('lks-step', 'lks-step-' + state, alert && 'lks-step-alert')} aria-label={title}>
        {canOpen ? <button type="button" className="lks-step-head" aria-expanded={open} onClick={onToggle}>{inner}</button>
            : <div className="lks-step-head">{inner}</div>}
        {open && children && <div className="lks-step-body">{children}</div>}
    </section>;
}

/**
 * Step 4: the call's transcript. Once the booked call is over and it isn't in,
 * the step turns orange (and stays so after the decision) until it is: Buildy
 * reads it into their CRM profile. Afterwards, the way to it in the CRM.
 */
function TranscriptStep({ app, state, lang, onUpload }) {
    const { t } = useTranslation();
    const first = app.preferredName || firstName(app.name);
    if (state === 'done') {
        const count = app.crm?.transcriptCount ?? app.crm?.calls ?? 1;
        return <>
            <p>{count > 1 ? t('lks.explorer.transcript.addedSome', { count, name: first }) : t('lks.explorer.transcript.added', { name: first })}</p>
            <div className="lk-actions">
                {app.crm?.id && <Btn variant="secondary" icon={FileText} to={'/admin/crm/' + encodeURIComponent(app.crm.id)}>{t('lks.explorer.transcript.open')}</Btn>}
                <Btn variant="secondary" icon={Upload} aria-haspopup="dialog" onClick={onUpload}>{t('lks.explorer.transcript.another')}</Btn>
            </div>
            <CallScore crm={app.crm} />
        </>;
    }
    const over = state === 'now' && app.callStartAt;
    return <>
        <div className="lks-transcript-card">
            <span className="lks-transcript-icon" aria-hidden="true"><FileText strokeWidth={STROKE} /></span>
            <p>{over ? t('lks.explorer.transcript.lede', { name: first, when: stamp(app.callStartAt, t, lang, true) }) : t('lks.explorer.transcript.ledeNoCall', { name: first })}</p>
        </div>
        <div className="lk-actions">
            <Btn className={over ? 'lks-flame' : undefined} variant={over ? 'primary' : 'secondary'} icon={Upload} aria-haspopup="dialog" onClick={onUpload}>{t('lks.explorer.transcript.upload')}</Btn>
        </div>
    </>;
}

/**
 * Step 4, once Buildy has read a call: its score from the screening and every
 * call, the CRM's (four things, 0–5 each, 5 points a step). It's the score at
 * the top from then on. While a call is being read, it says so.
 */
function CallScore({ crm }) {
    const { t } = useTranslation();
    const p = crm?.score;
    if (!p) return crm?.scoring ? <StaffNote role="status">{t('lks.explorer.callScore.reading')}</StaffNote> : null;
    return <>
        <SectionHead as="h3" title={t('lks.explorer.callScore.title')} />
        {crm.scoring && <p className="lk-meta" role="status">{t('lks.explorer.callScore.readingMore')}</p>}
        <div className="lk-groupbox lks-profile">
            <div className="lks-profile-head">
                <div className="lks-profile-score" role="img" aria-label={t('lks.explorer.profile.scoreLabel', { score: p.score })}>
                    <strong>{p.score}</strong><span>/100</span>
                </div>
                <div>
                    <Tag tone={FIT_TONES[p.fit]}>{t('lks.explorer.profile.fit.' + p.fit)}</Tag>
                    <p className="lk-meta">{t('lks.explorer.callScore.lede')}</p>
                </div>
            </div>
            <ul className="lks-profile-signals">
                {p.parts.map((part) => <li key={part.key} className={part.score > 0 ? 'lks-up' : 'lks-gap'}>
                    <span><strong className="lks-part">{t('lks.crm.metric.' + part.key)}</strong>{part.why}</span>
                    <b>{part.score > 0 ? '+' + part.score * 5 : '0'}</b>
                </li>)}
                <li className="lks-total"><span>{t('lks.explorer.learnedCard.total')}</span><b>{p.score}</b></li>
            </ul>
        </div>
    </>;
}

/** An interview Claude ran that Claude couldn't score when it ended: no score yet, and Score again. */
function ScoreAgain({ app, onScored }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    if (!app.canScore) return null;
    async function score() {
        setBusy(true);
        setError('');
        try {
            await adminApi.scoreExplorer(app.id);
            onScored();
        } catch (err) {
            setError(t(err?.status === 503 ? 'lks.explorer.scoreAgain.unavailable' : 'lks.queue.failedAction'));
        } finally {
            setBusy(false);
        }
    }
    return <div className="lks-callout">
        <strong>{t('lks.explorer.scoreAgain.title')}</strong>
        <p>{t('lks.explorer.scoreAgain.text')}</p>
        {error && <StaffError>{error}</StaffError>}
        <div className="lk-actions"><Btn variant="secondary" disabled={busy} onClick={score}>{t(busy ? 'lks.explorer.scoreAgain.busy' : 'lks.explorer.scoreAgain.button')}</Btn></div>
    </div>;
}

/**
 * An interview Buildy is running where the applicant owes the next reply:
 * staff can nudge them to finish. Buildy carries on when they answer.
 */
function FollowUp({ app, outcome, onRemind }) {
    const { t } = useTranslation();
    if (!app.owesReply) return null;
    const last = app.messages[app.messages.length - 1];
    const first = app.preferredName || firstName(app.name);
    const sent = app.reminders > 0 ? t('lks.explorer.remind.sentCount', { count: app.reminders, ago: app.remindedAt ? ago(app.remindedAt, t) : '' }) : '';
    const result = outcome && (outcome.template ? t('lks.explorer.remind.templateSent')
        : deliveryText(t, outcome.delivery, outcome.error) || t('lks.explorer.delivery.sent'));
    return <>
        <SectionHead as="h3" title={t('lks.explorer.remind.section')} />
        <div className="lk-groupbox lks-followup">
            <p>{t('lks.explorer.remind.lede', { name: first, ago: last ? ago(last.createdAt, t) : '' })}</p>
            {(sent || result) && <p className="lks-delivery" role="status">{[sent, result].filter(Boolean).join(' · ')}</p>}
            <div className="lk-actions">
                <Btn variant="secondary" icon={Bell} aria-haspopup="dialog" onClick={onRemind}>{t(app.reminders > 0 ? 'lks.explorer.remind.again' : 'lks.explorer.remind.button')}</Btn>
            </div>
        </div>
    </>;
}

// Buildy's profile lines: a key the locale words, with the applicant's words as the value.
const profileValue = (item) => (item.value ? sentence(item.value) : '');
const signalText = (t, item) => t('lks.explorer.profile.signal.' + item.key, { value: profileValue(item) || (item.key === 'lives' || item.key === 'building' ? 'El Salvador' : ''), defaultValue: item.key });
// Mid-sentence, their words keep their own case (“how their coffee roastery is going”).
const noteText = (t, group, item) => t('lks.explorer.profile.' + group + '.' + (item.key === 'owner' && !item.value ? 'ownerPlain' : item.key), { value: tidy(item.value), defaultValue: item.key });
const askedText = (question) => '“' + sentence(question).replace(/[?.!]*$/, '?') + '”';

/**
 * Buildy's compatibility score in full, in step 1: how well the applicant
 * fits BIES (0–100), and what added to it or was missing. It's fixed when the
 * screening ends; once Buildy has read a call, the score at the top is the one
 * after the call (step 4), and this one is the screening's. Staff decide.
 */
function Breakdown({ app }) {
    const { t } = useTranslation();
    const p = app.profile;
    if (!p) return null;
    return <>
        <SectionHead as="h3" title={t(app.crm?.score ? 'lks.explorer.learnedCard.screening' : 'lks.explorer.learnedCard.breakdown')} />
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
                <li className="lks-total"><span>{t('lks.explorer.learnedCard.total')}</span><b>{p.score}</b></li>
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
        <SectionHead as="h3" title={t('lks.explorer.profile.callTitle')} />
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

/**
 * Step 5, the final decision after the call (status scheduled: the call link
 * was sent): approve, which adds them to the community group, or decline for
 * now. Then what was decided, and how it went out. `early`: the call isn't
 * over yet (or wasn't booked), for a team that already spoke with them.
 */
function AfterCall({ app, outcome, lang, transcript, early, onDecide }) {
    const { t } = useTranslation();
    const first = app.preferredName || firstName(app.name);
    // Nothing went out when they were approved without a message.
    // Nothing went out on a conflict either (someone else decided first): it has no delivery.
    const sent = outcome?.delivery && outcome.delivery !== 'none' && (deliveryText(t, outcome.delivery, outcome.error) || t('lks.explorer.delivery.sent'));
    const delivery = sent && <div role="status">
        <p className="lks-delivery">{sent}</p>
        {outcome.delivery === 'held' && outcome.error && <p>{outcome.error}</p>}
    </div>;
    const by = app.afterCallBy ? t('lks.explorer.afterCall.by', { name: app.afterCallBy }) + ' · ' : '';
    const when = app.afterCallAt || app.groupInvitedAt;
    if (app.status === 'scheduled') return <>
        <p>{t(early ? 'lks.explorer.steps.finalEarly' : 'lks.explorer.afterCall.hint', { name: first })}</p>
        {!transcript && !early && <p className="lks-warnline"><AlertCircle strokeWidth={STROKE} aria-hidden="true" /><span>{t('lks.explorer.transcript.warn', { name: first })}</span></p>}
        <div className="lk-actions lks-decide">
            <Btn className="lks-go" icon={Check} aria-haspopup="dialog" onClick={() => onDecide('invite')}>{t('lks.explorer.afterCall.approve')}</Btn>
            <Btn className="lks-stop" icon={X} aria-haspopup="dialog" onClick={() => onDecide('declineAfter')}>{t('lks.explorer.notNow.submit')}</Btn>
        </div>
    </>;
    if (app.status === 'approved') return <div className="lks-decided lks-approved">
        <Check strokeWidth={STROKE} aria-hidden="true" />
        <div>
            <strong>{t('lks.explorer.afterCall.approved')}</strong>
            {when && <small>{by + fullDate(when, lang)}</small>}
            <p>{t(app.invitedQuietly ? 'lks.explorer.afterCall.addedByTeam' : 'lks.explorer.afterCall.inviteSent')}</p>
            {delivery}
        </div>
    </div>;
    if (app.status === 'declined' && app.afterCallAt) {
        // A "not now" with a message the team wrote: this decision's outcome, or the message itself once the page reloads.
        // Theirs is the team's message written with the decline (within a couple of minutes of it), not a later reply.
        const said = app.declineCode && (outcome?.delivery && outcome.delivery !== 'none' ? outcome
            : (app.messages || []).find((m) => m.direction === 'out' && m.author === 'team'
                && Math.abs(new Date(m.createdAt) - new Date(app.afterCallAt)) < 2 * 60e3));
        return <>
        <div className="lks-decided lks-declined">
            <X strokeWidth={STROKE} aria-hidden="true" />
            <div>
                <strong>{app.declineCode ? t('lks.explorer.notNow.declined', { reason: t('lks.declineReasons.' + app.declineCode) }) : t('lks.explorer.afterCall.declined')}</strong>
                <small>{by + fullDate(app.afterCallAt, lang)}</small>
                {app.declineReason && <p>{app.declineReason}</p>}
                {!app.declineCode ? delivery : said ? <div role="status">
                    <p className="lks-delivery">{deliveryText(t, said.delivery, said.error) || t('lks.explorer.delivery.sent')}</p>
                    {said.delivery === 'held' && <p>{t('lks.explorer.notNow.held', { name: first })}</p>}
                </div> : <p>{t('lks.explorer.notNow.kept', { name: first })}</p>}
                {outcome?.followUpError && <p role="alert">{outcome.followUpError}</p>}
            </div>
        </div>
        {app.crm?.followUp && <FollowUpCard followUp={app.crm.followUp} lang={lang} compact />}
        {/* They came back ready (to pay, say): approved after all, and added to the group. */}
        <div className="lk-actions lks-decide">
            <Btn variant="secondary" className="lks-go-outline" icon={Check} aria-haspopup="dialog" onClick={() => onDecide('invite')}>{t('lks.explorer.notNow.approveNow')}</Btn>
        </div>
        </>;
    }
    return null;
}

/**
 * Step 2, the decision at review: Send call link (green) or Decline (red)
 * while it waits for the team, else who decided and how it went out.
 */
function Decision({ app, outcome, lang, onDecide }) {
    const { t } = useTranslation();
    if (app.status === 'review' || app.status === 'interview' && app.withStaff) return <div className="lk-actions lks-decide">
        <Btn className="lks-go" icon={Send} aria-haspopup="dialog" onClick={() => onDecide('approve')}>{t('lks.explorer.approve')}</Btn>
        <Btn className="lks-stop" icon={X} aria-haspopup="dialog" onClick={() => onDecide('decline')}>{t('lks.explorer.decline')}</Btn>
    </div>;
    // An interview in progress: Handling says Buildy is talking and offers the hand-off.
    if (app.status === 'interview') return null;
    if (!['scheduled', 'approved', 'declined'].includes(app.status)) return <StaffNote>{t('lks.explorer.notStarted')}</StaffNote>;
    const called = app.status !== 'declined' || Boolean(app.afterCallAt);
    const who = called ? (app.decidedBy === 'buildy' ? 'approvedBuildy' : app.decidedQuietly ? 'approvedQuiet' : 'approvedTeam') : 'declinedTeam';
    const Icon = called ? Send : X;
    // Nothing went out on a conflict either (someone else decided first): it has no delivery.
    const sent = outcome?.delivery && outcome.delivery !== 'none' && (deliveryText(t, outcome.delivery, outcome.error) || t('lks.explorer.delivery.sent'));
    return <div className={'lks-decided ' + (called ? 'lks-approved' : 'lks-declined')}>
        <Icon strokeWidth={STROKE} aria-hidden="true" />
        <div>
            <strong>{t('lks.explorer.' + who)}</strong>
            {app.decidedAt && <small>{fullDate(app.decidedAt, lang)}</small>}
            {!called && app.declineReason && <p>{app.declineReason}</p>}
            {app.decidedQuietly && <p>{t(called ? 'lks.explorer.approvedQuietNote' : 'lks.explorer.declineSheet.declinedQuiet')}</p>}
            {sent && <div role="status">
                <p className="lks-delivery">{sent}</p>
                {outcome.delivery === 'held' && outcome.error && <p>{outcome.error}</p>}
            </div>}
        </div>
    </div>;
}

/**
 * Step 3: the call they booked on Calendly with the call link, read every few
 * minutes (server/src/services/calendly.ts): when, with whom, and when they
 * booked it; or that they canceled; or, while the link waits, that they
 * haven't booked yet.
 */
function CallBooking({ app, lang }) {
    const { t } = useTranslation();
    if (!app.callStartAt) return app.calendly && app.status === 'scheduled' ? <p className="lks-call-none">{t('lks.explorer.booking.notYet')}</p> : null;
    const when = callTime(app.callStartAt, lang);
    if (app.callCanceledAt) return <div className="lks-call-booking">
        <strong>{t('lks.explorer.booking.canceled')}</strong>
        <small>{t('lks.explorer.booking.wasFor', { when })}</small>
    </div>;
    const details = [app.callHost && t('lks.explorer.booking.host', { name: app.callHost }),
        app.callBookedAt && t('lks.explorer.booking.bookedOn', { when: dayLabel(app.callBookedAt, t, lang) })].filter(Boolean).join(' · ');
    return <div className="lks-call-booking">
        <strong>{t(callOver(app) ? 'lks.explorer.list.callWas' : 'lks.explorer.booking.booked', { when })}</strong>
        {details && <small>{details}</small>}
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
    if (!call || call.hidden) return null;
    const differs = call.agreed === false;
    return <>
        <SectionHead as="h3" title={t('lks.explorer.call.title')} />
        <div className="lk-groupbox lks-call">
            <div className="lks-call-head">
                <img src={buildyArt} alt="" />
                <div>
                    <div className="lks-call-title">
                        <strong>{t('lks.explorer.call.' + call.call)}</strong>
                        {call.agreed !== null && app.decidedBy !== 'buildy' && <Tag tone={differs ? 'warm' : 'good'}>{t(differs ? 'lks.explorer.call.differs' : 'lks.explorer.call.agrees')}</Tag>}
                    </div>
                    {call.reason && <p>{call.reason}</p>}
                </div>
            </div>
        </div>
    </>;
}

/** The team decided otherwise than Buildy: what Buildy should have noticed, for its rules. */
function BuildyLesson({ app }) {
    const { t } = useTranslation();
    const call = app.buildy;
    const [saved, setSaved] = useState(call?.note || '');
    const [draft, setDraft] = useState(null);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState('');
    if (!call || call.hidden || app.decidedBy === 'buildy' || call.agreed !== false) return null;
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

    return <form className="lk-groupbox lks-call lks-lesson" onSubmit={save} noValidate>
        <p className="lks-lesson-head"><strong>{t('lks.explorer.call.' + call.call)}</strong> <Tag tone="warm">{t('lks.explorer.call.differs')}</Tag></p>
        <Field label={t('lks.explorer.call.note')} hint={t('lks.explorer.call.noteHint')} as="textarea" rows={2} maxLength={500}
            value={note} disabled={busy} onChange={(e) => { setDraft(e.target.value); setResult(''); }} />
        {result === 'failed' && <StaffError>{t('lks.explorer.call.noteFailed')}</StaffError>}
        {result === 'saved' && <p className="lk-meta" role="status">{t('lks.explorer.call.noteSaved')}</p>}
        <Btn type="submit" variant="secondary" disabled={busy || note.trim() === saved}>{t('lks.explorer.call.saveNote')}</Btn>
    </form>;
}

/**
 * Buildy's calls (/admin/buildy/explorer/score): how often Buildy agreed with
 * the team's last decisions, against the 95% it needs before auto-approval is
 * worth switching on, and the applications where the team decided otherwise.
 */
function BuildyScore() {
    const { t, i18n } = useTranslation();
    const [state, setState] = useState({ score: null, autoApprove: null, status: 'loading' });
    // Taking a decision out of the score (a test application, say), and putting one back.
    const [removing, setRemoving] = useState(null);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [done, setDone] = useState('');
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
    const teamWord = (decision, afterCall) => t('lks.explorer.status.' + (decision === 'declined' && afterCall ? 'declinedAfterCall' : decision));

    async function setRemoved(row, removed) {
        setBusy(row.id);
        setError('');
        try {
            await adminApi.setExplorerScoreRemoved(row.id, removed);
            setRemoving(null);
            setDone(t(removed ? 'lks.explorer.score.remove.done' : 'lks.explorer.score.remove.back', { name: row.name }));
            await load();
        } catch {
            setError(t('lks.queue.failedAction'));
        } finally {
            setBusy('');
        }
    }

    return <>
        {title}
        {done && <StaffNote role="status">{done}</StaffNote>}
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
                meta={[t('lks.explorer.score.versus', { buildy: t('lks.explorer.call.' + d.call), team: t('lks.explorer.status.' + (d.decision === 'declined' && d.afterCall ? 'declinedAfterCall' : d.decision)) }),
                    d.decidedAt ? when.format(new Date(d.decidedAt)) : '', d.note ? '“' + d.note + '”' : t('lks.explorer.score.noNote')].filter(Boolean).join(' · ')}
                to={LIST + '/' + encodeURIComponent(d.id)} />)}
        </GroupBox> : <StaffNote>{t('lks.explorer.score.noDifferences')}</StaffNote>}
        {s.history?.length > 0 && <>
            <SectionHead title={t('lks.explorer.score.log.title')} />
            <DecisionLog history={s.history} list={LIST} onRemove={(row) => { setError(''); setDone(''); setRemoving(row); }} />
        </>}
        {s.removed?.length > 0 && <>
            <SectionHead title={t('lks.explorer.score.removed.title')} />
            <GroupBox>
                {s.removed.map((r) => <Row key={r.id} lead={<MemberAvatar person={{ name: r.name }} />} title={r.name}
                    meta={[t('lks.explorer.score.versus', { buildy: t('lks.explorer.call.' + r.call), team: teamWord(r.decision, r.afterCall) }),
                        t('lks.explorer.score.removed.by', { name: r.removedBy || t('lks.explorer.score.removed.someone'), date: when.format(new Date(r.removedAt)) })].join(' · ')}
                    end={<Btn variant="secondary" disabled={busy === r.id} onClick={() => setRemoved(r, false)}>{t('lks.explorer.score.removed.putBack')}</Btn>} />)}
            </GroupBox>
            {!removing && error && <StaffError>{error}</StaffError>}
        </>}
        {removing && <BottomSheet title={t('lks.explorer.score.remove.title', { name: removing.name })} onClose={() => setRemoving(null)} className="lks-sheet">
            <p className="lk-meta">{t('lks.explorer.score.remove.lede')}</p>
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn variant="danger" icon={X} disabled={busy === removing.id} onClick={() => setRemoved(removing, true)}>{t('lks.explorer.score.remove.confirm')}</Btn>
                <Btn variant="secondary" disabled={busy === removing.id} onClick={() => setRemoving(null)}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </BottomSheet>}
    </>;
}

/**
 * The introduction Buildy posts in Builders in El Salvador when the applicant
 * joins. Buildy drafts it from the interview; staff can rewrite it for the
 * person. With automatic introductions on (autoIntroductions), the digest bot
 * posts it when their number joins the group; "Post it now" has it post it
 * whenever staff ask (they joined from another number, or the switch is off).
 * Without the bot set up (botIntroductions), staff copy it into the group
 * themselves. "Mark as introduced": the team did it by hand, so Buildy won't.
 */
function Introduction({ app, lang, onChange }) {
    const { t } = useTranslation();
    const [copied, setCopied] = useState(null);
    const [draft, setDraft] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    if (!app.introduction) return null;
    const first = app.preferredName || firstName(app.name);
    const copy = async () => setCopied(await copyText(app.introduction));
    const head = <SectionHead as="h3" title={t('lks.explorer.intro.title')} />;

    async function act(request, after) {
        setBusy(true);
        setError('');
        try {
            await request();
            after?.();
            onChange();
        } catch (err) {
            setError(err?.status === 409 ? t('lks.explorer.intro.changed') : err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
        } finally {
            setBusy(false);
        }
    }

    if (app.introducedAt) return <>{head}
        <div className="lk-groupbox lks-intro">
            <p className="lks-intro-text">{app.introduction}</p>
            <div className="lks-intro-foot"><small>{app.introducedBy != null
                ? t('lks.explorer.intro.marked', { by: app.introducedBy || t('lks.explorer.intro.theTeam'), date: fullDate(app.introducedAt, lang) })
                : t('lks.explorer.intro.posted', { name: first, date: fullDate(app.introducedAt, lang) })}</small></div>
        </div>
    </>;

    if (draft !== null) {
        const text = draft.trim();
        const save = (event) => {
            event.preventDefault();
            if (!text || busy) return;
            // Buildy's draft, unchanged, stays Buildy's (it follows the interview if Claude scores it again).
            act(() => adminApi.saveExplorerIntro(app.id, text === app.introductionDraft.trim() ? '' : text), () => setDraft(null));
        };
        return <>{head}
            <form className="lk-groupbox lks-intro lks-form" onSubmit={save} noValidate>
                <Field label={t('lks.explorer.intro.label')} hint={t('lks.explorer.intro.hint', { name: first })} as="textarea" rows={10} maxLength={1500}
                    value={draft} disabled={busy} onChange={(event) => { setDraft(event.target.value); setError(''); }} />
                <div className="lks-message-tools">
                    <span className="lks-message-problem" role="status">{text ? '' : t('lks.explorer.intro.empty')}</span>
                    {draft !== app.introductionDraft && <button type="button" className="lk-textlink" disabled={busy} onClick={() => setDraft(app.introductionDraft)}>{t('lks.explorer.intro.useDraft')}</button>}
                </div>
                {error && <StaffError>{error}</StaffError>}
                <div className="lk-actions">
                    <Btn type="submit" disabled={busy || !text}>{t('lks.explorer.intro.save')}</Btn>
                    <Btn variant="secondary" disabled={busy} onClick={() => { setDraft(null); setError(''); }}>{t('lks.explorer.cancel')}</Btn>
                </div>
            </form>
        </>;
    }

    const who = app.introEditedBy != null ? (app.introEditedBy ? t('lks.explorer.intro.editedBy', { name: app.introEditedBy }) : t('lks.explorer.intro.edited')) : t('lks.explorer.intro.byBuildy');
    const approved = app.status === 'approved';
    // Buildy posts it by itself only with the bot set up and automatic introductions on.
    const auto = app.botIntroductions && app.autoIntroductions;
    const when = !auto ? t(approved ? 'lks.explorer.intro.ready' : 'lks.explorer.intro.draft')
        : approved ? t('lks.explorer.intro.whenJoins', { name: first }) : t('lks.explorer.intro.whenApproved', { name: first });
    const postable = app.botIntroductions && approved;
    return <>{head}
        <div className="lk-groupbox lks-intro">
            <p className="lks-intro-text">{app.introduction}</p>
            <div className="lks-intro-foot">
                <small>{(auto ? who + ' ' : '') + when}</small>
                <div className="lks-intro-actions">
                    <Btn variant="secondary" icon={Pencil} onClick={() => { setDraft(app.introduction); setCopied(null); }}>{t('lks.explorer.intro.edit')}</Btn>
                    <Btn variant="secondary" onClick={copy}>{t('lks.explorer.intro.copy')}</Btn>
                </div>
            </div>
            {postable && <div className="lks-intro-foot">
                <small>{app.introRequestedAt ? t('lks.explorer.intro.requested') : t(auto ? 'lks.explorer.intro.missed' : 'lks.explorer.intro.manual', { name: first })}</small>
                {!app.introRequestedAt && <button type="button" className="lk-textlink" disabled={busy} onClick={() => act(() => adminApi.postExplorerIntro(app.id))}>{t('lks.explorer.intro.postNow')}</button>}
            </div>}
            {approved && <div className="lks-intro-foot">
                <small>{t('lks.explorer.intro.doneHint', { name: first })}</small>
                <button type="button" className="lk-textlink" disabled={busy} onClick={() => act(() => adminApi.markExplorerIntroduced(app.id))}>{t('lks.explorer.intro.markDone')}</button>
            </div>}
            {error && <StaffError>{error}</StaffError>}
            {copied !== null && <p className="lk-meta" role="status">{t(!copied ? 'lks.explorer.intro.copyFailed' : approved ? 'lks.explorer.intro.copied' : 'lks.explorer.intro.copiedDraft')}</p>}
        </div>
    </>;
}

const CONSENT_VIA = ['website', 'whatsapp_button', 'whatsapp_typed', 'whatsapp_answer'];
/** When and how they agreed to the Membership Terms: "Agreed 9 Dec 2026, 10:42 · tapped I agree on WhatsApp". */
function termsLine(t, app, lang) {
    if (!app.consentAt) return '';
    const agreed = t('lks.explorer.terms.agreed', { date: fullDate(app.consentAt, lang) });
    return CONSENT_VIA.includes(app.consentVia) ? agreed + ' · ' + t('lks.explorer.terms.' + app.consentVia) : agreed;
}

/** Label and value lines; empty values are left out. */
function Facts({ rows }) {
    const shown = rows.filter(([, value]) => value);
    if (!shown.length) return null;
    return <dl className="lk-groupbox lks-kv">
        {shown.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>;
}

/**
 * What Buildy learned, at the top: the score (tap it for the breakdown), then
 * what they said. The score is the screening's until Buildy has read a call,
 * then the one after the call.
 */
function LearnedCard({ app, onScore }) {
    const { t } = useTranslation();
    const l = app.learned || {};
    const afterCall = app.crm?.score;
    const p = decisionProfile(app);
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
    ].filter(([, value]) => value);
    const interviewing = app.status === 'awaiting' || (app.status === 'interview' && !app.withStaff);
    if (!p && !rows.length && !l.offRecord && !interviewing) return null;
    return <>
        <SectionHead title={t('lks.explorer.learned')} />
        <div className="lk-groupbox lks-learned">
            {p && <button type="button" className="lks-score-btn" aria-haspopup="dialog" onClick={onScore}
                aria-label={t(afterCall ? 'lks.explorer.learnedCard.openAfter' : 'lks.explorer.learnedCard.open', { score: p.score, fit: t('lks.explorer.profile.fit.' + p.fit) })}>
                <span className="lks-profile-score"><strong>{p.score}</strong><span>/100</span></span>
                <span className="lks-score-side">
                    <Tag tone={FIT_TONES[p.fit]}>{t('lks.explorer.profile.fit.' + p.fit)}</Tag>
                    {afterCall && <span className="lk-meta lks-score-when">{t('lks.explorer.learnedCard.afterCall')}</span>}
                    <span className="lks-score-more">{t('lks.explorer.learnedCard.breakdown')}<ChevronRight strokeWidth={STROKE} aria-hidden="true" /></span>
                </span>
            </button>}
            {!p && interviewing && <p className="lk-meta">{t('lks.explorer.learnedCard.pending', { name: app.preferredName || firstName(app.name) })}</p>}
            {l.offRecord && <StaffNote>{t('lks.explorer.offRecord')}</StaffNote>}
            {rows.length > 0 && <dl className="lks-kv">
                {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>}
        </div>
    </>;
}

/**
 * Approve (the link to book a call), after the call invite to the group, or
 * remind them to finish the interview: the WhatsApp message the applicant
 * gets, then send it. Staff can rewrite the approval, the invitation and
 * (within WhatsApp's 24 hours) the reminder for the person, as long as its
 * link stays in it; later, a reminder is the template Meta approved and can't
 * be changed. Declining is DeclineSheet (at review) and NotNowSheet (after the call).
 */
function DecisionSheet({ app, kind, onClose, onDone }) {
    const { t, i18n } = useTranslation();
    const approving = kind === 'approve', inviting = kind === 'invite', reminding = kind === 'remind';
    // Approving after the call: send the group invite, or add them to the group by hand (nothing sent).
    const [byHand, setByHand] = useState(false);
    const [settings, setSettings] = useState(null);
    const [message, setMessage] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // The message carries a link from WhatsApp settings: show the one that will go out.
    useEffect(() => {
        let live = true;
        adminApi.explorerSettings().then((s) => { if (live) setSettings(s || {}); }).catch(() => { if (live) setSettings({}); });
        return () => { live = false; };
    }, []);

    const link = approving ? settings?.callLink || '' : inviting ? settings?.inviteLink || '' : '';
    const template = reminding && !app.windowOpen;
    const editable = approving || (inviting && !byHand) || (reminding && !template);
    // Their own call link: name and email filled in on Calendly, and the code their booking is found by.
    const standard = approving ? callMessage(app.name, app.callLink || link || t('lks.explorer.callLinkMissing'))
        : inviting ? groupMessage(app.name, link || t('lks.explorer.inviteMissing'))
            : template ? app.reminderTemplate : app.reminder;
    // The default message, once the link it carries is known; then it's theirs to rewrite.
    useEffect(() => { if (settings && editable && message === null) setMessage(standard); }, [settings]);
    const text = message ?? '';
    const noInvite = inviting && !byHand && settings !== null && !settings.inviteLink;
    const noTemplate = template && settings !== null && !settings.reminderTemplate;
    const problem = editable && message !== null && !noInvite ? messageProblem(t, text, link) : '';
    const ready = settings !== null && !noInvite && !noTemplate && !problem && (!editable || message !== null);

    async function submit(event) {
        event.preventDefault();
        if (busy || !ready) return;
        setBusy(true);
        setError('');
        // Only a rewritten message is sent along: otherwise the server words it.
        const custom = editable && text.trim() !== standard.trim() ? text.trim() : undefined;
        try {
            const result = approving ? await adminApi.approveExplorer(app.id, custom ? { text: custom } : {})
                : inviting ? await adminApi.inviteExplorerToGroup(app.id, byHand ? { quiet: true } : custom ? { text: custom } : {})
                    : await adminApi.remindExplorer(app.id, custom);
            onDone({ delivery: result?.delivery, error: result?.error || '', template: Boolean(result?.template) });
        } catch (err) {
            // Someone else got there first: the page reloads and shows what they did.
            if (err?.status === 409) { onDone({ conflict: true }); return; }
            if (err?.status === 422) { setSettings((s) => ({ ...s, ...(inviting ? { inviteLink: '' } : { reminderTemplate: '' }) })); setBusy(false); return; }
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }

    const first = firstName(app.name);
    const title = approving ? t('lks.explorer.approveTitle', { name: first }) : inviting ? t('lks.explorer.group.title', { name: first }) : t('lks.explorer.remind.title', { name: first });
    const send = approving ? t('lks.explorer.approveSend') : inviting ? t(byHand ? 'lks.explorer.group.approve' : 'lks.explorer.group.send') : t('lks.explorer.remind.send');
    // What happens to their introduction once they're approved.
    const introNote = inviting && settings && t(settings.autoIntroductions ? 'lks.explorer.group.introAuto' : 'lks.explorer.group.introOff', { name: first });
    const hint = approving ? t('lks.explorer.message.approveHint') : inviting ? t('lks.explorer.message.inviteHint') : t('lks.explorer.message.remindHint');
    return <BottomSheet title={title} onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            {inviting && <fieldset className="lks-crm-stages">
                <legend className="lk-meta">{t('lks.explorer.group.lede', { name: first })}</legend>
                {[[false, 'viaInvite'], [true, 'byHand']].map(([hand, key]) => <label key={key} className="lks-crm-stage">
                    <input type="radio" name="approval" checked={byHand === hand} disabled={busy} onChange={() => { setByHand(hand); setError(''); }} />
                    <span><strong>{t('lks.explorer.group.' + key)}</strong><small>{t('lks.explorer.group.' + key + 'Hint')}</small></span>
                </label>)}
            </fieldset>}
            {editable && !noInvite ? <>
                <Field className="lks-message" label={t('lks.explorer.message.label')} hint={hint} as="textarea" rows={approving ? 11 : reminding ? 8 : 7} maxLength={4096}
                    value={text} disabled={busy || message === null} onChange={(e) => { setMessage(e.target.value); setError(''); }} />
                <div className="lks-message-tools">
                    <span className="lks-message-problem" role="status">{problem}</span>
                    {message !== null && text !== standard && <button type="button" className="lk-textlink" disabled={busy} onClick={() => setMessage(standard)}>{t('lks.explorer.message.reset')}</button>}
                </div>
            </> : !noInvite && !(inviting && byHand) && <div className="lks-preview">
                <span>{template ? t('lks.explorer.remind.templateName', { name: settings?.reminderTemplate || 'explorer_reminder' }) : t('lks.explorer.preview')}</span>
                <p>{standard}</p>
            </div>}
            {template && !noTemplate && <StaffNote>{t('lks.explorer.remind.templateNote')}</StaffNote>}
            {noTemplate && <StaffError>{t('lks.explorer.remind.noTemplate')}</StaffError>}
            {!i18n.language?.startsWith('en') && !(inviting && byHand) && <StaffNote>{t('lks.explorer.english')}</StaffNote>}
            {noInvite && <StaffError>{t('lks.explorer.noInvite')}</StaffError>}
            {!template && !(inviting && byHand) && <StaffNote>{t(app.windowOpen ? 'lks.explorer.windowOpen' : 'lks.explorer.windowClosed')}</StaffNote>}
            {inviting && !app.crm?.transcriptAt && <p className="lks-warnline"><AlertCircle strokeWidth={STROKE} aria-hidden="true" /><span>{t('lks.explorer.transcript.warn', { name: first })}</span></p>}
            {introNote && <StaffNote>{introNote}</StaffNote>}
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" className={approving || inviting ? 'lks-go' : undefined} disabled={busy || !ready}>{send}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}

/**
 * Declining at review: a note for the team (never sent), and the WhatsApp
 * message, all of it theirs to rewrite (Buildy's words to start from), or none
 * at all: a screening that stopped early, say, or someone already told. They
 * stay in the CRM.
 */
function DeclineSheet({ app, onClose, onDone }) {
    const { t, i18n } = useTranslation();
    const first = app.preferredName || firstName(app.name);
    const [note, setNote] = useState('');
    // Nobody from the team has spoken to them yet: a message, unless the team says not.
    const [sending, setSending] = useState(true);
    const standard = declineMessage(app.name);
    const [message, setMessage] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const text = message ?? standard;
    const problem = sending ? messageProblem(t, text, '') : '';
    const score = app.profile?.score;

    async function submit(event) {
        event.preventDefault();
        if (busy || problem) return;
        setBusy(true);
        setError('');
        try {
            const result = await adminApi.declineExplorer(app.id, note.trim(), sending ? { message: text.trim() } : { quiet: true });
            onDone({ delivery: result?.delivery, error: result?.error || '' });
        } catch (err) {
            if (err?.status === 409) { onDone({ conflict: true }); return; }
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }

    return <BottomSheet title={t('lks.explorer.declineTitle', { name: first })} onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            <Field label={t('lks.explorer.declineSheet.note')} hint={t('lks.explorer.declineSheet.noteHint', { name: first })} as="textarea" rows={2} maxLength={550}
                value={note} disabled={busy} placeholder={t('lks.explorer.declineSheet.notePlaceholder')} onChange={(e) => { setNote(e.target.value); setError(''); }} />
            <label className="lks-crm-filter lks-sheet-switch">
                <Switch checked={sending} disabled={busy} onChange={(on) => { setSending(on); setError(''); }} label={t('lks.explorer.declineSheet.send', { name: first })} />
                <span>{t('lks.explorer.declineSheet.send', { name: first })}</span>
            </label>
            {sending ? <>
                <Field className="lks-message" label={t('lks.explorer.message.label')} hint={t('lks.explorer.declineSheet.messageHint')} as="textarea" rows={8} maxLength={4096}
                    value={text} disabled={busy} onChange={(e) => { setMessage(e.target.value); setError(''); }} />
                <div className="lks-message-tools">
                    <span className="lks-message-problem" role="status">{problem}</span>
                    {message !== null && text !== standard && <button type="button" className="lk-textlink" disabled={busy} onClick={() => setMessage(null)}>{t('lks.explorer.message.reset')}</button>}
                </div>
                {!i18n.language?.startsWith('en') && <StaffNote>{t('lks.explorer.english')}</StaffNote>}
                <StaffNote>{t(app.windowOpen ? 'lks.explorer.windowOpen' : 'lks.explorer.windowClosed')}</StaffNote>
            </> : <StaffNote>{t('lks.explorer.declineSheet.quiet', { name: first })}</StaffNote>}
            <p className="lk-meta">{score != null ? t('lks.explorer.declineSheet.keepsScore', { name: first, score }) : t('lks.explorer.declineSheet.keeps', { name: first })}</p>
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" className="lks-stop" icon={X} disabled={busy || Boolean(problem)}>{t(sending ? 'lks.explorer.declineSend' : 'lks.explorer.declineSheet.submitQuiet')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}

/**
 * Not now, after the call: why, from the list (not ready to pay, wants to come
 * to an event first…), a note for the team, a day for Buildy to remind the
 * team to follow up (its suggestion from the call, when it read one), and a
 * WhatsApp message only if the team wants one: they've usually been told on
 * the call. They keep their score, and stay in the CRM.
 */
function NotNowSheet({ app, onClose, onDone }) {
    const { t, i18n } = useTranslation();
    const first = app.preferredName || firstName(app.name);
    const suggestion = app.crm?.suggestion || null;
    const team = useTeam();
    const [code, setCode] = useState('');
    const [note, setNote] = useState('');
    // A follow-up: on when Buildy read a day in the call, or when the reason calls for one.
    const [following, setFollowing] = useState(Boolean(suggestion));
    const [followUp, setFollowUp] = useState({ on: suggestion?.on || '', note: suggestion?.why || '', to: [] });
    const [sending, setSending] = useState(false);
    const [message, setMessage] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const standard = code ? notNowMessages[code](first) : '';
    const text = message ?? standard;

    const pick = (next) => {
        setCode(next);
        setError('');
        // Coming back later: worth a reminder.
        if (['not_paying', 'event_first', 'moving_later'].includes(next)) setFollowing(true);
        // Their message follows the reason until the team rewrites it.
        if (message !== null && message === standard) setMessage(null);
    };
    const noteNeeded = code === 'other' && note.trim().length < 3;
    const problem = sending ? messageProblem(t, text, '') : '';
    const ready = Boolean(code) && !noteNeeded && !problem && (!following || followUpReady(followUp, team));
    const score = decisionProfile(app)?.score;

    async function submit(event) {
        event.preventDefault();
        if (busy || !ready) return;
        setBusy(true);
        setError('');
        try {
            const result = await adminApi.declineExplorer(app.id, note.trim(), {
                code,
                ...(sending ? { message: text.trim() } : {}),
                ...(following ? { followUp: { on: followUp.on, note: followUp.note.trim(), to: followUp.to } } : {}),
            });
            onDone({ delivery: result?.delivery, error: result?.error || '', followUpError: result?.followUpError || '' });
        } catch (err) {
            if (err?.status === 409) { onDone({ conflict: true }); return; }
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }

    return <BottomSheet title={t('lks.explorer.notNow.title', { name: first })} onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            <Field label={t('lks.explorer.notNow.why')}>
                <select value={code} disabled={busy} required onChange={(e) => pick(e.target.value)}>
                    <option value="" disabled>{t('lks.explorer.notNow.choose')}</option>
                    {DECLINE_REASONS.map((key) => <option key={key} value={key}>{t('lks.declineReasons.' + key)}</option>)}
                </select>
            </Field>
            <Field label={t('lks.explorer.notNow.note')} hint={t(code === 'other' ? 'lks.explorer.notNow.noteNeeded' : 'lks.explorer.notNow.noteHint')} as="textarea" rows={2} maxLength={550}
                value={note} disabled={busy} placeholder={t('lks.explorer.notNow.notePlaceholder')} onChange={(e) => { setNote(e.target.value); setError(''); }} />

            <label className="lks-crm-filter lks-sheet-switch">
                <Switch checked={following} disabled={busy} onChange={setFollowing} label={t('lks.explorer.notNow.follow')} />
                <span>{t('lks.explorer.notNow.follow')}</span>
            </label>
            {following && <FollowUpFields value={followUp} onChange={setFollowUp} team={team} suggestion={suggestion} disabled={busy} lang={i18n.language} />}

            <label className="lks-crm-filter lks-sheet-switch">
                <Switch checked={sending} disabled={busy || !code} onChange={(on) => { setSending(on); setError(''); }} label={t('lks.explorer.notNow.send', { name: first })} />
                <span>{t('lks.explorer.notNow.send', { name: first })}</span>
            </label>
            {sending ? <>
                <Field className="lks-message" label={t('lks.explorer.message.label')} as="textarea" rows={6} maxLength={4096}
                    value={text} disabled={busy} onChange={(e) => { setMessage(e.target.value); setError(''); }} />
                <div className="lks-message-tools">
                    <span className="lks-message-problem" role="status">{problem}</span>
                    {message !== null && text !== standard && <button type="button" className="lk-textlink" disabled={busy} onClick={() => setMessage(null)}>{t('lks.explorer.message.reset')}</button>}
                </div>
                {!i18n.language?.startsWith('en') && <StaffNote>{t('lks.explorer.english')}</StaffNote>}
                <StaffNote>{app.windowOpen ? t('lks.explorer.windowOpen') : t('lks.explorer.notNow.waits', { name: first })}</StaffNote>
            </> : <p className="lk-meta">{t('lks.explorer.notNow.noMessage', { name: first })}</p>}

            <StaffNote>{[score != null ? t('lks.explorer.notNow.keepsScore', { name: first, score }) : t('lks.explorer.notNow.keeps', { name: first }),
                t(app.crm?.emailUpdates ?? app.eventEmails ? 'lks.explorer.notNow.emailsOn' : 'lks.explorer.notNow.emailsOff')].join(' ')}</StaffNote>
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" className="lks-stop" icon={X} disabled={busy || !ready}>{t('lks.explorer.notNow.submit')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}

/**
 * Correct the name or email they applied with (a typo on the form), or the
 * language they'd rather speak: Spanish shows the ESP tag. Their CRM record
 * follows, and Calendly bookings are matched again.
 */
function DetailsSheet({ app, onClose, onDone }) {
    const { t } = useTranslation();
    // '' = not set: English, until they write in Spanish. Picking English keeps it English.
    const [original] = useState(() => ({ name: app.name || '', email: app.email || '', language: app.language || '' }));
    const [form, setForm] = useState(original);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const set = (key) => (e) => { setForm((f) => ({ ...f, [key]: e.target.value })); setError(''); };
    const changes = detailsChanges(original, form);
    const changed = Object.keys(changes).length > 0;
    async function submit(event) {
        event.preventDefault();
        if (busy || !changed || !form.name.trim() || !form.email.trim()) return;
        setBusy(true);
        try {
            // The language only when they changed it: fixing a name doesn't also set English.
            await adminApi.editExplorerDetails(app.id, changes);
            onDone();
        } catch (err) {
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }
    return <BottomSheet title={t('lks.explorer.details.title')} onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            <p className="lk-meta">{t('lks.explorer.details.lede')}</p>
            <Field label={t('lks.crm.fields.name')} value={form.name} onChange={set('name')} maxLength={150} required autoComplete="off" disabled={busy} />
            <Field label={t('lks.crm.fields.email')} type="email" value={form.email} onChange={set('email')} maxLength={254} required autoComplete="off" disabled={busy} />
            <Field label={t('lks.explorer.language.label')} hint={t('lks.explorer.language.hint')}>
                <select value={form.language} disabled={busy} onChange={set('language')}>
                    {original.language === '' && <option value="">{t('lks.explorer.language.auto')}</option>}
                    <option value="en">{t('lks.explorer.language.en')}</option>
                    <option value="es">{t('lks.explorer.language.esOption')}</option>
                </select>
            </Field>
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" disabled={busy || !changed || !form.name.trim() || !form.email.trim()}>{t('lks.explorer.details.save')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}
