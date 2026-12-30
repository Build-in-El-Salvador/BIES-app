import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Archive, ArrowLeftRight, Bell, Bot, Check, CheckCheck, ChevronRight, Clapperboard, Clock, Inbox, MessageCircle, RotateCcw, Search, Send, SlidersHorizontal, Trash2, UserRound, X } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Empty, Field, GroupBox, PageTitle, Row, SectionHead, STROKE, Switch, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import { SegLabel, StaffError, StaffNote, StaffQueue, dayLabel, fullDate, stamp, useDebounced } from './staffParts';
import { AlertSheet, MenuHint, Notice, RowMenuButton, handBackError, handBackNotice, shortName, useNotice, useOpenAction } from './BuildyMenu';
import { AlertBoxes, TeamActions } from './TeamActions';
import { ChatThread, Composer, Handling, deliveryText, useBuildyLive } from './BuildyChatParts';
import { CallReminderSheet, DeclineSheet, NotYetSheet, callReminderNotice, messageProblem, notYetNotice } from './DecisionSheets';
import { FollowUpCard, FollowUpSheet, checkInShort } from './FollowUpParts';
import { Step, StepBar, scrollToStep } from './StepParts';
import { callTime } from './AdminExplorer';
import { decisionMessage } from './explorerSteps';
import { LEAD_STEPS, callEnded, canDecide, leadCanDo, leadChoices, leadStep, leadStepState, leadTag, monthChoices, monthYear, chatUrl, shortUrl, shownNumber, socialUrl } from './mediaLeadFormat';

const FILTERS = ['review', 'open', 'scheduled', 'not_yet', 'all'];
const LIST = '/admin/buildy/media-leads';
const SETTINGS = LIST + '/settings';
const FIT_TONES = { strong: 'good', good: 'good', unclear: 'warm', weak: 'declined' };
// Why "Not yet" (server: mediaInterview NOT_YET_CODES), and how long until the team checks in, unless they pick a day.
const NOT_YET = { days: { budget: 90, later: 60, not_ready: 90, other: 90 }, words: 'lks.leads.notYet.reasons.', lede: 'lks.leads.notYet.lede', reminds: 'lks.leads.notYet.reminds' };
const problemOf = (t, err) => (err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));

/**
 * Staff → Buildy → Media Leads: businesses that applied for the BIES Media
 * Engine on the website (/media), or wrote about it straight to WhatsApp.
 * Buildy looks at the website and social links they gave, asks them the media
 * team's five questions on WhatsApp and scores the lead; the team reads it all
 * here, sends the call link, says "Not yet" or declines, and after the call
 * marks the lead won, "Not yet" or lost. The queue is
 * /admin/buildy/media-leads (?show=open|scheduled|not_yet|all, &q=), each lead
 * a page of its own (/admin/buildy/media-leads/:id, where notifications open).
 */
export default function AdminMediaLeads() {
    return <Routes>
        <Route index element={<LeadQueue />} />
        <Route path="settings" element={<LeadSettings />} />
        <Route path=":id" element={<LeadRoute />} />
        <Route path="*" element={<Navigate to={LIST} replace />} />
    </Routes>;
}

/** Who gets alerts, and whether the call link is in place, under Settings in the list. */
function useSettingsLine() {
    const { t } = useTranslation();
    const [state, setState] = useState(null);
    useEffect(() => {
        let live = true;
        Promise.all([adminApi.mediaLeadSettings(), adminApi.buildyTeam()]).then(([settings, res]) => {
            if (live) setState({ settings, team: res?.team || [] });
        }).catch(() => {});
        return () => { live = false; };
    }, []);
    if (!state) return {};
    const names = state.team.filter((a) => state.settings.alertIds.includes(a.id)).map((a) => shortName(a.name)).filter(Boolean);
    return { noLink: !state.settings.callLink, line: names.length ? t('lks.leads.alertsGo', { names: names.join(', ') }) : t('lks.leads.alertsAll') };
}

function LeadQueue() {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const location = useLocation();
    const [params, setParams] = useSearchParams();
    const archivedView = params.get('show') === 'archived';
    const filter = archivedView ? 'archived' : FILTERS.includes(params.get('show')) ? params.get('show') : 'review';
    const [menu, setMenu] = useState(null);
    const [notice, setNotice] = useNotice();
    useEffect(() => { if (location.state?.notice) setNotice(location.state.notice); }, [location.state]);
    const [search, setSearch] = useState(params.get('q') || '');
    const q = useDebounced(search.trim());
    const [data, setData] = useState({ leads: [], counts: null, bells: null, status: 'loading' });
    const settings = useSettingsLine();
    const ask = useRef(0);
    const waiting = useRef(false);

    // A live update reloads quietly, without the loading line; after an action ('after'), it still says when it couldn't.
    // One that replaces a load still on its way answers for that one too.
    const load = useCallback(async (quiet = false) => {
        const n = ++ask.current;
        waiting.current ||= quiet !== true;
        if (!quiet) setData((d) => ({ ...d, status: 'loading' }));
        try {
            const res = await adminApi.mediaLeads({ filter, q });
            if (n !== ask.current) return;
            waiting.current = false;
            setData({ leads: res?.leads || [], counts: res?.counts || null, bells: res?.bells || null, status: 'ready' });
        } catch {
            if (n !== ask.current || !waiting.current) return;
            waiting.current = false;
            setData((d) => ({ ...d, status: 'error' }));
        }
    }, [filter, q]);
    useEffect(() => { load(); }, [load]);
    useBuildyLive(() => load(true), (event) => event.kind === 'lead');

    // The queue and the search stay in the address, so Back from a lead returns to them.
    const remember = (changes) => setParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value); else next.delete(key);
        }
        return next;
    }, { replace: true });
    useEffect(() => { if ((params.get('q') || '') !== q) remember({ q }); }, [q]);

    const count = (key) => data.counts?.[key === 'not_yet' ? 'notYet' : key];
    const archived = count('archived');
    const empty = q ? { icon: Search, title: t('lks.leads.empty.match'), hint: t('lks.leads.empty.matchHint') }
        : { icon: archivedView ? Archive : Inbox, title: t('lks.leads.empty.' + filter), hint: t('lks.leads.empty.' + filter + 'Hint') };

    return <StaffQueue title={t(archivedView ? 'lks.leads.archivedTitle' : 'lks.leads.title')}
        before={<>
            {archivedView ? <button type="button" className="lk-textlink lks-back-link" onClick={() => { setNotice(''); remember({ show: '' }); }}>{t('lks.leads.backToList')}</button>
                : <div className="lks-inbox-alerts"><GroupBox>
                    <Row icon={SlidersHorizontal} tone="rose" title={t('lks.leads.settings.title')} to={SETTINGS}
                        meta={settings.noLink ? <span className="lks-due-count">{t('lks.leads.noLinkYet')}</span> : settings.line} />
                </GroupBox></div>}
            <Notice text={notice} onUndone={(next) => { setNotice(next || ''); load('after'); }} />
        </>}
        search={search} onSearch={setSearch} searchLabel={t('lks.leads.search')}
        seg={archivedView ? undefined : {
            items: FILTERS.map((key) => [key, <SegLabel key={key} label={t('lks.leads.filters.' + key)} count={count(key)} bell={data.bells?.[key]} />]),
            value: filter, onChange: (key) => remember({ show: key === 'review' ? '' : key }), className: 'lks-seg-many',
        }}
        state={data.status} onRetry={() => load()} empty={empty}
        rows={data.leads.map((lead) => {
            const [key, tone] = leadTag(lead);
            const info = rowInfo(t, lead, lang);
            return { id: lead.id, name: lead.name, tag: t('lks.leads.status.' + key), tone, className: 'lks-app-row', title: lead.business, date: dayLabel(lead.createdAt, t, lang), bell: lead.bell,
                meta: <span className="lks-row-meta"><span className="lks-row-line">
                    {lead.score != null && <span className={'lks-pill lks-pill-' + (FIT_TONES[lead.fit] || 'warm')}>{lead.score}</span>}<span className="lks-row-info">
                    {lead.unread && <span className="lks-lead-new" role="img" aria-label={t('lks.leads.newMessage')}>● </span>}{[lead.name, info].filter(Boolean).join(' · ')}</span></span></span>,
                lead: <MemberAvatar person={{ name: lead.business }} />, to: LIST + '/' + encodeURIComponent(lead.id), onMenu: () => setMenu(lead) };
        })}>
        {data.leads.length > 0 && <MenuHint />}
        {!archivedView && archived > 0 && <button type="button" className="lk-textlink lks-archived-link" onClick={() => { setNotice(''); remember({ show: 'archived' }); }}>
            {t('lks.leads.archivedLink', { count: archived })}</button>}
        {menu && <LeadMenu lead={menu} onClose={() => setMenu(null)} onDone={(result) => { setMenu(null); setNotice(result?.notice || ''); load('after'); }} />}
    </StaffQueue>;
}

/** A list row's second line, after their name: the call, why not yet and the day to check in, or why the team has a lead that didn't finish. */
function rowInfo(t, lead, lang) {
    if (lead.status === 'scheduled') {
        if (!lead.callStartAt) return t('lks.explorer.list.notBooked');
        if (lead.callCanceledAt) return t('lks.explorer.booking.listCanceled');
        return t(callEnded(lead) ? 'lks.explorer.list.callWas' : 'lks.explorer.booking.listBooked', { when: callTime(lead.callStartAt, lang) });
    }
    if (lead.status === 'not_yet') return [t('lks.leads.notYet.short.' + lead.closeCode, { defaultValue: '' }), checkInShort(t, lead.checkIn, lang)].filter(Boolean).join(' · ');
    if (lead.status === 'review' && lead.reviewReason && lead.reviewReason !== 'finished') return t('lks.leads.rowReason.' + lead.reviewReason, { defaultValue: '' });
    return '';
}

function LeadRoute() {
    const { id } = useParams();
    return <LeadPage key={id} id={id} />;
}

function useLead(id) {
    const [state, setState] = useState({ lead: null, status: 'loading' });
    const ask = useRef(0);
    const load = useCallback(async () => {
        const n = ++ask.current;
        try {
            const lead = await adminApi.mediaLead(id);
            if (n === ask.current) setState({ lead, status: 'ready' });
        } catch (err) {
            if (n === ask.current) setState((s) => ({ lead: s.lead, status: err?.status === 404 ? 'missing' : 'error' }));
        }
    }, [id]);
    useEffect(() => { load(); }, [load]);
    // Their CRM page can change what's here too.
    useBuildyLive(load, (event) => (event.kind === 'lead' && event.id === id) || (event.kind === 'person' && Boolean(event.id) && event.id === state.lead?.crm?.id));
    return { ...state, load };
}

/**
 * One lead, as four numbered steps under Buildy's score: 1 the screening,
 * 2 review (send the call link, "Not yet", or decline), 3 the call, 4 how it
 * ended (won, "Not yet" or lost). The bar at the top shows where it is, and
 * takes you to a step. Then the WhatsApp conversation, how to reach them, and
 * the team's alerts and note.
 */
function LeadPage({ id }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const { lead, status, load } = useLead(id);
    // The sheet that's open, and the status they decide from: one that changes meanwhile is a conflict.
    const [sheet, setSheet] = useState({ kind: '' });
    const deciding = sheet.kind;
    const setDeciding = (kind, from = lead?.status) => {
        setSheet({ kind, from });
        if (kind) setOutcome((o) => (o?.conflict ? null : o));
    };
    // How the call link or the decline went out, shown where it was decided.
    const [outcome, setOutcome] = useState(null);
    const [menu, setMenu] = useState(false);
    const [notice, setNotice] = useNotice();
    // Steps opened or folded by hand; the step to do now, "Not yet" and a decline stay open.
    const [opened, setOpened] = useState({});
    // A booked call ending moves the steps on: look again each minute.
    const [, setMinute] = useState(0);
    useEffect(() => {
        const timer = setInterval(() => setMinute((n) => n + 1), 60e3);
        return () => clearInterval(timer);
    }, []);
    // "Send a reminder" and "Change status" in a list's menu open their sheet here.
    useEffect(() => {
        const wanted = params.get('do');
        if (!lead || !wanted) return;
        // What the list showed when they chose it.
        const seen = params.get('from');
        if (leadCanDo(lead, wanted) && (wanted === 'remindcall' || !seen || seen === lead.status)) setDeciding(wanted);
        else setNotice({ text: t(wanted === 'remindcall' ? 'lks.callReminder.changed' : 'lks.explorer.changed'), warn: true });
        setParams((prev) => { const next = new URLSearchParams(prev); next.delete('do'); next.delete('from'); return next; }, { replace: true });
    }, [lead, params]);

    // They booked, or had their call, while the reminder was being written.
    const reminderOff = deciding === 'remindcall' && lead && !lead.canRemindCall;
    useEffect(() => {
        if (!reminderOff) return;
        setSheet({ kind: '' });
        setNotice({ text: t('lks.callReminder.changed'), warn: true });
    }, [reminderOff]);

    if (status === 'missing') return <Empty icon={Clapperboard} title={t('lks.leads.missing')}>
        <p>{t('lks.explorer.missingHint')}</p>
        <Btn variant="secondary" to={LIST}>{t('lks.leads.title')}</Btn>
    </Empty>;
    if (!lead) return status === 'error' ? <StaffError onRetry={load}>{t('lks.leads.loadFailed')}</StaffError>
        : <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>;

    const first = shortName(lead.name);
    const buildyTalking = lead.status === 'screening' && !lead.withStaff;
    const [tagKey, tone] = leadTag(lead);
    const stateOf = (n) => leadStepState(lead, n);
    const stays = (n) => ['now', 'notyet', 'declined'].includes(stateOf(n));
    // How it ended can be said before the call is over, for a team that already spoke with them.
    const canOpen = (n) => stateOf(n) === 'done' || (n === 4 && stateOf(4) === 'next' && lead.status === 'scheduled');
    // While the team decides at review, the screening they decide on is open.
    const isOpen = (n) => stays(n) || (canOpen(n) && Boolean(opened[n] ?? (n === 1 && stateOf(2) === 'now' && Boolean(lead.profile || lead.answers.length))));
    const goTo = (n) => {
        if (canOpen(n)) setOpened((o) => ({ ...o, [n]: true }));
        scrollToStep(n);
    };
    const step = (n, line, body, tag) => <Step key={n} n={n} name={t('lks.leads.steps.names.' + n)} state={stateOf(n)} line={line} tag={tag}
        open={isOpen(n)} canOpen={canOpen(n) && !stays(n)} onToggle={() => setOpened((o) => ({ ...o, [n]: !isOpen(n) }))}>{body}</Step>;
    const lines = stepLines(t, lead, lang, stateOf);

    const said = (result) => {
        setMenu(false);
        setDeciding('');
        if (result?.deleted) { navigate(LIST, { replace: true, state: { notice: result.notice } }); return; }
        setOutcome(result?.delivery || result?.conflict ? result : null);
        setNotice(result?.notice || '');
        load();
    };
    // The step it was decided in stays open, to show whether the message went.
    const decided = (result) => { setOpened((o) => ({ ...o, 2: true })); said(result); };
    const from = { from: sheet.from };
    const words = ({ note, message }) => ({ note, ...(message != null ? { text: message } : { quiet: true }), ...from });
    // Spoken with already: no message goes unless the team wants one.
    const called = Boolean(lead.closedAt) || callEnded(lead);
    const person = { name: lead.name, first, windowOpen: lead.windowOpen, theirLanguage: true, neverWrote: !lead.lastInboundAt };
    const more = lead.crm ? t('lks.explorer.notNow.keeps', { name: first }) : undefined;

    return <>
        <div className="lks-applicant lks-applicant-head">
            <MemberAvatar person={{ name: lead.business }} />
            <div>
                <h1 className="lk-title">{lead.business}</h1>
                <p className="lk-meta"><Tag tone={tone}>{t('lks.leads.status.' + tagKey)}</Tag>{lead.business !== lead.name && <span>{lead.name}</span>}</p>
            </div>
            <RowMenuButton name={lead.business} onClick={() => setMenu(true)} />
            <p className="lk-meta lks-applicant-code">{[lead.code, t('lks.explorer.applied', { date: stamp(lead.createdAt, t, lang, true) })].join(' · ')}</p>
        </div>
        {status === 'error' && <StaffError onRetry={load}>{t('lks.leads.loadFailed')}</StaffError>}
        {/* The step below can't show it yet: how the message they just sent went. */}
        {status === 'error' && outcome && outcome.delivery !== 'none' && <StaffNote role="status">
            {outcome.conflict ? t('lks.leads.conflictUnseen') : deliveryText(t, outcome.delivery, outcome.error) || t('lks.explorer.delivery.sent')}</StaffNote>}
        <Notice text={notice} onUndone={(next) => { setNotice(next || ''); load(); }} />
        <AlertBoxes actions={lead.actions} lang={lang} onChange={load} setNotice={setNotice} />
        {lead.archivedAt && <StaffNote>{t('lks.leads.archivedNote')}</StaffNote>}
        {outcome?.conflict && status === 'ready' && <StaffNote role="status">{t('lks.leads.conflict')}</StaffNote>}
        <LeadBar lead={lead} stateOf={stateOf} onGo={goTo} />
        <ScoreCard lead={lead} onScore={() => goTo(1)} onChange={load} />

        <div className="lks-steps">
            {step(1, lines[1], <>
                {lead.status === 'awaiting' && <div className="lks-callout">
                    <strong>{t('lks.leads.awaiting.title', { name: first })}</strong>
                    <p>{t('lks.leads.awaiting.text')}</p>
                    <div className="lk-actions lks-lead-actions"><WhatsAppButton lead={lead} variant="primary" /></div>
                </div>}
                {buildyTalking && <>
                    <p>{t('lks.explorer.steps.screeningNow')}</p>
                    <LeadHandling lead={lead} first={first} onChange={load} setNotice={setNotice} />
                </>}
                <Assessment lead={lead} lang={lang} notes={!['done', 'now'].includes(stateOf(3))} onChange={load} />
                <Answers lead={lead} first={first} />
                {stateOf(1) === 'done' && <p className="lk-meta lks-step-aside">{t('lks.explorer.steps.screeningDone')}</p>}
            </>, stateOf(1) === 'done' && lead.canHandBack ? <Tag tone="warm">{t('lks.explorer.steps.notFinished')}</Tag> : null)}

            {step(2, lines[2], <Review lead={lead} first={first} lang={lang} state={stateOf(2)} outcome={outcome} onDecide={setDeciding} onChange={load} setNotice={setNotice} />)}

            {step(3, lines[3], <>
                <Booking lead={lead} lang={lang} />
                <CallPoints profile={lead.profile} />
            </>)}

            {step(4, lines[4], <Outcome lead={lead} first={first} lang={lang} onDecide={setDeciding} onDone={said} />)}
        </div>

        <SectionHead title={t('lks.explorer.conversation')} />
        {lead.messages.length ? <ChatThread messages={lead.messages} contactName={first} lang={lang} />
            : <StaffNote>{t('lks.leads.noMessages', { name: first })}</StaffNote>}
        {lead.lastInboundAt && <Composer windowOpen={lead.windowOpen} blocked closed={t('lks.leads.windowClosed')} hint={buildyTalking ? t('lks.inbox.takesOver') : undefined}
            last={lead.messages.at(-1)} needsReply={lead.needsReply} replied={lead.replied}
            onReplied={async (replied, seen) => { try { await adminApi.setReplied('lead', lead.id, replied, seen); setNotice(''); } finally { await load(); } }}
            onRemind={lead.canRemindCall ? () => setDeciding('remindcall') : undefined} remindedAt={lead.callReminder.at}
            onSend={async (text) => { try { return await adminApi.replyMediaLead(lead.id, text); } finally { load(); } }} />}
        {!lead.windowOpen && lead.status !== 'awaiting' && <div className="lk-actions"><WhatsAppButton lead={lead} /></div>}

        <SectionHead title={t('lks.explorer.contact')} />
        <dl className="lk-groupbox lks-kv">
            {[
                ['name', lead.name],
                ['whatsapp', <a key="wa" className="lks-lead-link" href={chatUrl(lead.phone)} target="_blank" rel="noreferrer">{shownNumber(lead.phone)}</a>],
                ['otherNumber', lead.otherNumber && <a key="other" className="lks-lead-link" href={chatUrl(lead.otherNumber)} target="_blank" rel="noreferrer">{shownNumber(lead.otherNumber)}</a>],
                ['links', lead.links.length > 0 && <ul key="l" className="lks-lead-links">{lead.links.map((text) => {
                    const link = socialUrl(text);
                    return <li key={text}>{link ? <a className="lks-lead-link" href={link} target="_blank" rel="noreferrer">{text}</a> : text}</li>;
                })}</ul>],
                ['language', lead.language === 'es' ? 'Español' : 'English'],
                ['crm', lead.crm && <Link key="crm" className="lks-lead-link" to={'/admin/crm/' + encodeURIComponent(lead.crm.id)}>
                    {lead.crm.client ? t('lks.crm.client.' + lead.crm.client) : t('lks.leads.openCrm')}</Link>],
            ].filter(([, value]) => value).map(([key, value]) => <div key={key}><dt>{t('lks.leads.fields.' + key)}</dt><dd>{value}</dd></div>)}
        </dl>
        <TeamActions actions={lead.actions} record={{ kind: 'lead', id: lead.id, name: lead.name }} first={first} lang={lang} onChange={load} />
        <TeamNote lead={lead} onSaved={load} />

        {deciding === 'approve' && <CallLinkSheet lead={lead} first={first} from={from} onClose={() => setDeciding('')} onDone={decided} />}
        {deciding === 'notyet' && <NotYetSheet person={person} messages={lead.notYetMessages} reasons={NOT_YET} called={called} more={more} onClose={() => setDeciding('')}
            onSubmit={({ code, followUp, ...rest }) => adminApi.notYetMediaLead(lead.id, { code, ...words(rest), ...(followUp ? { checkIn: { on: followUp.on, note: '', to: [] } } : {}) })}
            onDone={(result) => said({ notice: notYetNotice(t, result, t('lks.leads.conflict')) })} />}
        {deciding === 'decline' && <DeclineSheet person={person} standard={lead.declineMessage} lede="lks.leads.declineLede" called={called} more={more} onClose={() => setDeciding('')}
            onSubmit={(decision) => adminApi.declineMediaLead(lead.id, words(decision))} onDone={decided} />}
        {deciding === 'remindcall' && <CallReminderSheet person={person} reminder={lead.callReminder} lastInAt={lead.lastInboundAt || lead.createdAt} linkSentAt={lead.linkPending ? null : lead.decidedAt} ready={lead.callReminder.template}
            onSubmit={({ language, text, seen }) => adminApi.remindMediaLeadCall(lead.id, language, text, seen)} onClose={() => setDeciding('')} onDone={(result) => said({ notice: callReminderNotice(t, result, first) })} />}
        {deciding === 'status' && <BottomSheet title={t('lks.menu.status.title', { name: first })} onClose={() => setDeciding('')} className="lks-sheet lks-menu">
            <LeadChoices lead={lead} from={sheet.from} onSheet={(what) => setDeciding(what, sheet.from)} onDone={said} />
        </BottomSheet>}
        {deciding === 'checkin' && <FollowUpSheet person={{ name: lead.name, followUp: lead.checkIn }} noTeam={t(NOT_YET.reminds)} onSave={(checkIn) => adminApi.setMediaLeadCheckIn(lead.id, checkIn)}
            onClose={() => setDeciding('')} onDone={() => said({ notice: t('lks.followUp.saved') })} />}
        {menu && <LeadMenu lead={{ ...lead, archived: Boolean(lead.archivedAt), lastId: lead.messages.at(-1)?.id }} onSheet={(what, seen) => { setMenu(false); setDeciding(what, seen); }} onClose={() => setMenu(false)} onDone={said} />}
    </>;
}

/** The bar at the top (StepParts.jsx): where the lead is. */
function LeadBar({ lead, stateOf, onGo }) {
    const { t } = useTranslation();
    const current = leadStep(lead);
    const names = LEAD_STEPS.map((n) => t('lks.leads.steps.names.' + n));
    const at = { n: current, name: names[current - 1] };
    const label = lead.status === 'won' ? t('lks.leads.steps.won') : lead.status === 'lost' ? t('lks.leads.steps.lost')
        : lead.status === 'declined' ? t('lks.explorer.steps.declinedAt', at) : lead.status === 'not_yet' ? t('lks.explorer.steps.notYetAt', at) : t('lks.leads.steps.progress', at);
    return <StepBar names={names} current={current} label={label} stateOf={stateOf} onGo={onGo}
        stateName={(st) => (st === 'declined' && lead.status === 'lost' ? t('lks.leads.status.lost').toLowerCase() : undefined)} />;
}

/** Each step's line under its name: what's to do, or what happened and when. */
function stepLines(t, lead, lang, stateOf) {
    const E = (key, values) => t('lks.explorer.steps.line.' + key, values);
    const L = (key, values) => t('lks.leads.steps.line.' + key, values);
    const off = (n) => stateOf(n) === 'off' && t('lks.explorer.steps.notReached');
    const when = (at) => stamp(at, t, lang);
    const two = stateOf(2), three = stateOf(3), four = stateOf(4);
    const booking = !lead.callStartAt ? '' : lead.callCanceledAt ? E('callCanceled') : E(callEnded(lead) ? 'callWas' : 'callBooked', { when: callTime(lead.callStartAt, lang) });
    return {
        1: lead.status === 'awaiting' ? E('screeningWaiting') : stateOf(1) === 'now' ? L('screeningNow')
            : [lead.score != null && E('screeningScored', { score: lead.score }), L('answered', { count: lead.answers.length, total: lead.questions })].filter(Boolean).join(' · '),
        2: two === 'declined' ? E('reviewDeclined', { when: when(lead.decidedAt) }) : two === 'notyet' ? E('notYet', { when: when(lead.decidedAt) })
            : two === 'done' ? lead.linkPending ? E(lead.linkPending === 'held' ? 'reviewHeld' : 'reviewFailed') : E('reviewSent', { when: when(lead.decidedAt) }) : E('review'),
        3: off(3) || (three === 'next' ? E('callNext') : booking || (three === 'now' && lead.calendly && !lead.linkPending ? E('callWaiting', { name: shortName(lead.name) }) : E('callNoBooking'))),
        4: off(4) || (four === 'notyet' ? E('notYet', { when: when(lead.closedAt) }) : four === 'declined' ? L('lost', { when: when(lead.closedAt) })
            : four === 'done' ? L('won', { when: when(lead.closedAt) }) : L('outcome')),
    };
}

/** Opens a chat with them in the team member's own WhatsApp. */
function WhatsAppButton({ lead, variant = 'secondary' }) {
    const { t } = useTranslation();
    return <Btn variant={variant} icon={MessageCircle} href={lead.whatsappLink} target="_blank" rel="noreferrer">{t('lks.leads.openWhatsApp')}</Btn>;
}

/** Who has the chat, with Hand off to staff or Hand back to Buildy. */
function LeadHandling({ lead, first, onChange, setNotice }) {
    const { t } = useTranslation();
    return <Handling buildyTalking={lead.status === 'screening' && !lead.withStaff} showStaff={lead.withStaff} withStaffBy={lead.withStaffBy} canHandBack={lead.canHandBack}
        buildyText={t('lks.leads.buildyTalking')} onChange={onChange} take={() => adminApi.takeOverMediaLead(lead.id)} back={() => adminApi.handBackMediaLead(lead.id)}
        onHandedBack={(res) => setNotice(handBackNotice(t, res, first))} />;
}

/**
 * Step 2, the decision at review: Send call link, "Not yet" or Decline while
 * it waits for the team, else what was decided, by whom and how it went out.
 */
function Review({ lead, first, lang, state, outcome, onDecide, onChange, setNotice }) {
    const { t } = useTranslation();
    if (state === 'now') return <>
        {lead.reviewReason && <div className="lks-callout">
            <strong>{t('lks.leads.reason.' + lead.reviewReason + '.title', { name: first })}</strong>
            <p>{t('lks.leads.reason.' + lead.reviewReason + '.text')}</p>
        </div>}
        <LeadHandling lead={lead} first={first} onChange={onChange} setNotice={setNotice} />
        <div className="lk-actions lks-decide">
            <Btn className="lks-go" icon={Send} aria-haspopup="dialog" onClick={() => onDecide('approve')}>{t('lks.explorer.approve')}</Btn>
            <Btn variant="secondary" aria-haspopup="dialog" onClick={() => onDecide('notyet')}>{t('lks.notYet.button')}</Btn>
            <Btn variant="secondary" className="lks-stop-outline" aria-haspopup="dialog" onClick={() => onDecide('decline')}>{t('lks.explorer.decline')}</Btn>
        </div>
    </>;
    // The message itself knows best: WhatsApp may say later that it failed. Nothing went out on a conflict: it has no delivery.
    const message = decisionMessage(lead, lead.decidedAt, lead.closedAt) ?? (outcome?.delivery && outcome.delivery !== 'none' ? outcome : null);
    const sent = message && (deliveryText(t, message.delivery, message.error) || (outcome?.delivery ? t('lks.explorer.delivery.sent') : ''));
    if (state === 'notyet') return <NotYetCard lead={lead} lang={lang} onDecide={onDecide} onChange={onChange} setNotice={setNotice} />;
    const declined = state === 'declined';
    const Icon = declined ? X : Send;
    return <>
        <div className={'lks-decided ' + (declined ? 'lks-declined' : 'lks-approved')}>
            <Icon strokeWidth={STROKE} aria-hidden="true" />
            <div>
                <strong>{lead.linkPending ? t('lks.leads.status.' + leadTag(lead)[0]) : t('lks.leads.decided.' + (declined ? 'declined' : 'scheduled'))}</strong>
                {lead.decidedAt && <small>{[lead.decidedBy && t('lks.explorer.afterCall.by', { name: lead.decidedBy }), fullDate(lead.decidedAt, lang)].filter(Boolean).join(' · ')}</small>}
                {declined && lead.closed?.note && <p>{lead.closed.note}</p>}
                {lead.decidedQuietly && <p>{t('lks.leads.quietNote')}</p>}
                {sent && <p className="lks-delivery" role="status">{sent}</p>}
            </div>
        </div>
        {declined && <div className="lk-actions lks-decide"><StatusButton onClick={() => onDecide('status')} /></div>}
    </>;
}

function StatusButton({ onClick }) {
    const { t } = useTranslation();
    return <Btn variant="secondary" icon={ArrowLeftRight} aria-haspopup="dialog" onClick={onClick}>{t('lks.menu.status.label')}</Btn>;
}

/** Where "Not yet" was decided: why, by whom, the day to check in (done, or moved), and the way on. */
function NotYetCard({ lead, lang, onDecide, onChange, setNotice, children }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const { code, note, at, by } = lead.closed;
    async function checkedIn() {
        setBusy(true);
        try { await adminApi.clearMediaLeadCheckIn(lead.id); setNotice(t('lks.followUp.cleared')); onChange(); } catch { setNotice({ text: t('lks.queue.failedAction'), warn: true }); }
        setBusy(false);
    }
    return <>
        <div className="lks-decided lks-notyet">
            <Clock strokeWidth={STROKE} aria-hidden="true" />
            <div>
                <strong>{t('lks.leads.notYet.reasons.' + code, { defaultValue: t('lks.leads.status.not_yet') })}</strong>
                <small>{[by && t('lks.explorer.afterCall.by', { name: by }), at && fullDate(at, lang)].filter(Boolean).join(' · ')}</small>
                {note && <p>{note}</p>}
            </div>
        </div>
        {lead.checkIn ? <FollowUpCard followUp={lead.checkIn.repeats ? { ...lead.checkIn, note: '' } : lead.checkIn} lang={lang} busy={busy} onChange={() => onDecide('checkin')} onDone={checkedIn} />
            : <button type="button" className="lk-textlink" aria-haspopup="dialog" onClick={() => onDecide('checkin')}>{t('lks.leads.notYet.setDay')}</button>}
        <div className="lk-actions lks-decide">
            {children || <Btn className="lks-go" icon={Send} aria-haspopup="dialog" onClick={() => onDecide('approve')}>{t('lks.explorer.approve')}</Btn>}
            <StatusButton onClick={() => onDecide('status')} />
        </div>
    </>;
}

/** Step 3: the call they booked on Calendly, that they canceled it, or that they haven't booked yet. */
function Booking({ lead, lang }) {
    const { t } = useTranslation();
    if (!lead.callStartAt) return lead.calendly && lead.status === 'scheduled' ? <p className="lks-call-none">{t('lks.explorer.booking.notYet')}</p> : null;
    const when = callTime(lead.callStartAt, lang);
    if (lead.callCanceledAt) return <div className="lks-call-booking">
        <strong>{t('lks.explorer.booking.canceled')}</strong><small>{t('lks.explorer.booking.wasFor', { when })}</small>
    </div>;
    const details = [lead.callHost && t('lks.explorer.booking.host', { name: lead.callHost }),
        lead.callBookedAt && t('lks.explorer.booking.bookedOn', { when: dayLabel(lead.callBookedAt, t, lang) })].filter(Boolean).join(' · ');
    return <div className="lks-call-booking">
        <strong>{t(callEnded(lead) ? 'lks.explorer.list.callWas' : 'lks.explorer.booking.booked', { when })}</strong>
        {details && <small>{details}</small>}
    </div>;
}

/** Buildy's notes for the call: what to talk about, and what to check. */
function CallPoints({ profile }) {
    const { t } = useTranslation();
    const lists = [['talking', profile?.talkingPoints], ['concerns', profile?.concerns]].filter(([, items]) => items?.length);
    if (!lists.length) return null;
    return <div className="lk-groupbox lks-callnotes">
        {lists.map(([key, items]) => <div key={key}>
            <h3>{t('lks.leads.score.' + key)}</h3>
            <ul>{items.map((line, i) => <li key={i}>{line}</li>)}</ul>
        </div>)}
    </div>;
}

/** Changes a lead's outcome: won, lost, or back to review. `from`: the status they saw. `onDone` gets the notice, or { conflict: true }. */
function useOutcome(lead, from, onDone) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function finish(status) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await adminApi.setMediaLeadOutcome(lead.id, status, from);
            onDone({ notice: t('lks.leads.done.' + status, { name: lead.business }) });
        } catch (err) {
            if (err?.status === 409) onDone({ conflict: true, notice: { text: t('lks.leads.conflict'), warn: true } });
            else setError(problemOf(t, err));
        } finally {
            setBusy(false); // the buttons may still be there for what comes next
        }
    }
    return { busy, error, finish };
}

/** Step 4, how it ended: Won, "Not yet" or Lost after the call, then what the team chose. */
function Outcome({ lead, first, lang, onDecide, onDone }) {
    const { t } = useTranslation();
    const { busy, error, finish } = useOutcome(lead, lead.status, onDone);
    const state = leadStepState(lead, 4);
    const won = <Btn className="lks-go" icon={Check} disabled={busy} onClick={() => finish('won')}>{t('lks.leads.won')}</Btn>;
    const problem = error && <StaffError>{error}</StaffError>;
    if (state === 'notyet') return <>
        <NotYetCard lead={lead} lang={lang} onDecide={onDecide} onChange={() => onDone({})} setNotice={(notice) => onDone({ notice })}>{won}</NotYetCard>
        {problem}
    </>;
    if (lead.status === 'won' || lead.status === 'lost') {
        const Icon = lead.status === 'won' ? Check : X;
        return <>
            <div className={'lks-decided ' + (lead.status === 'won' ? 'lks-approved' : 'lks-declined')}>
                <Icon strokeWidth={STROKE} aria-hidden="true" />
                <div>
                    <strong>{t('lks.leads.decided.' + lead.status)}</strong>
                    {lead.closedAt && <small>{[lead.closedBy && t('lks.explorer.afterCall.by', { name: lead.closedBy }), fullDate(lead.closedAt, lang)].filter(Boolean).join(' · ')}</small>}
                    {lead.status === 'won' && lead.crm && <p>{t('lks.leads.wonCrm', { name: first })}</p>}
                </div>
            </div>
            <div className="lk-actions lks-decide"><StatusButton onClick={() => onDecide('status')} /></div>
        </>;
    }
    const early = state === 'next';
    return <>
        <p>{t(early ? 'lks.leads.outcomeEarly' : 'lks.leads.afterCall', { name: first })}</p>
        <div className="lk-actions lks-decide">
            {won}
            <Btn variant="secondary" aria-haspopup="dialog" disabled={busy} onClick={() => onDecide('notyet')}>{t('lks.notYet.button')}</Btn>
            <Btn variant="secondary" className="lks-stop-outline" disabled={busy} onClick={() => finish('lost')}>{t('lks.leads.lost')}</Btn>
        </div>
        {problem}
    </>;
}

/** Asks Buildy to look at their links and score them again. */
function useScoreAgain(lead, onChange) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function again() {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await adminApi.scoreMediaLead(lead.id);
            await onChange();
        } catch (err) {
            // Someone else just asked: it's already under way.
            if (err?.status === 409) await onChange();
            else setError(t('lks.leads.score.' + (err?.status === 503 ? 'unavailable' : 'failed')));
        } finally {
            setBusy(false);
        }
    }
    return { busy, error, again };
}
const canScore = (lead) => lead.scoring.on && lead.scoring.claude;

/**
 * What Buildy found, at the top: the score (tap it for the breakdown in step 1)
 * and who they are; or that it's looking, or that there's no score yet.
 */
function ScoreCard({ lead, onScore, onChange }) {
    const { t } = useTranslation();
    const L = (key, options) => t('lks.leads.score.' + key, options);
    const { busy, error, again } = useScoreAgain(lead, onChange);
    const p = lead.profile, state = lead.research.state, looking = state === 'running';
    // Buildy only looks at pages they gave; without any, there's something to score once they've answered.
    const linked = lead.links.length > 0;
    if (!p && !looking && !canScore(lead)) return null;
    return <>
        <SectionHead title={L('title')} />
        {looking && <StaffNote role="status">{L(p ? 'lookingAgain' : 'looking')}</StaffNote>}
        {/* A score that used their pages, from before the last look, which didn't work. */}
        {state === 'failed' && p?.researched && <StaffNote role="status">{L('earlier')}</StaffNote>}
        {!p && !looking && <div className="lks-callout">
            <strong>{L(state === 'failed' && linked ? 'failedTitle' : 'noneTitle')}</strong>
            <p>{L(!linked ? 'noLinksText' : state === 'failed' ? 'failedText' : state === 'done' ? 'readText' : 'noneText')}</p>
            {error && <StaffError>{error}</StaffError>}
            {(linked || lead.answers.length > 0) && <div className="lk-actions lks-lead-actions"><Btn variant="secondary" disabled={busy} onClick={again}>{L(busy ? 'starting' : linked && state === 'failed' ? 'tryAgain' : 'scoreNow')}</Btn></div>}
        </div>}
        {p && <div className="lk-groupbox lks-learned">
            <button type="button" className="lks-score-btn" onClick={onScore} aria-label={t('lks.explorer.learnedCard.open', { score: p.score, fit: t('lks.explorer.profile.fit.' + p.fit) })}>
                <span className="lks-profile-score"><strong>{p.score}</strong><span>/100</span></span>
                <span className="lks-score-side">
                    <Tag tone={FIT_TONES[p.fit]}>{t('lks.explorer.profile.fit.' + p.fit)}</Tag>
                    {!p.answered && <span className="lk-meta lks-score-when">{L('firstLook')}</span>}
                    <span className="lks-score-more">{t('lks.explorer.learnedCard.breakdown')}<ChevronRight strokeWidth={STROKE} aria-hidden="true" /></span>
                </span>
            </button>
            {p.summary && <p className="lks-lead-summary-in">{p.summary}</p>}
        </div>}
    </>;
}

/**
 * Buildy's assessment in full, in step 1: a score out of 100 in four equal
 * parts (is it a fit, can BIES help, can they afford it, how easy is the job),
 * and what it found on their website and social pages. `notes` adds those for
 * the call, until step 3 shows them. A first look comes from their links
 * alone; Buildy scores again once they've answered. It's advice for the team,
 * and the applicant never sees it.
 */
function Assessment({ lead, lang, notes, onChange }) {
    const { t } = useTranslation();
    const L = (key, options) => t('lks.leads.score.' + key, options);
    const { busy, error, again } = useScoreAgain(lead, onChange);
    const p = lead.profile, r = lead.research;
    if (!p) return null;
    const read = r.sources.filter((s) => s.ok).map((s) => shortUrl(s.url)), unread = r.sources.filter((s) => !s.ok).map((s) => shortUrl(s.url));
    const sources = [
        read.length > 0 && L('read', { pages: read.join(', ') }),
        unread.length > 0 && L('unread', { pages: unread.join(', ') }),
        r.searches > 0 && L('searches', { count: r.searches }),
    ].filter(Boolean);
    const facts = [['sector', p.sector], ['about', p.about], ['place', p.place], ['audience', p.audience], ['revenue', p.revenue],
        ['price', p.negotiate && L('negotiate.' + p.negotiate)]].filter(([, value]) => value);
    return <>
        <SectionHead as="h3" title={t('lks.explorer.learnedCard.breakdown')} />
        <div className="lk-groupbox lks-profile">
            <div className="lks-profile-head">
                <div className="lks-profile-score" role="img" aria-label={L('label', { score: p.score })}>
                    <strong>{p.score}</strong><span>/100</span>
                </div>
                <div>
                    <Tag tone={FIT_TONES[p.fit]}>{t('lks.explorer.profile.fit.' + p.fit)}</Tag>
                    <p className="lk-meta">{L(!p.answered ? 'ledeFirst' : p.researched ? 'ledeBoth' : lead.links.length ? 'ledeAnswers' : 'ledeAnswersNoLinks')}</p>
                </div>
            </div>
            <ul className="lks-profile-signals">
                {p.parts.map((part) => <li key={part.key} className={part.score > 0 ? 'lks-up' : 'lks-gap'}>
                    <span><strong className="lks-part">{L('parts.' + part.key)}</strong>{part.why}</span>
                    <b>{part.score > 0 ? '+' + part.score * 5 : '0'}</b>
                </li>)}
                <li className="lks-total"><span>{t('lks.explorer.learnedCard.total')}</span><b>{p.score}</b></li>
            </ul>
        </div>
        {facts.length > 0 && <dl className="lk-groupbox lks-kv">
            {facts.map(([key, value]) => <div key={key}><dt>{L('facts.' + key)}</dt><dd>{value}</dd></div>)}
        </dl>}
        {notes && <CallPoints profile={p} />}
        <div className="lks-lead-sources">
            <p className="lk-meta">{[L('basis.' + p.confidence), ...sources].join(' ')}</p>
            {r.notes && <details>
                <summary>{L('notes')}</summary>
                <p>{r.notes}</p>
            </details>}
            <p className="lk-meta">{L('estimate')}</p>
            <div className="lks-lead-scored">
                <span className="lk-meta">{L('scored', { date: fullDate(p.at, lang) })}</span>
                {canScore(lead) && r.state !== 'running' && <button type="button" className="lk-textlink" disabled={busy} onClick={again}>{L(busy ? 'starting' : 'again')}</button>}
            </div>
        </div>
        {error && <StaffError>{error}</StaffError>}
    </>;
}

/** Each question with what they said; Buildy's short summary first, when it wrote one and there's no assessment. */
function Answers({ lead, first }) {
    const { t } = useTranslation();
    const summary = lead.profile ? '' : lead.summary;
    if (!lead.answers.length && !summary) return null;
    return <>
        <SectionHead as="h3" title={t('lks.leads.answers', { name: first })} />
        <div className="lk-groupbox lks-lead-answers">
            {summary && <p className="lks-lead-summary">{summary}</p>}
            <dl>{lead.answers.map((a) => <div key={a.key}><dt>{a.question}</dt><dd>{a.text}</dd></div>)}</dl>
            {lead.answers.length < lead.questions && <p className="lk-meta">{t('lks.leads.answered', { count: lead.answers.length, total: lead.questions })}</p>}
        </div>
    </>;
}

/** The team's own note on a lead (never sent). */
function TeamNote({ lead, onSaved }) {
    const { t } = useTranslation();
    const [note, setNote] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // What was just saved, until the lead comes back with it.
    const [saved, setSaved] = useState(null);
    useEffect(() => { setSaved(null); }, [lead]);
    const current = saved ?? lead.note;
    const dirty = note !== null && note.trim() !== current;
    async function save(event) {
        event.preventDefault();
        if (busy || !dirty) return;
        setBusy(true);
        setError('');
        try {
            await adminApi.saveMediaLeadNote(lead.id, note.trim());
            setSaved(note.trim());
            setNote(null);
            await onSaved();
        } catch (err) {
            setError(problemOf(t, err));
        } finally {
            setBusy(false);
        }
    }
    return <form className="lks-form" onSubmit={save} noValidate>
        <Field label={t('lks.leads.note')} hint={t('lks.leads.noteHint')} as="textarea" rows={2} maxLength={2000} value={note ?? current} disabled={busy}
            onChange={(e) => { setNote(e.target.value); setError(''); }} />
        {error && <StaffError>{error}</StaffError>}
        {dirty && <Btn type="submit" variant="secondary" disabled={busy}>{t('lks.leads.saveNote')}</Btn>}
    </form>;
}

/** Send the call link: Buildy's message to start from, all of it theirs to rewrite (the booking link stays in it). */
function CallLinkSheet({ lead, first, from, onClose, onDone }) {
    const { t } = useTranslation();
    const standard = lead.callMessage;
    const [text, setText] = useState(standard);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const problem = messageProblem(t, text, lead.callLink);

    async function submit(event) {
        event.preventDefault();
        if (busy || problem) return;
        setBusy(true);
        setError('');
        try {
            const result = await adminApi.approveMediaLead(lead.id, { ...(text.trim() !== standard.trim() ? { text: text.trim() } : {}), ...from });
            onDone({ delivery: result?.delivery || 'none', error: result?.error || '' });
        } catch (err) {
            if (err?.status === 409) { onDone({ conflict: true }); return; }
            setError(err?.status === 422 ? t('lks.leads.noLink') : problemOf(t, err));
            setBusy(false);
        }
    }

    return <BottomSheet title={t('lks.explorer.approveTitle', { name: first })} onClose={onClose} className="lks-sheet">
        {!lead.callLink ? <>
            <StaffError>{t('lks.leads.noLink')}</StaffError>
            <div className="lk-actions">
                <Btn to={SETTINGS}>{t('lks.leads.addLink')}</Btn>
                <Btn variant="secondary" onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </> : <form onSubmit={submit} noValidate>
            <Field className="lks-message" label={t('lks.explorer.message.label')} hint={t('lks.leads.messageHint')}
                as="textarea" rows={9} maxLength={4096} value={text} disabled={busy} onChange={(e) => { setText(e.target.value); setError(''); }} />
            <div className="lks-message-tools">
                <span className="lks-message-problem" role="status">{problem}</span>
                {text !== standard && <button type="button" className="lk-textlink" disabled={busy} onClick={() => setText(standard)}>{t('lks.explorer.message.reset')}</button>}
            </div>
            <StaffNote>{t(lead.windowOpen ? 'lks.explorer.windowOpen' : lead.lastInboundAt ? 'lks.explorer.windowClosed' : 'lks.leads.neverWrote')}</StaffNote>
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" className="lks-go" icon={Send} disabled={busy || Boolean(problem)}>{t('lks.explorer.approveSend')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>}
    </BottomSheet>;
}

// ─── The ⋯ menu ──────────────────────────────────────────────────────────────

const CHOICE_ICONS = { won: Check, lost: X, review: RotateCcw, approve: Send, notyet: Clock, decline: X };

/**
 * Change status: the statuses a lead the team closed can be moved to. Won,
 * lost and back to review happen at once; the others open their sheet
 * (`onSheet`).
 */
function LeadChoices({ lead, from, onSheet, onDone }) {
    const { t } = useTranslation();
    const { busy, error, finish } = useOutcome(lead, from, onDone);
    return <>
        <ul className="lks-menu-items">
            {leadChoices(lead).map((key) => {
                const Icon = CHOICE_ICONS[key];
                return <li key={key}>
                    <button type="button" className={key === 'decline' ? 'lks-danger' : undefined} disabled={busy} aria-haspopup={['approve', 'notyet', 'decline'].includes(key) ? 'dialog' : undefined}
                        onClick={() => (['won', 'lost', 'review'].includes(key) ? finish(key) : onSheet(key))}>
                        <Icon strokeWidth={STROKE} aria-hidden="true" />
                        <span><strong>{t('lks.leads.change.' + key + '.label')}</strong><small>{t('lks.leads.change.' + key + '.help')}</small></span>
                    </button>
                </li>;
            })}
        </ul>
        {error && <StaffError>{error}</StaffError>}
    </>;
}

const ICONS = { replied: CheckCheck, needsReply: Inbox, remindCall: Clock, alert: Bell, status: ArrowLeftRight, take: UserRound, handBack: Bot, approveQuiet: Check, declineQuiet: X, archive: Archive, unarchive: Inbox, delete: Trash2 };
/** Worded for a lead; the rest say what they say in the other menus (lks.menu). */
const OWN_WORDS = ['approveQuiet', 'declineQuiet', 'delete'];

/** What the menu offers for a lead, in order. */
function menuItems(lead) {
    const list = lead.needsReply ? ['replied'] : lead.replied ? ['needsReply'] : [];
    if (lead.canRemindCall) list.push('remindCall');
    list.push('alert');
    if (leadChoices(lead).length) list.push('status');
    if (canDecide(lead)) list.push('approveQuiet', 'declineQuiet');
    if (lead.status === 'screening' && !lead.withStaff) list.push('take');
    else if (lead.canHandBack) list.push('handBack');
    list.push(lead.archived ? 'unarchive' : 'archive', 'delete');
    return list;
}

/**
 * The ⋯ menu for a lead (also in the WhatsApp inbox). `onDone({ notice,
 * deleted })` after something changed. `onSheet(what, status they saw)`: opens
 * a sheet on the lead's own page; without it the menu goes to that page first.
 */
export function LeadMenu({ lead, onSheet, onClose, onDone }) {
    const { t } = useTranslation();
    const open = useOpenAction();
    const [step, setStep] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // Declining without a message: the team's note on why (never sent).
    const [note, setNote] = useState('');
    // What they saw when the menu opened: a message or a decision that came in since isn't covered by what they pick.
    const [seen] = useState({ lastId: lead.lastId, status: lead.status });
    // Something changed first: closing the menu loads the page as it is now.
    const [stale, setStale] = useState(false);
    const close = () => (stale ? onDone({}) : onClose());
    // A step replaces the button that had the focus.
    const steps = useRef(step);
    useEffect(() => {
        if (steps.current !== step) document.querySelector('.lks-menu')?.focus({ preventScroll: true });
        steps.current = step;
    }, [step]);
    const first = shortName(lead.name);
    const name = lead.business || lead.name;
    const goToSheet = onSheet || ((what, from) => { onClose(); open(LIST + '/' + encodeURIComponent(lead.id), what, from); });
    const sheet = (what) => goToSheet(what, seen.status);
    const mark = (replied) => adminApi.setReplied('lead', lead.id, replied, seen.lastId);
    const said = (key) => t((OWN_WORDS.includes(key) ? 'lks.leads.menu.done.' : 'lks.menu.done.') + key, { name: key === 'delete' ? name : first });
    const actions = {
        replied: () => mark(true).then(() => ({ text: said('replied'), undo: () => mark(false).then(() => ({ text: said('needsReply') })) })),
        needsReply: () => mark(false),
        take: () => adminApi.takeOverMediaLead(lead.id),
        handBack: () => adminApi.handBackMediaLead(lead.id).then((res) => handBackNotice(t, res, first)),
        approveQuiet: () => adminApi.approveMediaLead(lead.id, { quiet: true, from: seen.status }),
        declineQuiet: () => adminApi.declineMediaLead(lead.id, { quiet: true, note: note.trim(), from: seen.status }),
        archive: () => adminApi.archiveMediaLead(lead.id, true),
        unarchive: () => adminApi.archiveMediaLead(lead.id, false),
        delete: () => adminApi.deleteMediaLead(lead.id),
    };
    async function run(key) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            const res = await actions[key]();
            const notice = ['replied', 'handBack'].includes(key) ? res : said(key);
            onDone({ notice, deleted: key === 'delete' });
        } catch (err) {
            setBusy(false);
            if (err?.status === 409) setStale(true);
            setError(key === 'handBack' ? handBackError(t, err) : err?.status === 409 ? t('lks.menu.changed') : problemOf(t, err));
        }
    }
    const pick = (key) => {
        setError('');
        if (key === 'remindCall') sheet('remindcall');
        else if (['alert', 'status', ...OWN_WORDS].includes(key)) setStep(key);
        else run(key);
    };
    if (step === 'alert') return <AlertSheet record={{ kind: 'lead', id: lead.id, name: lead.name }} onClose={() => setStep('')} onDone={(text) => onDone({ notice: text })} />;
    const title = !step ? name : step === 'status' ? t('lks.menu.status.title', { name: first }) : t('lks.leads.menu.' + step + '.title', { name: step === 'delete' ? name : first });
    const back = <Btn variant="secondary" disabled={busy} onClick={() => { setStep(''); setError(''); }}>{t('lks.explorer.cancel')}</Btn>;
    return <BottomSheet title={title} onClose={close} className="lks-sheet lks-menu">
        {step === 'status' ? <><LeadChoices lead={lead} from={seen.status} onSheet={sheet} onDone={onDone} /><div className="lk-actions">{back}</div></>
            : step ? <div className="lks-menu-step">
                <p>{t('lks.leads.menu.' + step + '.text', { name: first })}</p>
                {step === 'declineQuiet' && <Field label={t('lks.explorer.declineSheet.note')} hint={t('lks.explorer.declineSheet.noteHint', { name: first })} as="textarea" rows={2} maxLength={550}
                    value={note} disabled={busy} onChange={(e) => { setNote(e.target.value); setError(''); }} />}
                <div className="lk-actions">
                    <Btn className={step === 'delete' ? 'lks-danger' : step === 'declineQuiet' ? 'lks-stop' : undefined} disabled={busy} onClick={() => run(step)}>{t('lks.leads.menu.' + step + '.confirm')}</Btn>
                    {back}
                </div>
            </div> : <ul className="lks-menu-items">
                {menuItems(lead).map((key) => {
                    const Icon = ICONS[key];
                    const words = (OWN_WORDS.includes(key) ? 'lks.leads.menu.' : 'lks.menu.') + key;
                    const help = key === 'needsReply' && lead.replied?.by ? t('lks.menu.needsReply.helpBy', { name: lead.replied.by }) : t(words + '.help');
                    return <li key={key}>
                        <button type="button" className={key === 'delete' ? 'lks-danger' : undefined} disabled={busy} onClick={() => pick(key)}>
                            <Icon strokeWidth={STROKE} aria-hidden="true" />
                            <span><strong>{t(words + '.label')}</strong><small>{help}</small></span>
                        </button>
                    </li>;
                })}
            </ul>}
        {error && <StaffError>{error}</StaffError>}
    </BottomSheet>;
}

/**
 * Media Leads settings: which admins are alerted about new leads, whether
 * Buildy looks at their links and scores them, the booking page approved
 * leads get and who they're told they'll meet, and the month Buildy tells
 * them the partnership starts.
 */
function LeadSettings() {
    const { t, i18n } = useTranslation();
    const s = (key, options) => t('lks.leads.settings.' + key, options);
    const [settings, setSettings] = useState(null);
    const [team, setTeam] = useState(null);
    const [failed, setFailed] = useState(false);
    const [draft, setDraft] = useState({});
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(false);
    const load = useCallback(async () => {
        setFailed(false);
        try {
            const [next, res] = await Promise.all([adminApi.mediaLeadSettings(), adminApi.buildyTeam()]);
            setTeam(res?.team || []);
            setSettings(next);
        } catch { setFailed(true); }
    }, []);
    useEffect(() => { load(); }, [load]);

    if (!settings) return <><PageTitle title={s('title')} lede={s('lede')} />{failed ? <StaffError onRetry={load}>{s('loadFailed')}</StaffError>
        : <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>}</>;

    // Nobody chosen yet, or nobody who's still an admin, means every admin is alerted: shown as everyone ticked.
    const chosen = settings.alertIds.filter((id) => team.some((a) => a.id === id));
    const now = { callLink: settings.callLink, callWith: settings.callWith, startMonth: settings.startMonth, research: settings.research,
        alertIds: chosen.length ? chosen : team.map((a) => a.id) };
    const values = { ...now, ...draft };
    const edit = (key, value) => { setDraft((d) => ({ ...d, [key]: value })); setError(''); setSaved(false); };
    const same = (a, b) => (Array.isArray(a) ? [...a].sort().join() === [...b].sort().join() : typeof a === 'string' ? a.trim() === b.trim() : a === b);
    const changes = Object.fromEntries(Object.entries(draft).filter(([key, value]) => !same(value, now[key])));
    const dirty = Object.keys(changes).length > 0;

    async function save(event) {
        event.preventDefault();
        if (!dirty || saving) return;
        if (!values.alertIds.length) { setError(s('nobody')); return; }
        setSaving(true);
        setError('');
        try {
            setSettings(await adminApi.saveMediaLeadSettings(Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]))));
            setDraft({});
            setSaved(true);
        } catch (err) {
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.explorer.settings.failed'));
        } finally {
            setSaving(false);
        }
    }

    return <>
        <PageTitle title={s('title')} lede={s('lede')} />
        <form className="lks-form" onSubmit={save} noValidate>
            <SectionHead title={s('alerts')} />
            <div className="lk-groupbox lks-lead-picks">
                <fieldset className="lks-picks" disabled={saving}>
                    <legend>{s('alertsHint')}</legend>
                    {team.map((a) => <label key={a.id} className="lks-pick">
                        <input type="checkbox" checked={values.alertIds.includes(a.id)}
                            onChange={() => edit('alertIds', values.alertIds.includes(a.id) ? values.alertIds.filter((x) => x !== a.id) : [...values.alertIds, a.id])} />
                        <MemberAvatar person={{ name: a.name || '?' }} />
                        <span>{a.name || t('lks.menu.alert.noName')}</span>
                    </label>)}
                </fieldset>
            </div>
            <SectionHead title={s('score')} />
            <label className="lks-crm-filter lks-lead-switch">
                <Switch checked={values.research} disabled={saving} onChange={(on) => edit('research', on)} label={s('research')} />
                <span>{s('research')}</span>
            </label>
            <StaffNote>{s(settings.claude ? 'researchHint' : 'researchNoClaude')}</StaffNote>
            <SectionHead title={s('call')} />
            <Field label={s('callLink')} hint={s('callLinkHint')} type="url" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
                maxLength={300} placeholder="https://calendly.com/…" value={values.callLink} disabled={saving} onChange={(e) => edit('callLink', e.target.value)} />
            <Field label={s('callWith')} hint={s('callWithHint')} autoComplete="off" maxLength={80} value={values.callWith} disabled={saving} onChange={(e) => edit('callWith', e.target.value)} />
            {!settings.calendly?.configured && <StaffNote>{s('calendlyMissing')}</StaffNote>}
            <SectionHead title={s('start')} />
            <Field label={s('startMonth')} hint={s('startMonthHint')}>
                <select value={values.startMonth} disabled={saving} onChange={(e) => edit('startMonth', e.target.value)}>
                    {monthChoices(now.startMonth).map((m) => <option key={m} value={m}>{monthYear(m, i18n.language)}</option>)}
                </select>
            </Field>
            {error && <StaffError>{error}</StaffError>}
            {saved && !dirty && <StaffNote role="status">{t('lks.explorer.settings.saved')}</StaffNote>}
            <Btn type="submit" block disabled={!dirty || saving}>{s('save')}</Btn>
        </form>
    </>;
}
