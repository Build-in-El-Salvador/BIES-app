import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeftRight, Bell, Bot, CalendarClock, Clapperboard, Clock, FileText, Inbox, Mail, Pencil, Plus, RotateCcw, Search, Trash2, Upload, UserRound } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Empty, Field, Row, SectionHead, STROKE, Switch, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import { SegLabel, StaffError, StaffNote, StaffQueue, dayLabel, useDebounced } from './staffParts';
import { AlertSheet, Notice, RowMenuButton, StatusChoices, shortName, useNotice } from './BuildyMenu';
import { AlertBoxes, TeamActions } from './TeamActions';
import { NOT_YET_REASONS } from './DecisionSheets';
import { isClosed, statusKey } from './explorerSteps';
import { useBuildyLive } from './BuildyChatParts';
import { leadTag } from './mediaLeadFormat';
import { DECLINE_REASONS, FollowUpCard, FollowUpSheet, checkInShort, followUpDay, followUpShortDay } from './FollowUpParts';

const LIST = '/admin/crm';
const SHOWS = ['all', 'active', 'members', 'clients', 'not_yet', 'declined'];
// From their media leads, beside the membership stage: could become a client, or is one (or `past`: lost or declined).
const CLIENTS = ['potential', 'client'];
const CLIENT_TONES = { potential: 'ongoing', client: 'good' };
// The filters that narrow to one reason, or one kind of client: its codes, their words, and how many each (counts.*).
const REASONS = {
    clients: { codes: CLIENTS, words: 'lks.crm.client.', counts: 'clientTags', label: 'lks.crm.clientFilter', all: 'lks.crm.allClients', param: 'client' },
    not_yet: { codes: NOT_YET_REASONS, words: 'lks.notYet.short.', counts: 'notYetReasons', label: 'lks.crm.notYetFilter' },
    declined: { codes: DECLINE_REASONS, words: 'lks.declineReasons.', counts: 'reasons', label: 'lks.crm.reasonFilter' },
};
export const CRM_STAGES = ['applied', 'interview', 'review', 'call', 'approved', 'member', 'not_yet', 'declined', 'contact'];
const STAGE_TONES = { applied: 'warm', interview: 'ongoing', review: 'warm', call: 'ongoing', approved: 'good', member: 'good', not_yet: 'notyet', declined: 'declined' };
const METRICS = ['builder', 'community', 'el_salvador', 'contributes'];
const FACTS = ['work', 'venture', 'sector', 'place', 'looking_for', 'can_offer', 'heard_from', 'knows'];
// A transcript file: plain text, or captions (WebVTT, SubRip) from a recording app.
const TRANSCRIPT_FILES = '.txt,.vtt,.srt,.md,text/plain,text/vtt';
const MAX_TRANSCRIPT = 200_000;

const clientTag = (t, client) => [t('lks.crm.client.' + client), CLIENT_TONES[client]];
const stageTag = (t, stage) => [t('lks.crm.stage.' + stage, { defaultValue: stage }), STAGE_TONES[stage]];
/** A day as staff read it: "8 Dec". `yyyy-mm-dd` (a call's date) is that day wherever they are; a moment, their own day. */
const shortDay = (value, lang) => {
    const bare = /^\d{4}-\d{2}-\d{2}$/.test(String(value));
    const date = bare ? new Date(value + 'T12:00:00Z') : new Date(value);
    return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', ...(bare ? { timeZone: 'UTC' } : {}) }).format(date);
};
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Staff → CRM (beta): everyone who applies to BIES, media leads (tagged as
 * potential clients, or clients) and anyone staff add, with the profile Buildy
 * keeps of them (server/src/services/crm.service.ts). The
 * list is /admin/crm (?show=, &emails=1, &q=); each person /admin/crm/:id.
 */
export default function AdminCrm() {
    return <Routes>
        <Route index element={<CrmList />} />
        <Route path=":id" element={<PersonRoute />} />
        <Route path="*" element={<Navigate to={LIST} replace />} />
    </Routes>;
}

function CrmList() {
    const { t, i18n } = useTranslation();
    const location = useLocation();
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const show = SHOWS.includes(params.get('show')) ? params.get('show') : 'all';
    const emails = params.get('emails') === '1';
    const followUps = params.get('followups') === '1';
    // "Not yet" or declined, for one reason; or clients of one kind.
    const reasons = REASONS[show];
    const reason = reasons?.codes.includes(params.get('reason')) ? params.get('reason') : '';
    const [search, setSearch] = useState(params.get('q') || '');
    const q = useDebounced(search.trim());
    const [data, setData] = useState({ people: [], counts: null, bells: null, website: null, claude: true, status: 'loading' });
    const [adding, setAdding] = useState(false);
    const [notice, setNotice] = useNotice();
    useEffect(() => { if (location.state?.notice) setNotice(location.state.notice); }, [location.state]);
    const ask = useRef(0);

    const load = useCallback(async () => {
        const n = ++ask.current;
        setData((d) => ({ ...d, status: 'loading' }));
        try {
            const res = await adminApi.crmPeople({ show, ...(emails ? { emails: '1' } : {}), ...(followUps ? { followups: '1' } : {}), ...(reason ? { [reasons.param || 'reason']: reason } : {}), ...(q ? { q } : {}) });
            if (n === ask.current) setData({ people: res?.people || [], counts: res?.counts || null, bells: res?.bells || null, website: res?.website || null, claude: res?.claude !== false, status: 'ready' });
        } catch {
            if (n === ask.current) setData((d) => ({ ...d, status: 'error' }));
        }
    }, [show, emails, followUps, reason, q]);
    useEffect(() => { load(); }, [load]);
    // A bell for me, or a profile Buildy just wrote.
    useBuildyLive(load, (event) => event.kind === 'person' || event.kind === 'lead');

    const remember = (changes) => setParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value); else next.delete(key);
        }
        return next;
    }, { replace: true });
    useEffect(() => { if ((params.get('q') || '') !== q) remember({ q }); }, [q]);

    const count = (key) => data.counts?.[key === 'not_yet' ? 'notYet' : key];
    const tally = reasons && data.counts?.[reasons.counts];
    const website = data.website;
    const empty = q ? { icon: Search, title: t('lks.crm.empty.match'), hint: t('lks.crm.empty.matchHint') }
        : followUps ? { icon: CalendarClock, title: t('lks.crm.empty.followUps'), hint: t('lks.crm.empty.followUpsHint') }
            : { icon: Inbox, title: t('lks.crm.empty.' + show), hint: t('lks.crm.empty.' + show + 'Hint') };

    return <StaffQueue title={t('lks.crm.title')}
        before={<>
            <p className="lk-meta lks-crm-lede">{t('lks.crm.lede')}</p>
            <Notice text={notice} />
            {website && !website.connected && <StaffNote>{t('lks.crm.website.off')}</StaffNote>}
            {website?.problem && <StaffNote>{t(website.problem === 'key' ? 'lks.crm.website.key' : 'lks.crm.website.unreachable')}</StaffNote>}
            {!data.claude && <StaffNote>{t('lks.crm.claudeOff')}</StaffNote>}
            <div className="lk-actions lks-crm-tools">
                <Btn icon={Plus} aria-haspopup="dialog" onClick={() => setAdding(true)}>{t('lks.crm.add.button')}</Btn>
            </div>
        </>}
        search={search} onSearch={setSearch} searchLabel={t('lks.crm.search')}
        seg={{
            items: SHOWS.map((key) => [key, <SegLabel key={key} label={t('lks.crm.shows.' + key)} count={count(key)} bell={data.bells?.[key]} />]),
            value: show, onChange: (key) => remember({ show: key === 'all' ? '' : key, reason: '' }), className: 'lks-seg-many',
        }}
        afterSeg={tally && Object.keys(tally).length > 0 && <div className="lk-chips lks-crm-reasons" role="group" aria-label={t(reasons.label)}>
            <button type="button" className="lk-chip" aria-pressed={!reason} onClick={() => remember({ reason: '' })}>{t(reasons.all || 'lks.crm.allReasons')}</button>
            {reasons.codes.filter((code) => tally[code]).map((code) => <button key={code} type="button" className="lk-chip" aria-pressed={reason === code}
                onClick={() => remember({ reason: reason === code ? '' : code })}>{t(reasons.words + code)} · {tally[code]}</button>)}
        </div>}
        state={data.status} onRetry={load} empty={empty}
        rows={data.people.map((p) => {
            // Someone who only came about the Media Engine has no membership stage: their client tag says who they are.
            const isClient = p.client && (p.stage === 'contact' || show === 'clients');
            const [tag, tone] = isClient ? clientTag(t, p.client) : stageTag(t, p.stage);
            const later = p.stage === 'not_yet';
            // Moved to "Not yet" by hand after a decline: why they were declined isn't why.
            const why = p.declineCode ? t((later ? 'lks.notYet.short.' : 'lks.declineReasons.') + p.declineCode, { defaultValue: '' }) : '';
            const followUp = !p.followUpOn ? '' : later ? checkInShort(t, { on: p.followUpOn, due: p.followUpDue }, i18n.language)
                : t(p.followUpDue ? 'lks.crm.followUpDueShort' : 'lks.crm.followUpShort', { date: followUpShortDay(p.followUpOn, i18n.language) });
            // "Not yet": why, then the day to check in. Otherwise a follow-up first (due ones say so), then why they were declined.
            const meta = [p.client && !isClient ? t('lks.crm.client.' + p.client) : '', p.business !== p.name && p.business, ...(later ? [why, followUp] : [followUp, why]), p.score != null ? t('lks.crm.scoreShort', { score: p.score }) : '', p.about, p.plan].filter(Boolean).join(' · ');
            return { id: p.id, title: p.name, meta: meta || t('lks.crm.source.' + p.source), tag, tone, className: 'lks-oneline', bell: p.bell,
                lead: <MemberAvatar person={{ name: p.name }} />, to: LIST + '/' + encodeURIComponent(p.id) };
        })}>
        <label className="lks-crm-filter">
            <Switch checked={followUps} onChange={(on) => remember({ followups: on ? '1' : '' })} label={t('lks.crm.followUpsOnly')} />
            <span>{t('lks.crm.followUpsOnly')}{count('followUps') != null && <> · {count('followUps')}</>}
                {count('followUpsDue') > 0 && <> · <strong className="lks-due-count">{t('lks.crm.followUpsDue', { count: count('followUpsDue') })}</strong></>}</span>
        </label>
        <label className="lks-crm-filter">
            <Switch checked={emails} onChange={(on) => remember({ emails: on ? '1' : '' })} label={t('lks.crm.emailsOnly')} />
            <span>{t('lks.crm.emailsOnly')}{count('emailUpdates') != null && <> · {count('emailUpdates')}</>}</span>
        </label>
        {adding && <PersonSheet onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); navigate(LIST + '/' + encodeURIComponent(id)); }} />}
    </StaffQueue>;
}

function PersonRoute() {
    const { id } = useParams();
    return <Person key={id} id={id} />;
}

function usePerson(id) {
    const [state, setState] = useState({ person: null, status: 'loading' });
    const ask = useRef(0);
    const load = useCallback(async () => {
        const n = ++ask.current;
        try {
            const person = await adminApi.crmPerson(id);
            if (n === ask.current) setState({ person, status: 'ready' });
        } catch (err) {
            if (n === ask.current) setState((s) => ({ person: s.person, status: err?.status === 404 ? 'missing' : 'error' }));
        }
    }, [id]);
    useEffect(() => { load(); }, [load]);
    const p = state.person;
    // Buildy reading a call or writing the profile: the page shows it when it's done. And what happens with their media leads.
    useBuildyLive(load, (event) => (event.kind === 'person' && event.id === id) || (event.kind === 'lead' && Boolean(p?.media?.some((lead) => lead.id === event.id))));
    const waiting = Boolean(p && p.claude && (p.profileWaiting || p.calls?.some((c) => c.status === 'reading')));
    useEffect(() => {
        if (!waiting) return undefined;
        const timer = setInterval(load, 5000);
        return () => clearInterval(timer);
    }, [waiting, load]);
    return { ...state, load };
}

/** One person: Buildy's profile and scores, their calls, email updates, applications, contact and the team's notes. */
function Person({ id }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const navigate = useNavigate();
    const { person: p, status, load } = usePerson(id);
    const [sheet, setSheet] = useState('');
    const [notice, setNotice] = useNotice();

    if (status === 'missing') return <Empty icon={UserRound} title={t('lks.crm.missing')}>
        <p>{t('lks.crm.missingHint')}</p>
        <Btn variant="secondary" to={LIST}>{t('lks.crm.title')}</Btn>
    </Empty>;
    if (!p) return status === 'error' ? <StaffError onRetry={load}>{t('lks.crm.loadFailed')}</StaffError>
        : <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>;

    const [tag, tone] = stageTag(t, p.stage);
    // "Added today", not "Added Today"; dates keep their capitals ("Added Dec 1").
    const day = dayLabel(p.createdAt, t, lang);
    const added = [t('lks.dates.today'), t('lks.dates.yesterday')].includes(day) ? day.toLowerCase() : day;
    const done = (text) => { setSheet(''); if (text) setNotice(text); load(); };

    return <>
        <button type="button" className="lk-textlink lks-back-link" onClick={() => navigate(LIST)}>{t('lks.crm.back')}</button>
        <div className="lks-applicant">
            <MemberAvatar person={{ name: p.name }} />
            <div>
                <h1 className="lk-title">{p.name}</h1>
                <p className="lk-meta">
                    {(p.stage !== 'contact' || !p.client) && <Tag tone={tone}>{tag}</Tag>}
                    {p.client && <Tag tone={CLIENT_TONES[p.client]}>{t('lks.crm.client.' + p.client)}</Tag>}
                    <span>{[p.plan, t('lks.crm.added', { date: added })].filter(Boolean).join(' · ')}</span>
                </p>
            </div>
            <RowMenuButton name={p.name} onClick={() => setSheet('menu')} />
        </div>
        {status === 'error' && <StaffError onRetry={load}>{t('lks.crm.loadFailed')}</StaffError>}
        <Notice text={notice} onUndone={(next) => { setNotice(next || ''); load(); }} />
        <AlertBoxes actions={p.actions} lang={lang} onChange={load} setNotice={setNotice} />
        {p.stageSetBy !== null && <StaffNote>{t('lks.crm.stageSet', { name: p.stageSetBy || t('lks.crm.someone') })}</StaffNote>}
        {p.explorer?.notYet && p.stage === 'not_yet' && <NotYet person={p} lang={lang} onStatus={() => setSheet('status')} />}
        <FollowUp person={p} lang={lang} onSet={() => setSheet('followUp')} onDone={async () => {
            try { await adminApi.clearCrmFollowUp(p.id); done(t('lks.followUp.cleared')); } catch { setNotice(t('lks.queue.failedAction')); }
        }} />
        {p.media.length > 0 && <MediaLeads person={p} lang={lang} />}
        {/* Nothing to read about someone who only came about the Media Engine, until there's a call. */}
        {(!p.media.length || p.profile || p.explorer || p.website || p.calls.length > 0) && <Profile person={p} lang={lang} onChange={load} />}
        <Calls person={p} lang={lang} onAdd={() => setSheet('call')} onChange={load} setNotice={setNotice} />
        <EmailUpdates person={p} lang={lang} onChange={(on) => on ? setSheet('emailsOn') : setEmailsOff()} />
        <Applications person={p} lang={lang} />
        <SectionHead title={t('lks.crm.contact')} />
        <dl className="lk-groupbox lks-kv">
            <div><dt>{t('lks.crm.fields.email')}</dt><dd>{p.email || '—'}</dd></div>
            <div><dt>{t('lks.crm.fields.whatsapp')}</dt><dd>{p.phone || '—'}</dd></div>
            <div><dt>{t('lks.crm.fields.account')}</dt><dd>{p.account ? (p.account.name || t('lks.crm.accountYes')) : t('lks.crm.accountNo')}</dd></div>
        </dl>
        <TeamActions actions={p.actions} record={{ kind: 'person', id: p.id, name: p.name, applied: Boolean(p.explorer) }} first={shortName(p.name)} lang={lang} onChange={load} />
        <TeamNotes person={p} onSaved={load} />
        {sheet === 'menu' && <PersonMenu person={p} onClose={() => setSheet('')} onPick={setSheet}
            onDeleted={(text) => navigate(LIST, { replace: true, state: { notice: text } })} onDone={done} />}
        {sheet === 'alert' && <AlertSheet record={{ kind: 'person', id: p.id, name: p.name, applied: Boolean(p.explorer) }} onClose={() => setSheet('')} onDone={done} />}
        {sheet === 'status' && p.explorer && isClosed(p.explorer) && <BottomSheet title={t('lks.menu.status.title', { name: shortName(p.name) })} onClose={() => setSheet('')} className="lks-sheet lks-menu">
            <StatusChoices applicationId={p.explorer.id} status={p.explorer.status} onPicked={() => setSheet('')} />
        </BottomSheet>}
        {sheet === 'edit' && <PersonSheet person={p} onClose={() => setSheet('')} onDone={() => done(t('lks.crm.edit.saved'))} />}
        {sheet === 'stage' && <StageSheet person={p} onClose={() => setSheet('')} onDone={() => done(t('lks.crm.stageSheet.saved'))} />}
        {sheet === 'call' && <CallSheet personId={p.id} name={p.name} onClose={() => setSheet('')} onDone={() => done(t('lks.crm.call.added'))} />}
        {sheet === 'emailsOn' && <EmailsOnSheet person={p} onClose={() => setSheet('')} onDone={() => done(t('lks.crm.emails.turnedOn'))} />}
        {sheet === 'followUp' && <FollowUpSheet person={p} onClose={() => setSheet('')} onDone={() => done(t('lks.followUp.saved'))} />}
    </>;

    async function setEmailsOff() {
        try {
            await adminApi.setCrmEmailUpdates(p.id, { on: false });
            done(t('lks.crm.emails.turnedOff'));
        } catch {
            setNotice(t('lks.queue.failedAction'));
        }
    }
}

/** "Not yet", on their Explorer application: why, by whom and the team's note, with Change status. The day to check in is their follow-up. */
function NotYet({ person: p, lang, onStatus }) {
    const { t } = useTranslation();
    const { code, note, at, by } = p.explorer.notYet;
    return <div className="lks-decided lks-notyet lks-crm-decided">
        <Clock strokeWidth={STROKE} aria-hidden="true" />
        <div>
            <strong>{t('lks.notYet.reasons.' + code, { defaultValue: t('lks.explorer.status.not_yet') })}</strong>
            <small>{[by && t('lks.explorer.afterCall.by', { name: by }), shortDay(at, lang)].filter(Boolean).join(' · ')}</small>
            {note && <p>{note}</p>}
            <div className="lk-actions"><Btn variant="secondary" icon={ArrowLeftRight} aria-haspopup="dialog" onClick={onStatus}>{t('lks.menu.status.label')}</Btn></div>
        </div>
    </div>;
}

/** Their Media Engine applications: the business, where it stands, Buildy's score and the day to check in. Each opens in Media Leads. */
function MediaLeads({ person: p, lang }) {
    const { t } = useTranslation();
    return <>
        <SectionHead title={t('lks.crm.media')} />
        <div className="lk-list lks-links">
            {p.media.map((lead) => {
                const [key, tone] = leadTag(lead);
                const why = lead.status === 'not_yet' && lead.closeCode ? t('lks.leads.notYet.short.' + lead.closeCode) : '';
                return <Row key={lead.id} icon={Clapperboard} tone="rose" title={lead.business}
                    meta={[lead.score != null && t('lks.crm.scoreShort', { score: lead.score }), why, checkInShort(t, lead.checkIn, lang), t('lks.crm.website.applied', { date: shortDay(lead.createdAt, lang) })].filter(Boolean).join(' · ')}
                    end={<Tag tone={tone}>{t('lks.leads.status.' + key)}</Tag>} to={'/admin/buildy/media-leads/' + encodeURIComponent(lead.id)} />;
            })}
        </div>
    </>;
}

/** Buildy's profile: who they are, the four scores out of 100, and the facts it found. */
function Profile({ person: p, lang, onChange }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const profile = p.profile;
    async function again() {
        setBusy(true);
        setError('');
        try { await adminApi.crmProfileAgain(p.id); onChange(); } catch (err) { setError(t(err?.status === 503 ? 'lks.crm.claudeOff' : 'lks.queue.failedAction')); }
        setBusy(false);
    }
    const sources = (profile?.from || []).map((s) => t('lks.crm.profile.from.' + s.kind, { date: shortDay(s.at, lang) }));
    // A call being read comes before the profile: say so, rather than "nothing to read".
    const readingCall = p.calls.some((c) => c.status === 'reading');
    const status = !p.claude ? t('lks.crm.claudeOff')
        : readingCall ? t('lks.crm.profile.readingCall')
            : p.profileProblem ? t('lks.crm.profile.problem')
                : p.profileWaiting ? t(profile ? 'lks.crm.profile.updating' : 'lks.crm.profile.writing') : '';
    const facts = profile ? FACTS.map((key) => [key, key === 'place' ? [t('lks.crm.location.' + profile.location, { defaultValue: '' }), profile.place].filter(Boolean).join(' · ') : profile[key]]).filter(([, value]) => value) : [];
    return <>
        <SectionHead title={t('lks.crm.profile.title')} />
        {!profile ? <div className="lk-groupbox lks-crm-empty">
            <Bot aria-hidden="true" />
            <p>{status || t('lks.crm.profile.none')}</p>
            {p.profileProblem && p.claude && <Btn variant="secondary" icon={RotateCcw} disabled={busy} onClick={again}>{t('lks.crm.profile.again')}</Btn>}
        </div> : <div className="lk-groupbox lks-profile lks-crm-profile">
            <div className="lks-profile-head">
                <div className="lks-profile-score" role="img" aria-label={t('lks.crm.profile.scoreLabel', { score: profile.total })}>
                    <strong>{profile.total}</strong><span>/100</span>
                </div>
                <p>{profile.summary}</p>
            </div>
            <ul className="lks-crm-metrics">
                {METRICS.map((key) => {
                    const m = profile.scores?.[key] || { score: 0, why: '' };
                    return <li key={key}>
                        <div className="lks-crm-metric-head">
                            <span>{t('lks.crm.metric.' + key)}</span>
                            <b>{t('lks.crm.metric.of', { score: m.score })}</b>
                        </div>
                        <div className="lks-crm-bar" role="img" aria-label={t('lks.crm.metric.label', { name: t('lks.crm.metric.' + key), score: m.score })}>
                            {[1, 2, 3, 4, 5].map((n) => <i key={n} className={n <= m.score ? 'lks-on' : ''} />)}
                        </div>
                        {m.why && <small>{m.why}</small>}
                    </li>;
                })}
            </ul>
            <p className="lk-meta lks-crm-sources">{[t('lks.crm.profile.sources', { list: sources.join(' · ') || '—' }), p.claude && status].filter(Boolean).join(' · ')}</p>
            {p.claude && !p.profileWaiting && <div className="lks-intro-foot">
                <small>{t('lks.crm.profile.againHint')}</small>
                <Btn variant="secondary" icon={RotateCcw} disabled={busy} onClick={again}>{t('lks.crm.profile.again')}</Btn>
            </div>}
        </div>}
        {error && <StaffError>{error}</StaffError>}
        {facts.length > 0 && <dl className="lk-groupbox lks-kv lks-crm-facts">
            {facts.map(([key, value]) => <div key={key}><dt>{t('lks.crm.facts.' + key)}</dt><dd>{value}</dd></div>)}
        </dl>}
        {profile && (profile.personal?.length > 0 || profile.follow_ups?.length > 0 || profile.ask_next) && <div className="lk-groupbox lks-callnotes">
            {profile.personal?.length > 0 && <div><h3>{t('lks.crm.profile.personal')}</h3><ul>{profile.personal.map((line, i) => <li key={i}>{line}</li>)}</ul></div>}
            {profile.follow_ups?.length > 0 && <div><h3>{t('lks.crm.profile.followUps')}</h3><ul>{profile.follow_ups.map((line, i) => <li key={i}>{line}</li>)}</ul></div>}
            {profile.ask_next && <div><h3>{t('lks.crm.profile.askNext')}</h3><p>{profile.ask_next}</p></div>}
        </div>}
    </>;
}

/** Calls with the team: each transcript and what Buildy read in it. */
function Calls({ person: p, lang, onAdd, onChange, setNotice }) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(null);
    const [confirm, setConfirm] = useState('');
    async function readAgain(call) {
        try { await adminApi.readCrmCallAgain(p.id, call.id); onChange(); } catch { setNotice(t('lks.queue.failedAction')); }
    }
    async function remove(call) {
        try { await adminApi.deleteCrmCall(p.id, call.id); setConfirm(''); setNotice(t('lks.crm.call.deleted')); onChange(); } catch { setNotice(t('lks.queue.failedAction')); }
    }
    return <>
        <SectionHead title={t('lks.crm.calls')} action={p.calls.length ? { label: t('lks.crm.call.add'), onClick: onAdd } : undefined} />
        {!p.calls.length ? <div className="lk-groupbox lks-crm-empty">
            <Upload aria-hidden="true" />
            <p>{t('lks.crm.call.none')}</p>
            <Btn variant="secondary" icon={Upload} aria-haspopup="dialog" onClick={onAdd}>{t('lks.crm.call.add')}</Btn>
        </div> : p.calls.map((call) => {
            const when = call.heldOn ? t('lks.crm.call.on', { date: shortDay(call.heldOn, lang) }) : t('lks.crm.call.addedOn', { date: shortDay(call.createdAt, lang) });
            const r = call.reading;
            return <div key={call.id} className="lk-groupbox lks-crm-call">
                <div className="lks-crm-call-head">
                    <strong>{when}</strong>
                    <span className="lk-meta">{[call.addedBy && t('lks.crm.call.by', { name: call.addedBy }), t('lks.crm.call.size', { count: Math.round(call.length / 1000) || 1 })].filter(Boolean).join(' · ')}</span>
                </div>
                {call.status === 'reading' && <p className="lk-meta" role="status">{t('lks.crm.call.reading')}</p>}
                {call.status === 'failed' && <StaffNote>{t(p.claude ? 'lks.crm.call.failed' : 'lks.crm.call.claudeOff')}</StaffNote>}
                {call.status === 'done' && r && <div className="lks-callnotes lks-crm-reading">
                    <p>{r.summary}</p>
                    {r.personal?.length > 0 && <div><h3>{t('lks.crm.profile.personal')}</h3><ul>{r.personal.map((line, i) => <li key={i}>{line}</li>)}</ul></div>}
                    {r.follow_ups?.length > 0 && <div><h3>{t('lks.crm.profile.followUps')}</h3><ul>{r.follow_ups.map((line, i) => <li key={i}>{line}</li>)}</ul></div>}
                </div>}
                <div className="lk-actions lks-crm-call-tools">
                    <Btn variant="secondary" icon={FileText} aria-haspopup="dialog" onClick={() => setOpen(call)}>{t('lks.crm.call.transcript')}</Btn>
                    {call.status === 'failed' && p.claude && <Btn variant="secondary" icon={RotateCcw} onClick={() => readAgain(call)}>{t('lks.crm.call.readAgain')}</Btn>}
                    {confirm === call.id
                        ? <Btn variant="danger" icon={Trash2} onClick={() => remove(call)}>{t('lks.crm.call.confirmDelete')}</Btn>
                        : <Btn variant="secondary" icon={Trash2} onClick={() => setConfirm(call.id)}>{t('lks.crm.call.delete')}</Btn>}
                </div>
            </div>;
        })}
        {open && <TranscriptSheet personId={p.id} call={open} lang={lang} onClose={() => setOpen(null)} />}
    </>;
}

/**
 * The follow-up: the day the team gets back to them, and who Buildy reminds
 * that morning; or, with none, a way to set one (Buildy's suggestion from the
 * newest call first, when it read one).
 */
function FollowUp({ person: p, lang, onSet, onDone }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    // A "Not yet" in Media Leads can have its own day: said here too, so this doesn't read as nothing planned.
    const lead = p.media?.find((l) => l.checkIn);
    const none = lead ? t('lks.followUp.noneMedia', { business: lead.business, date: followUpDay(lead.checkIn.on, lang) }) : t('lks.followUp.none');
    return <>
        <SectionHead title={t('lks.followUp.title')} />
        {p.followUp ? <FollowUpCard followUp={p.followUp} lang={lang} busy={busy} onChange={onSet}
            onDone={async () => { setBusy(true); await onDone(); setBusy(false); }} />
            : <div className="lk-groupbox lks-followup-card">
                <p className="lk-meta">{p.suggestion ? <><strong>{t('lks.followUp.suggests', { date: followUpDay(p.suggestion.on, lang) })}</strong>{p.suggestion.why ? ' ' + p.suggestion.why : ''}</> : none}</p>
                <div className="lk-actions">
                    <Btn variant="secondary" icon={CalendarClock} aria-haspopup="dialog" onClick={onSet}>{t('lks.followUp.set')}</Btn>
                </div>
            </div>}
    </>;
}

/** Email updates: on or off, and the act that decided it (their tick, their answer on a call, or staff). */
function EmailUpdates({ person: p, lang, onChange }) {
    const { t } = useTranslation();
    const e = p.emailUpdates;
    const date = e.at ? shortDay(e.at, lang) : '';
    const how = e.by === 'form' ? t('lks.crm.emails.byForm', { date })
        : e.by === 'call' ? t('lks.crm.emails.byCall', { date, answer: t(e.on ? 'lks.crm.emails.yes' : 'lks.crm.emails.no') })
            : e.by === 'staff' ? t(e.on ? 'lks.crm.emails.byStaffOn' : 'lks.crm.emails.byStaffOff', { date, name: e.who || t('lks.crm.someone') })
                : t('lks.crm.emails.never');
    return <>
        <SectionHead title={t('lks.crm.emails.title')} />
        <div className="lk-groupbox lks-crm-emails">
            <div className="lks-crm-emails-head">
                <Mail aria-hidden="true" />
                <div>
                    <strong>{t(e.on ? 'lks.crm.emails.on' : 'lks.crm.emails.off')}</strong>
                    <p className="lk-meta">{how}</p>
                    {e.note && <p className="lks-crm-quote">{e.note}</p>}
                </div>
            </div>
            <div className="lk-actions">
                <Btn variant="secondary" aria-haspopup={e.on ? undefined : 'dialog'} onClick={() => onChange(!e.on)}>{t(e.on ? 'lks.crm.emails.turnOff' : 'lks.crm.emails.turnOn')}</Btn>
            </div>
            <small className="lk-meta">{t('lks.crm.emails.hint')}</small>
        </div>
    </>;
}

/** Where they came from: the Explorer application in Buildy, and the website's paid-plan application with its answers. */
function Applications({ person: p, lang }) {
    const { t } = useTranslation();
    const w = p.website;
    if (!p.explorer && !w) return null;
    return <>
        <SectionHead title={t('lks.crm.applications')} />
        {p.explorer && <div className="lk-list lks-links">
            <Row icon={Bot} tone="rose" title={t('lks.crm.explorer', { code: p.explorer.code })}
                meta={p.explorer.declined ? [p.explorer.declined.code
                    ? t('lks.crm.declinedAfterCall', { reason: t('lks.declineReasons.' + p.explorer.declined.code), date: shortDay(p.explorer.declined.at, lang) })
                    // Declined before reasons were picked from a list.
                    : t('lks.explorer.afterCall.declined') + ' · ' + shortDay(p.explorer.declined.at, lang),
                    p.explorer.declined.note].filter(Boolean).join(' · ')
                    : p.explorer.notYet ? [t('lks.explorer.status.not_yet'), p.explorer.notYet.code && t('lks.notYet.short.' + p.explorer.notYet.code), shortDay(p.explorer.notYet.at, lang)].filter(Boolean).join(' · ')
                    : t('lks.explorer.status.' + statusKey(p.explorer.status, false, p.explorer.linkPending), { defaultValue: p.explorer.status })}
                to={'/admin/buildy/explorer/' + encodeURIComponent(p.explorer.id)} />
        </div>}
        {w && <div className="lk-groupbox lks-crm-website">
            <strong>{t('lks.crm.website.title', { plan: w.tier || t('lks.crm.website.plan') })}</strong>
            <p className="lk-meta">{[w.period && t('lks.crm.website.period.' + w.period, { defaultValue: w.period }), t('lks.crm.website.applied', { date: shortDay(w.createdAt, lang) }),
                w.decision === 'declined' ? t('lks.crm.website.declined') : w.status === 'interview_booked' && w.interviewAt ? t('lks.crm.website.booked', { date: shortDay(w.interviewAt, lang) }) : ''].filter(Boolean).join(' · ')}</p>
            {w.answers?.length > 0 && <dl className="lks-kv">
                {w.answers.filter((a) => a.answer).map((a, i) => <div key={i}><dt>{a.label}</dt><dd>{a.answer}</dd></div>)}
            </dl>}
        </div>}
    </>;
}

function TeamNotes({ person: p, onSaved }) {
    const { t } = useTranslation();
    const [text, setText] = useState(p.notes || '');
    const [state, setState] = useState('');
    useEffect(() => { setText(p.notes || ''); }, [p.notes]);
    const changed = text.trim() !== (p.notes || '').trim();
    async function save(event) {
        event.preventDefault();
        setState('saving');
        try { await adminApi.updateCrmPerson(p.id, { notes: text }); setState('saved'); onSaved(); } catch { setState('failed'); }
    }
    return <>
        <SectionHead title={t('lks.crm.notes.title')} />
        <form className="lk-groupbox lks-crm-notes" onSubmit={save}>
            <Field label={t('lks.crm.notes.label')} hint={t('lks.crm.notes.hint')} as="textarea" rows={4} maxLength={8000} value={text}
                onChange={(e) => { setText(e.target.value); setState(''); }} />
            <div className="lk-actions">
                <Btn type="submit" variant="secondary" disabled={!changed || state === 'saving'}>{t('lks.crm.notes.save')}</Btn>
                {state === 'saved' && !changed && <span className="lk-meta" role="status">{t('lks.crm.notes.saved')}</span>}
                {state === 'failed' && <span className="lks-message-problem" role="alert">{t('lks.queue.failedAction')}</span>}
            </div>
        </form>
    </>;
}

// ─── Sheets ──────────────────────────────────────────────────────────────────

function PersonMenu({ person: p, onClose, onPick, onDeleted, onDone }) {
    const { t } = useTranslation();
    const [confirm, setConfirm] = useState(false);
    const [error, setError] = useState('');
    async function profile() {
        try { await adminApi.crmProfileAgain(p.id); onDone(t('lks.crm.profile.asked')); } catch (err) { setError(t(err?.status === 503 ? 'lks.crm.claudeOff' : 'lks.queue.failedAction')); }
    }
    async function remove() {
        try { await adminApi.deleteCrmPerson(p.id); onDeleted(t('lks.crm.menu.deleted', { name: p.name })); } catch { setError(t('lks.queue.failedAction')); }
    }
    return <BottomSheet title={p.name} onClose={onClose} className="lks-sheet">
        <div className="lk-list lks-links">
            <Row icon={Bell} tone="rose" title={t('lks.menu.alert.label')} onClick={() => onPick('alert')} />
            {p.explorer && isClosed(p.explorer) && <Row icon={ArrowLeftRight} tone="rose" title={t('lks.menu.status.label')} meta={t('lks.menu.status.help')} onClick={() => onPick('status')} />}
            <Row icon={Pencil} tone="rose" title={t('lks.crm.menu.edit')} onClick={() => onPick('edit')} />
            <Row icon={UserRound} tone="rose" title={t('lks.crm.menu.stage')} meta={t('lks.crm.menu.stageHelp')} onClick={() => onPick('stage')} />
            <Row icon={Upload} tone="rose" title={t('lks.crm.call.add')} onClick={() => onPick('call')} />
            {p.claude && <Row icon={RotateCcw} tone="rose" title={t('lks.crm.profile.again')} onClick={profile} />}
            <Row icon={Trash2} tone="rose" title={t('lks.crm.menu.delete')} onClick={() => setConfirm(true)} />
        </div>
        {confirm && <div className="lks-callout">
            <strong>{t('lks.crm.menu.deleteTitle', { name: p.name })}</strong>
            <p>{t(p.explorer || p.website || p.media.length ? 'lks.crm.menu.deleteApplied' : 'lks.crm.menu.deleteHint')}</p>
            <div className="lk-actions"><Btn variant="danger" icon={Trash2} onClick={remove}>{t('lks.crm.menu.deleteConfirm')}</Btn></div>
        </div>}
        {error && <StaffError>{error}</StaffError>}
    </BottomSheet>;
}

/** Add someone by hand, or edit their name and contact details. */
function PersonSheet({ person, onClose, onDone }) {
    const { t } = useTranslation();
    const [form, setForm] = useState({ name: person?.name || '', email: person?.email || '', phone: person?.phone || '', notes: '' });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const set = (key) => (e) => { setForm((f) => ({ ...f, [key]: e.target.value })); setError(''); };
    async function submit(event) {
        event.preventDefault();
        if (busy || !form.name.trim()) return;
        setBusy(true);
        try {
            if (person) {
                await adminApi.updateCrmPerson(person.id, { name: form.name, email: form.email, phone: form.phone });
                onDone(person.id);
            } else {
                const res = await adminApi.addCrmPerson({ name: form.name, email: form.email, phone: form.phone, ...(form.notes.trim() ? { notes: form.notes } : {}) });
                onDone(res.id);
            }
        } catch (err) {
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }
    return <BottomSheet title={t(person ? 'lks.crm.edit.title' : 'lks.crm.add.title')} onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            <Field label={t('lks.crm.fields.name')} value={form.name} onChange={set('name')} maxLength={150} required autoComplete="off" />
            <Field label={t('lks.crm.fields.email')} type="email" value={form.email} onChange={set('email')} maxLength={254} autoComplete="off" />
            <Field label={t('lks.crm.fields.whatsapp')} hint={t('lks.crm.add.phoneHint')} type="tel" value={form.phone} onChange={set('phone')} maxLength={40} autoComplete="off" />
            {!person && <Field label={t('lks.crm.notes.label')} as="textarea" rows={3} maxLength={8000} value={form.notes} onChange={set('notes')} />}
            {!person && <StaffNote>{t('lks.crm.add.hint')}</StaffNote>}
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" disabled={busy || !form.name.trim()}>{t(person ? 'lks.crm.edit.save' : 'lks.crm.add.save')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}

function StageSheet({ person: p, onClose, onDone }) {
    const { t } = useTranslation();
    const [stage, setStage] = useState(p.stageSetBy !== null ? p.stage : '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function submit(event) {
        event.preventDefault();
        setBusy(true);
        try { await adminApi.updateCrmPerson(p.id, { stage }); onDone(); } catch { setError(t('lks.queue.failedAction')); setBusy(false); }
    }
    const options = [['', t('lks.crm.stageSheet.automatic'), t('lks.crm.stageSheet.automaticHint')], ...CRM_STAGES.map((key) => [key, t('lks.crm.stage.' + key), ''])];
    return <BottomSheet title={t('lks.crm.stageSheet.title', { name: p.name })} onClose={onClose} className="lks-sheet">
        <form onSubmit={submit}>
            <fieldset className="lks-crm-stages">
                <legend className="lk-meta">{t('lks.crm.stageSheet.lede')}</legend>
                {options.map(([key, label, hint]) => <label key={key || 'auto'} className="lks-crm-stage">
                    <input type="radio" name="stage" value={key} checked={stage === key} onChange={() => setStage(key)} />
                    <span><strong>{label}</strong>{hint && <small>{hint}</small>}</span>
                </label>)}
            </fieldset>
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" disabled={busy}>{t('lks.crm.stageSheet.save')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}

/**
 * Add a call's transcript: pasted, or a text or captions file. `personId`, or
 * `explorerId` from an Explorer application's page (its CRM record is made then).
 */
export function CallSheet({ personId, explorerId, name, onClose, onDone }) {
    const { t } = useTranslation();
    const [text, setText] = useState('');
    const [heldOn, setHeldOn] = useState(today());
    const [file, setFile] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    function pick(event) {
        const chosen = event.target.files?.[0];
        event.target.value = '';
        if (!chosen) return;
        if (chosen.size > MAX_TRANSCRIPT * 4) { setError(t('lks.crm.call.tooLong')); return; }
        const reader = new FileReader();
        reader.onload = () => { setText(String(reader.result || '')); setFile(chosen.name); setError(''); };
        reader.onerror = () => setError(t('lks.crm.call.fileFailed'));
        reader.readAsText(chosen);
    }
    async function submit(event) {
        event.preventDefault();
        if (busy || text.trim().length < 40) return;
        setBusy(true);
        setError('');
        try {
            const body = { transcript: text, heldOn: heldOn || '' };
            const res = explorerId ? await adminApi.addExplorerCall(explorerId, body) : await adminApi.addCrmCall(personId, body);
            onDone(res);
        } catch (err) {
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }
    return <BottomSheet title={t('lks.crm.call.title', { name: shortName(name) })} onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            <p className="lk-meta">{t('lks.crm.call.lede')}</p>
            <Field label={t('lks.crm.call.date')} type="date" value={heldOn} max={today()} onChange={(e) => setHeldOn(e.target.value)} />
            <Field className="lks-message" label={t('lks.crm.call.text')} hint={file ? t('lks.crm.call.fromFile', { file }) : t('lks.crm.call.textHint')} as="textarea" rows={10}
                value={text} disabled={busy} onChange={(e) => { setText(e.target.value); setFile(''); setError(''); }} />
            <label className="lk-btn lk-secondary lks-crm-file">
                <Upload aria-hidden="true" />{t('lks.crm.call.file')}
                <input type="file" accept={TRANSCRIPT_FILES} onChange={pick} disabled={busy} />
            </label>
            <StaffNote>{t('lks.crm.call.consent')}</StaffNote>
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" disabled={busy || text.trim().length < 40}>{t(busy ? 'lks.crm.call.saving' : 'lks.crm.call.save')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}

function TranscriptSheet({ personId, call, lang, onClose }) {
    const { t } = useTranslation();
    const [text, setText] = useState(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let live = true;
        adminApi.crmCall(personId, call.id).then((res) => { if (live) setText(res?.transcript || ''); }).catch(() => { if (live) setFailed(true); });
        return () => { live = false; };
    }, [personId, call.id]);
    const when = call.heldOn ? t('lks.crm.call.on', { date: shortDay(call.heldOn, lang) }) : t('lks.crm.call.addedOn', { date: shortDay(call.createdAt, lang) });
    return <BottomSheet title={when} onClose={onClose} className="lks-sheet">
        {failed ? <StaffError>{t('lks.crm.loadFailed')}</StaffError>
            : text === null ? <p className="lk-meta" role="status">{t('lks.queue.loading')}</p>
                : <pre className="lks-crm-transcript">{text}</pre>}
    </BottomSheet>;
}

/** Staff turn email updates on: only with a note saying how they agreed, which the record keeps. */
function EmailsOnSheet({ person: p, onClose, onDone }) {
    const { t } = useTranslation();
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function submit(event) {
        event.preventDefault();
        if (busy || note.trim().length < 10) return;
        setBusy(true);
        try { await adminApi.setCrmEmailUpdates(p.id, { on: true, note }); onDone(); } catch (err) {
            setError(err?.status === 400 && err.data?.error ? err.data.error : t('lks.queue.failedAction'));
            setBusy(false);
        }
    }
    return <BottomSheet title={t('lks.crm.emails.onTitle', { name: shortName(p.name) })} onClose={onClose} className="lks-sheet">
        <form onSubmit={submit} noValidate>
            <p className="lk-meta">{t('lks.crm.emails.onLede')}</p>
            <Field label={t('lks.crm.emails.howLabel')} as="textarea" rows={3} maxLength={500} value={note} placeholder={t('lks.crm.emails.howPlaceholder')}
                onChange={(e) => { setNote(e.target.value); setError(''); }} />
            {error && <StaffError>{error}</StaffError>}
            <div className="lk-actions">
                <Btn type="submit" disabled={busy || note.trim().length < 10}>{t('lks.crm.emails.turnOn')}</Btn>
                <Btn variant="secondary" disabled={busy} onClick={onClose}>{t('lks.explorer.cancel')}</Btn>
            </div>
        </form>
    </BottomSheet>;
}
