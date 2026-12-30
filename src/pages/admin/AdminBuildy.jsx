import { useCallback, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Clapperboard, Clock, Inbox, MapPin, MessageCircle, MessagesSquare, SlidersHorizontal, Target } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Field, GroupBox, PageTitle, Row, STROKE } from '../../design/kit';
import buildyArt from '../../assets/buildy.webp';
import { BuildyJobPage, BuildyJobsPage } from './BuildyJobs';
import { StaffError, StaffNote, scoreLine } from './staffParts';

/** Buildy's channels and welcome policies (community → category → channel). */
function useBuildyDirectory() {
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const load = useCallback(async () => {
        setError(false);
        try { setData(await adminApi.buildy()); } catch { setError(true); }
    }, []);
    useEffect(() => { load(); }, [load]);
    return { data, error, load, setData };
}

/**
 * Staff → Buildy, as the design study has it: Buildy's page links to its
 * Membership applications and interview settings (AdminExplorer.jsx and
 * AdminExplorerSettings.jsx, routed in App.jsx), its welcome policy and its
 * jobs, each a page of its own (/admin/buildy/policy, /admin/buildy/jobs,
 * /admin/buildy/jobs/new and /admin/buildy/jobs/:id). Older links (?job=…,
 * ?scope=…) still land.
 */
export default function AdminBuildy() {
    const { t } = useTranslation();
    const directory = useBuildyDirectory();
    const wait = (title) => <><PageTitle title={title} />
        {directory.error ? <StaffError onRetry={directory.load}>{t('buildyAdmin.failed')}</StaffError>
            : <p className="lk-meta lks-status" role="status">{t('buildyAdmin.loading')}</p>}</>;
    const ready = (title, page) => (directory.data ? page : wait(title));
    return <Routes>
        <Route index element={<BuildyHome />} />
        <Route path="jobs" element={ready(t('lks.buildy.jobs'), <BuildyJobsPage directory={directory.data} />)} />
        <Route path="jobs/new" element={ready(t('lks.buildy.create'), <BuildyJobPage directory={directory.data} />)} />
        <Route path="jobs/:id" element={ready(t('lks.buildy.edit'), <BuildyJobPage directory={directory.data} />)} />
        <Route path="policy" element={ready(t('lks.buildy.policy'), <PolicyPage directory={directory} />)} />
        <Route path="*" element={<Navigate to="/admin/buildy" replace />} />
    </Routes>;
}

/** For the inbox, Explorer and Media Leads rows: chats waiting for a reply, applications and leads waiting for the team, whether Buildy approves on its own, and its score. */
function useExplorerSummary() {
    const [summary, setSummary] = useState({});
    useEffect(() => {
        let live = true;
        const keep = (key, value) => { if (live && value != null) setSummary((prev) => ({ ...prev, [key]: value })); };
        adminApi.explorerApplications({ filter: 'review' }).then((r) => keep('waiting', r?.counts?.review)).catch(() => {});
        adminApi.mediaLeads({ filter: 'review' }).then((r) => keep('leads', r?.counts?.review)).catch(() => {});
        adminApi.explorerInbox({ filter: 'reply' }).then((r) => keep('replies', r?.counts?.reply)).catch(() => {});
        adminApi.explorerSettings().then((r) => keep('autoApprove', r?.autoApprove)).catch(() => {});
        adminApi.explorerScore().then((r) => keep('score', r)).catch(() => {});
        return () => { live = false; };
    }, []);
    return summary;
}

function BuildyHome() {
    const { t } = useTranslation();
    const [params] = useSearchParams();
    const { waiting, leads, replies, autoApprove, score } = useExplorerSummary();
    // Links from before Buildy's pages had their own addresses.
    const job = params.get('job');
    const scope = params.get('scope');
    if (scope || job === 'welcome') return <Navigate to={'/admin/buildy/policy' + (scope ? '?scope=' + encodeURIComponent(scope) : '')} replace />;
    if (job) return <Navigate to={job === 'new' ? '/admin/buildy/jobs/new' : '/admin/buildy/jobs/' + encodeURIComponent(job)} replace />;
    return <>
        <div className="lks-cover"><img src={buildyArt} alt={t('lks.buildy.art')} /></div>
        <PageTitle title={t('lks.pages.buildy')} lede={t('lks.buildy.lede')} />
        <GroupBox>
            <Row icon={MessagesSquare} tone="rose" title={t('lks.inbox.title')} to="/admin/buildy/inbox"
                meta={replies == null ? undefined : replies > 0 ? t('lks.inbox.hub.waiting', { count: replies }) : t('lks.inbox.hub.nothing')} />
            <Row icon={Inbox} tone="rose" title={t('lks.explorer.title')} to="/admin/buildy/explorer"
                meta={waiting == null ? undefined : waiting > 0 ? t('lks.explorer.hub.waiting', { count: waiting }) : t('lks.explorer.hub.nothing')} />
            <Row icon={Clapperboard} tone="rose" title={t('lks.leads.title')} to="/admin/buildy/media-leads"
                meta={leads == null ? undefined : leads > 0 ? t('lks.explorer.hub.waiting', { count: leads }) : t('lks.explorer.hub.nothing')} />
            <Row icon={Target} tone="rose" title={t('lks.explorer.score.title')} to="/admin/buildy/explorer/score"
                meta={scoreLine(t, score)} />
            <Row icon={SlidersHorizontal} tone="rose" title={t('lks.explorer.settingsTitle')} to="/admin/buildy/interview"
                meta={autoApprove == null ? undefined : t(autoApprove ? 'lks.explorer.hub.auto' : 'lks.explorer.hub.team')} />
            <Row icon={MessageCircle} tone="rose" title={t('lks.buildy.policy')} to="/admin/buildy/policy" />
            <Row icon={Clock} tone="rose" title={t('lks.buildy.jobs')} to="/admin/buildy/jobs" />
        </GroupBox>
    </>;
}

/**
 * Buildy welcome policy: where Buildy welcomes new members, in which words
 * (English and Spanish), and notes for the planned moderation worker. Each
 * category (and each channel, and the community as a whole) has its own;
 * "Where this applies" picks which one this page edits.
 */
function PolicyPage({ directory }) {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const [saved, setSaved] = useState('');
    const data = directory.data;
    const cats = data.categories;
    const usual = (cats.find((cat) => cat.destination) || cats.find((cat) => cat.rooms.some((room) => !room.staffOnly && !room.readOnly)))?.policy.scope || 'default';
    const scope = params.get('scope') || usual;
    const category = cats.find((cat) => cat.policy.scope === scope || cat.rooms.some((room) => room.policy.scope === scope));
    const entry = category?.rooms.find((room) => room.policy.scope === scope) || category || (scope === 'default' ? data.community : null);
    const choose = (next) => { setSaved(''); setParams({ scope: next }, { replace: true }); };
    return <>
        <PageTitle title={t('lks.buildy.policy')} />
        {!entry ? <StaffError>{t('lks.buildy.policyMissing')}</StaffError>
            : <PolicyEditor key={scope + ':' + entry.policy.revision} entry={entry} category={category} cats={cats} scope={scope} saved={saved}
                onScope={choose} reload={directory.load} onSaved={(result) => { directory.setData(result); setSaved(scope); }} />}
    </>;
}

function PolicyEditor({ entry, category, cats, scope, saved, onScope, reload, onSaved }) {
    const { t } = useTranslation();
    const a = (key, options) => t('buildyAdmin.' + key, options);
    const { policy, inherited } = entry;
    const [changes, setChanges] = useState({});
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState('');
    const [language, setLanguage] = useState('welcomeEn');
    const isCategory = entry === category;
    const draft = { ...policy, destination: category?.destination ?? '', ...changes };
    const dirty = Object.keys(changes).length > 0;
    const edit = (key, value) => { setChanges((previous) => ({ ...previous, [key]: value })); setNotice(''); };
    const target = category?.rooms.find((room) => room.id === draft.destination);
    const where = scope === 'default' ? t('lks.buildy.community') : isCategory ? category.name : entry.name;

    async function save(event) {
        event.preventDefault();
        if (busy || !dirty) return;
        setBusy(true);
        try {
            const texts = {};
            for (const key of ['welcomeEn', 'welcomeEs']) {
                // The inherited text, unchanged, isn't an override.
                texts[key] = key in changes ? (changes[key].trim() === inherited[key] ? '' : changes[key].trim()) : policy[key];
            }
            onSaved(await adminApi.saveBuildy({ scope: policy.scope, revision: policy.revision, ...texts, instructions: draft.instructions,
                ...(isCategory && { destination: draft.destination }) }));
        } catch (err) {
            setNotice(err.status === 409 ? 'conflict' : 'failed');
            setBusy(false);
        }
    }

    return <form className="lks-form" onSubmit={save}>
        <fieldset disabled={busy}>
            {isCategory ? <Field label={t('lks.buildy.channel')} hint={category.name}>
                <select value={draft.destination} onChange={(e) => edit('destination', e.target.value)}>
                    <option value="">{t('lks.buildy.welcomeOffOption')}</option>
                    {category.rooms.filter((room) => !room.staffOnly && !room.readOnly).map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
                </select>
            </Field> : <StaffNote>{scope === 'default' ? t('lks.buildy.communityNote')
                : target?.id === entry.id ? a('here') : target ? a('elsewhere', { channel: target.name }) : a('noDestination')}</StaffNote>}
            <Field label={t('lks.buildy.welcomeMessage')} hint={a('mention')} as="textarea" rows={5} maxLength={1000}
                value={changes[language] ?? entry.effective[language]} onChange={(e) => edit(language, e.target.value)} />
            {isCategory && target?.policy[language] && <StaffNote>{t('lks.buildy.channelOverride', { channel: target.name })}</StaffNote>}
            {policy[language] && <button type="button" className="lk-textlink" onClick={() => edit(language, inherited[language])}>{a('inherit')}</button>}
            <Field label={t('lks.buildy.language')}>
                <select value={language} onChange={(e) => setLanguage(e.target.value)}>
                    <option value="welcomeEn">English</option><option value="welcomeEs">Español</option>
                </select>
            </Field>
            <Field label={t('lks.buildy.moderationNotes')} hint={t('lks.buildy.moderationHint')} as="textarea" rows={3} maxLength={2000}
                value={draft.instructions} placeholder={a('instructionExample')} onChange={(e) => edit('instructions', e.target.value)} />
            {entry.rules?.map((rule) => <StaffNote key={rule.id}><strong>{rule.name}</strong>: {rule.body}</StaffNote>)}
            {inherited.instructions && <StaffNote><strong>{a('inheritedRules')}</strong>: {inherited.instructions}</StaffNote>}
        </fieldset>
        {notice && <StaffError onRetry={notice === 'conflict' ? reload : undefined}>{a(notice)}</StaffError>}
        {saved === scope && !dirty && <StaffNote role="status">{a('saved')}</StaffNote>}
        <Btn type="submit" block disabled={busy || !dirty}>{t('lks.buildy.savePolicy')}</Btn>
        <StaffNote>{t('lks.buildy.newOnly')}</StaffNote>
        <details className="lk-disclosure lks-where">
            <summary><MapPin strokeWidth={STROKE} aria-hidden="true" /><strong>{t('lks.buildy.where')}</strong><small>{where}</small>
                <ChevronRight className="lk-disclosure-chevron" strokeWidth={STROKE} aria-hidden="true" /></summary>
            <div>
                <Field label={a('scope')} hint={dirty ? t('lks.buildy.saveFirst') : undefined}>
                    <select value={scope} disabled={busy || dirty} onChange={(e) => onScope(e.target.value)}>
                        <option value="default">{t('lks.buildy.community')}</option>
                        {cats.map((cat) => <optgroup key={cat.id} label={cat.name}>
                            <option value={cat.policy.scope}>{a('category', { name: cat.name })}</option>
                            {cat.rooms.map((room) => <option key={room.id} value={room.policy.scope}>{room.name}</option>)}
                        </optgroup>)}
                    </select>
                </Field>
            </div>
        </details>
        {dirty && <Btn variant="secondary" block disabled={busy} onClick={() => setChanges({})}>{a('discard')}</Btn>}
    </form>;
}
