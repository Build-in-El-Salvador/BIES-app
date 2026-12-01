import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Calendar, Check, Clock, ListChecks, MessageCircleReply, MessageSquare, Plus, Trash2 } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Empty, Field, GroupBox, PageTitle, Row, SectionHead, STROKE, Switch, Tag } from '../../design/kit';
import { BrowseFilterSheet } from '../directory/listingParts';
import { StaffError, StaffNote, filterLabel, nameSorts, sortRows } from './staffParts';

const ICONS = { scheduled: Calendar, reply: MessageCircleReply, moderation: ListChecks };
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const SCHEDULES = ['weekly', 'daily', 'custom', 'reply', 'moderation'];

/** A cron the editor can show as daily or weekly at a time; anything else is custom. */
export function scheduleParts(expression) {
    const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6])$/.exec(expression || '');
    if (!match) return { repeat: 'custom', time: '09:00', day: '1' };
    return { repeat: match[3] === '*' ? 'daily' : 'weekly', time: match[2].padStart(2, '0') + ':' + match[1].padStart(2, '0'), day: match[3] === '*' ? '1' : match[3] };
}
const scheduleOf = (job) => (job.kind === 'scheduled' ? scheduleParts(job.cron).repeat : job.kind);

/** Buildy's jobs: polled while the list is open, as posts go out on their own. */
export function useBuildyJobs(poll) {
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const ask = useRef(0);
    const load = useCallback(async () => {
        const n = ++ask.current;
        try {
            const result = await adminApi.buildyJobs();
            if (n === ask.current) { setData(result); setError(false); }
        } catch { if (n === ask.current) setError(true); }
    }, []);
    useEffect(() => { load(); return () => { ++ask.current; }; }, [load]);
    useEffect(() => {
        if (!poll) return undefined;
        const timer = setInterval(load, 30000);
        window.addEventListener('focus', load);
        return () => { clearInterval(timer); window.removeEventListener('focus', load); };
    }, [poll, load]);
    return { data, error, load };
}

/** Each place a job can post or apply to, by its scope: "#General chat", "Start here". */
export function scopeNames(t, directory) {
    const names = new Map([['default', t('lks.buildy.everywhere')]]);
    const rooms = new Map();
    for (const cat of directory?.categories || []) {
        names.set(cat.policy.scope, cat.name);
        for (const room of cat.rooms) { names.set(room.policy.scope, room.name); rooms.set(room.policy.scope, room); }
    }
    return { names, rooms };
}

/**
 * Staff → Buildy → Buildy jobs, as the design study has it: the browse head
 * with its filter and "+" key, one box of jobs (schedule · channel, and
 * whether it's running), then the welcome policy.
 */
export function BuildyJobsPage({ directory }) {
    const { t } = useTranslation();
    const { data, error, load } = useBuildyJobs(true);
    const [filters, setFilters] = useState({ place: '', facet: '', sort: '' });
    const [picking, setPicking] = useState(false);
    const { names, rooms } = scopeNames(t, directory);
    const jobs = useMemo(() => sortRows((data?.jobs || []).filter((job) => !filters.facet || scheduleOf(job) === filters.facet), filters.sort, (job) => job.name),
        [data, filters]);
    const welcomes = (directory?.categories || []).filter((cat) => cat.destination);
    const title = t('lks.buildy.jobs');
    const chosen = [filters.facet && t('lks.buildy.schedules.' + filters.facet)];

    function status(job) {
        const room = rooms.get(job.scope);
        const unavailable = !names.has(job.scope) || (room && room.staffOnly !== job.staffOnly) || job.pausedReason === 'destination';
        if (unavailable) return [t('lks.buildy.checkChannel'), 'warm'];
        if (!job.enabled) return [t('lks.buildy.paused'), undefined];
        return [t('lks.buildy.running.' + job.kind), 'good'];
    }

    return <>
        <PageTitle title={title}
            filter={{ label: filterLabel(t, title, chosen), active: !!filters.facet || !!filters.sort, expanded: picking, onClick: () => setPicking(true) }}
            add={{ label: t('lks.buildy.create'), to: '/admin/buildy/jobs/new' }} />
        {data && !data.canPost && <StaffNote role="status">{t('buildyJobs.noSender')}</StaffNote>}
        {error && !data ? <StaffError onRetry={load}>{t('buildyJobs.errors.failed')}</StaffError>
            : !data ? <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>
                : jobs.length ? <GroupBox>{jobs.map((job) => {
                    const [tag, tone] = status(job);
                    return <Row key={job.id} icon={ICONS[job.kind] || Calendar} tone="sky" title={job.name}
                        meta={[t('lks.buildy.schedules.' + scheduleOf(job)), names.get(job.scope) || t('buildyJobs.unavailable')].join(' · ')}
                        end={<Tag tone={tone}>{tag}</Tag>} to={'/admin/buildy/jobs/' + encodeURIComponent(job.id)} />;
                })}</GroupBox>
                    : <Empty icon={Clock} title={filters.facet ? t('lks.buildy.noMatch') : t('lks.buildy.none')}>
                        {filters.facet ? t('lks.buildy.noMatchHint') : t('lks.buildy.noneHint')}</Empty>}
        <SectionHead title={t('lks.buildy.welcomeSection')} />
        <div className="lk-list lks-links">
            {welcomes.length ? welcomes.map((cat) => {
                const channel = cat.rooms.find((room) => room.id === cat.destination);
                return <Row key={cat.id} icon={MessageSquare} tone="fig" title={t('lks.buildy.welcomeRow')}
                    meta={[t('lks.buildy.onJoin'), channel?.name || t('buildyJobs.unavailable')].join(' · ')}
                    to={'/admin/buildy/policy?scope=' + encodeURIComponent(cat.policy.scope)} />;
            }) : <Row icon={MessageSquare} tone="fig" title={t('lks.buildy.welcomeRow')} meta={t('lks.buildy.welcomeOff')} to="/admin/buildy/policy" />}
        </div>
        {picking && <BrowseFilterSheet value={filters} places={null}
            facet={{ label: t('lks.buildy.schedule'), options: SCHEDULES.map((s) => [s, t('lks.buildy.schedules.' + s)]) }}
            sorts={nameSorts(t)}
            onApply={(next) => { setFilters(next); setPicking(false); }} onClose={() => setPicking(false)} />}
    </>;
}

/** Create job / Edit Buildy job: the design's form, with what each kind of job needs. */
export function BuildyJobPage({ directory }) {
    const { t, i18n } = useTranslation();
    const { id } = useParams();
    const creating = !id;
    const { data, error, load } = useBuildyJobs(false);
    if (error && !data) return <><PageTitle title={t(creating ? 'lks.buildy.create' : 'lks.buildy.edit')} /><StaffError onRetry={load}>{t('buildyJobs.errors.failed')}</StaffError></>;
    if (!data) return <><PageTitle title={t(creating ? 'lks.buildy.create' : 'lks.buildy.edit')} /><p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p></>;
    const job = creating ? null : data.jobs.find((row) => row.id === id);
    if (!creating && !job) return <><PageTitle title={t('lks.buildy.edit')} />
        <Empty icon={Clock} title={t('buildyJobs.missing')}><Btn variant="secondary" to="/admin/buildy/jobs">{t('lks.buildy.jobs')}</Btn></Empty></>;
    const date = (value) => new Intl.DateTimeFormat(i18n.resolvedLanguage, { timeZone: data.timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
    return <JobEditor key={(job?.id || 'new') + ':' + (job?.revision || 0)} job={job} directory={directory} formatDate={date} onReload={load} />;
}

function JobEditor({ job, directory, formatDate, onReload }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const l = (key) => t('buildyJobs.' + key);
    const creating = !job;
    const [draft, setDraft] = useState(() => {
        const cron = job?.cron || '0 9 * * 5';
        return {
            id: job?.id || crypto.randomUUID(), revision: job?.revision || 0, name: job?.name || '', kind: job?.kind || 'scheduled',
            // A new job starts in General chat, as in the design, where there is one.
            scope: job?.scope || (directory.categories.some((cat) => cat.rooms.some((room) => room.id === 'general-chat')) ? 'room:general-chat' : ''), body: job?.body || '', enabled: job?.enabled ?? true, cron, phrase: job?.phrase || '',
            ...scheduleParts(cron), ...(!job && { repeat: 'weekly', day: '5', time: '' }),
        };
    });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const change = (key, value) => { setDraft((old) => ({ ...old, [key]: value })); setError(''); };
    const [hour, minute] = draft.time.split(':');
    const cron = draft.repeat === 'custom' ? draft.cron : !draft.time ? '' : `${Number(minute)} ${Number(hour)} * * ${draft.repeat === 'daily' ? '*' : draft.day}`;
    const back = () => navigate('/admin/buildy/jobs');

    async function submit(e, remove = false) {
        e?.preventDefault();
        if (busy) return;
        if (remove && !window.confirm(t('buildyJobs.confirm', { name: job.name }))) return;
        setBusy(true);
        setError('');
        try {
            if (remove) await adminApi.deleteBuildyJob(draft.id, draft.revision);
            else {
                const { name, kind, scope, body, enabled } = draft;
                await adminApi.saveBuildyJob(draft.id, draft.revision, { name, kind, scope, body, enabled,
                    ...(kind === 'scheduled' && { cron }), ...(kind === 'reply' && { phrase: draft.phrase }) });
            }
            back();
        } catch (err) {
            setError(err.data?.reason || 'failed');
            setBusy(false);
        }
    }
    const scopes = directory.categories.flatMap((cat) => cat.rooms.map((room) => 'room:' + room.id));
    if (draft.kind === 'moderation') scopes.push('default', ...directory.categories.map((cat) => cat.policy.scope));
    const bodyLabel = { scheduled: 'lks.buildy.message', reply: 'lks.buildy.reply', moderation: 'lks.buildy.rule' }[draft.kind];

    return <>
        <PageTitle title={t(creating ? 'lks.buildy.create' : 'lks.buildy.edit')} />
        <form className="lks-form" onSubmit={submit}>
            <fieldset disabled={busy}>
                <Field label={l('name')} required maxLength={80} value={draft.name} placeholder={t('lks.buildy.namePlaceholder')}
                    onChange={(e) => change('name', e.target.value)} />
                <Field label={l('type')}>
                    <select value={draft.kind} onChange={(e) => {
                        const kind = e.target.value;
                        setDraft((old) => ({ ...old, kind, scope: kind === 'moderation' || old.scope.startsWith('room:') ? old.scope : '' }));
                        setError('');
                    }}>{['scheduled', 'reply', 'moderation'].map((k) => <option key={k} value={k}>{l(k)}</option>)}</select>
                </Field>
                <Field label={t(draft.kind === 'moderation' ? 'lks.buildy.appliesTo' : 'lks.buildy.channel')}>
                    <select required value={draft.scope} onChange={(e) => change('scope', e.target.value)}>
                        <option value="" disabled>{t('lks.buildy.chooseChannel')}</option>
                        {draft.scope && !scopes.includes(draft.scope) && <option value={draft.scope} disabled>{l('unavailable')}</option>}
                        {draft.kind === 'moderation' && <option value="default">{t('lks.buildy.everywhere')}</option>}
                        {directory.categories.map((cat) => <optgroup key={cat.id} label={cat.name}>
                            {draft.kind === 'moderation' && <option value={cat.policy.scope}>{t('buildyAdmin.category', { name: cat.name })}</option>}
                            {cat.rooms.map((room) => <option value={'room:' + room.id} key={room.id}>{room.name}{room.staffOnly ? ' · ' + l('staff') : ''}</option>)}
                        </optgroup>)}
                    </select>
                </Field>
                {draft.kind === 'scheduled' && <>
                    <Field label={t('lks.buildy.schedule')}>
                        <select value={draft.repeat} onChange={(e) => {
                            const repeat = e.target.value;
                            setDraft((old) => ({ ...old, repeat, cron: repeat === 'custom' ? cron || old.cron : old.cron }));
                        }}>{['weekly', 'daily', 'custom'].map((k) => <option key={k} value={k}>{t('lks.buildy.schedules.' + k)}</option>)}</select>
                    </Field>
                    {draft.repeat === 'weekly' && <Field label={l('weekday')}>
                        <select value={draft.day} onChange={(e) => change('day', e.target.value)}>
                            {WEEKDAYS.map((k, i) => <option key={k} value={i}>{l(k)}</option>)}
                        </select>
                    </Field>}
                    {draft.repeat === 'custom'
                        ? <Field label={l('cronLabel')} hint={l('fields')} required maxLength={100} value={draft.cron} onChange={(e) => change('cron', e.target.value)} />
                        : <Field label={l('time')} hint={l('zone')} type="time" required value={draft.time} onChange={(e) => change('time', e.target.value)} />}
                </>}
                {draft.kind === 'reply' && <Field label={l('phraseLabel')} hint={l('replyHelp')} required maxLength={100} value={draft.phrase}
                    onChange={(e) => change('phrase', e.target.value)} />}
                <Field label={t(bodyLabel)} as="textarea" required rows={4} maxLength={2000} value={draft.body}
                    placeholder={t('lks.buildy.bodyPlaceholder.' + draft.kind)} onChange={(e) => change('body', e.target.value)} />
                {draft.kind === 'moderation' && <StaffNote>{t('buildyAdmin.planned')}</StaffNote>}
                <div className="lk-setting lks-toggle">
                    <label htmlFor="lks-job-on">{t('lks.buildy.on')}</label>
                    <Switch id="lks-job-on" checked={draft.enabled} onChange={(on) => change('enabled', on)} />
                </div>
            </fieldset>
            {job?.enabled && job.kind === 'scheduled' && job.nextRunAt && <StaffNote>{t('buildyJobs.next', { date: formatDate(job.nextRunAt) })}</StaffNote>}
            {job?.lastRunAt && <StaffNote>{t('buildyJobs.last', { date: formatDate(job.lastRunAt) })}</StaffNote>}
            {error && <StaffError onRetry={error === 'conflict' ? onReload : undefined}>
                {l('errors.' + (['cron', 'phrase', 'content', 'destination', 'conflict', 'invalid'].includes(error) ? error : 'failed'))}</StaffError>}
            <Btn type="submit" block icon={creating ? Plus : Check} disabled={busy}>{t(creating ? 'lks.buildy.create' : 'lks.buildy.save')}</Btn>
            <Btn variant="secondary" block disabled={busy} onClick={back}>{l('cancel')}</Btn>
            {!creating && <button type="button" className="lk-textlink lks-quiet" disabled={busy} onClick={(e) => submit(e, true)}>
                <Trash2 strokeWidth={STROKE} aria-hidden="true" />{l('delete')}</button>}
        </form>
    </>;
}
