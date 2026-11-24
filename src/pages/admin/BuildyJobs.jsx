import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CalendarClock, ChevronRight, Hand, ListChecks, MessageCircleReply } from 'lucide-react';
import { adminApi } from '../../services/api';

const icons = {scheduled:CalendarClock,reply:MessageCircleReply,moderation:ListChecks,welcome:Hand};
const weekdays = ['sun','mon','tue','wed','thu','fri','sat'];
function scheduleParts(expression) {
    const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6])$/.exec(expression);
    if (!match) return {repeat:'custom',time:'09:00',day:'1'};
    return {repeat:match[3]==='*'?'daily':'weekly',time:match[2].padStart(2,'0')+':'+match[1].padStart(2,'0'),day:match[3]==='*'?'1':match[3]};
}

function JobEditor({job,directory,onClose,onChange,onReload,formatDate,newType}) {
    const {t}=useTranslation();
    const l=key=>t('buildyJobs.'+key);
    const fresh=!job;
    const [draft,setDraft]=useState(()=>{
        const cron=job?.cron || '0 9 * * *';
        return {id:job?.id || crypto.randomUUID(),revision:job?.revision || 0,name:job?.name || '',kind:job?.kind || newType,
            scope:job?.scope || '',body:job?.body || '',enabled:job?.enabled ?? true,
            cron,phrase:job?.phrase || '',...scheduleParts(cron),...(!job && {time:''})};
    });
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [confirm,setConfirm]=useState(false);
    const change=(key,value)=>{setDraft(old=>({...old,[key]:value}));setError('');};
    const [hour,minute]=draft.time.split(':');
    const cron=draft.repeat==='custom'?draft.cron:!draft.time?'':`${Number(minute)} ${Number(hour)} * * ${draft.repeat==='daily'?'*':draft.day}`;
    async function submit(e,remove=false) {
        e.preventDefault();if(busy)return;
        setBusy(true);setError('');
        try {
            if(remove) await adminApi.deleteBuildyJob(draft.id,draft.revision);
            else {
                const {name,kind,scope,body,enabled}=draft;
                await adminApi.saveBuildyJob(draft.id,draft.revision,{name,kind,scope,body,enabled,
                    ...(kind==='scheduled'&&{cron}),...(kind==='reply'&&{phrase:draft.phrase})});
            }
            await onChange();
            onClose();
        } catch (err) {setError(err.data?.reason || 'failed');}
        finally {setBusy(false);}
    }
    const scopeOptions=directory.categories.flatMap(cat=>cat.rooms.map(room=>'room:'+room.id));
    if(draft.kind==='moderation') scopeOptions.push('default',...directory.categories.map(cat=>cat.policy.scope));
    return <form className="buildy-job-editor" onSubmit={submit}>
        <fieldset disabled={busy}>
            <label>{l('name')}<input aria-label={l('name')} required maxLength={80} value={draft.name} onChange={e=>change('name',e.target.value)}/></label>
            {!fresh && <label>{l('type')}<select aria-label={l('type')} value={draft.kind} onChange={e=>{
                const kind=e.target.value;
                setDraft(old=>({...old,kind,scope:kind==='moderation'||old.scope.startsWith('room:')?old.scope:''}));
                setError('');
            }}>{['scheduled','reply','moderation'].map(k=><option key={k} value={k}>{l(k)}</option>)}</select></label>}
            <label>{l(draft.kind==='moderation'?'applies':'channel')}<select aria-label={l(draft.kind==='moderation'?'applies':'channel')} required value={draft.scope} onChange={e=>change('scope',e.target.value)}>
                <option value="" disabled>{l('choose')}</option>
                {draft.scope && !scopeOptions.includes(draft.scope) && <option value={draft.scope} disabled>{l('unavailable')}</option>}
                {draft.kind==='moderation' && <option value="default">{t('buildyAdmin.community')}</option>}
                {directory.categories.map(cat=><optgroup key={cat.id} label={cat.name}>
                    {draft.kind==='moderation' && <option value={cat.policy.scope}>{t('buildyAdmin.category',{name:cat.name})}</option>}
                    {cat.rooms.map(room=><option value={'room:'+room.id} key={room.id}>#{room.name}{room.staffOnly?' · '+l('staff'):''}</option>)}
                </optgroup>)}
            </select></label>
            {draft.kind==='scheduled' && <>
                <label>{l('repeat')}<select aria-label={l('repeat')} value={draft.repeat} onChange={e=>{
                    const repeat=e.target.value;
                    setDraft(old=>({...old,repeat,cron:repeat==='custom'?cron:old.cron}));
                }}>
                    {['daily','weekly','custom'].map(k=><option key={k} value={k}>{l(k)}</option>)}</select></label>
                {draft.repeat==='weekly' && <label>{l('weekday')}<select aria-label={l('weekday')} value={draft.day} onChange={e=>change('day',e.target.value)}>
                    {weekdays.map((k,i)=><option key={k} value={i}>{l(k)}</option>)}</select></label>}
                {draft.repeat==='custom' ? <label>{l('cronLabel')}<input aria-label={l('cronLabel')} required maxLength={100} value={draft.cron} onChange={e=>change('cron',e.target.value)}/><small>{l('fields')}</small></label>
                    : <label>{l('time')}<input required type="time" value={draft.time} onChange={e=>change('time',e.target.value)}/></label>}
                <small>{l('zone')}</small>
            </>}
            {draft.kind==='reply' && <label>{l('phraseLabel')}<input aria-label={l('phraseLabel')} required maxLength={100} value={draft.phrase} onChange={e=>change('phrase',e.target.value)}/><small>{l('replyHelp')}</small></label>}
            <label>{l(draft.kind==='moderation'?'ruleText':'message')}<textarea required aria-label={l(draft.kind==='moderation'?'ruleText':'message')} rows={4} maxLength={2000} value={draft.body} onChange={e=>change('body',e.target.value)}/></label>
            {draft.kind==='moderation' && <small>{t('buildyAdmin.planned')}</small>}
            <label className="buildy-enabled"><input type="checkbox" checked={draft.enabled} onChange={e=>change('enabled',e.target.checked)}/>{l('enabled')}</label>
        </fieldset>
        {job?.lastRunAt && <p>{t('buildyJobs.last',{date:formatDate(job.lastRunAt)})}</p>}
        {error && <p role="alert">{l('errors.'+(['cron','phrase','content','destination','conflict','invalid'].includes(error)?error:'failed'))}
            {error==='conflict' && <button type="button" onClick={onReload}>{t('buildyAdmin.reload')}</button>}</p>}
        {confirm ? <div className="buildy-delete" role="group" aria-label={l('delete')}>
            <p>{t('buildyJobs.confirm',{name:job.name})}</p>
            <button type="button" disabled={busy} onClick={e=>submit(e,true)}>{l('delete')}</button>
            <button type="button" disabled={busy} onClick={()=>setConfirm(false)}>{l('cancel')}</button>
        </div>:<div className="buildy-actions">
            <button type="submit" className="btn-primary" disabled={busy}>{l('save')}</button>
            <button type="button" disabled={busy} onClick={onClose}>{l('cancel')}</button>
            {!fresh && <button className="buildy-remove" type="button" disabled={busy} onClick={()=>setConfirm(true)}>{l('delete')}</button>}
        </div>}
    </form>;
}

export default function BuildyJobs({directory,newType,openJob,close}) {
    const {t,i18n}=useTranslation();
    const l=key=>t('buildyJobs.'+key);
    const [params]=useSearchParams();
    const chosen=params.get('job');
    const [data,setData]=useState(null);
    const [error,setError]=useState(false);
    const requestNumber=useRef(0);
    const load=useCallback(async()=>{
        const request=++requestNumber.current;
        try {
            const result=await adminApi.buildyJobs();
            if(request===requestNumber.current){setData(result);setError(false);}
        } catch { if(request===requestNumber.current) setError(true); }
    },[]);
    useEffect(()=>{load();return ()=>{++requestNumber.current;};},[load]);
    useEffect(()=>{
        if(chosen)return;
        const timer=setInterval(load,30000);
        window.addEventListener('focus',load);
        return ()=>{clearInterval(timer);window.removeEventListener('focus',load);};
    },[chosen,load]);
    if(error)return <p role="alert">{l('errors.failed')} <button type="button" onClick={load}>{t('buildyAdmin.retry')}</button></p>;
    if(!data)return <p role="status">{t('buildyAdmin.loading')}</p>;
    const date=value=>new Intl.DateTimeFormat(i18n.resolvedLanguage,{timeZone:data.timeZone,month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(value));
    if(chosen) {
        const job=data.jobs.find(row=>row.id===chosen);
        if(chosen!=='new'&&!job)return <p>{l('missing')} <button onClick={close}>{l('jobs')}</button></p>;
        return <JobEditor key={chosen+':'+newType+':'+(job?.revision || 0)} newType={newType} job={job} directory={directory} onChange={load} onClose={close} onReload={load} formatDate={date}/>;
    }
    const scopes=new Map([['default',t('buildyAdmin.community')]]);
    const rooms=new Map();
    for(const cat of directory.categories) {
        scopes.set(cat.policy.scope,cat.name);
        for(const room of cat.rooms){scopes.set(room.policy.scope,'#'+room.name);rooms.set(room.policy.scope,room);}
    }

    function row(key,kind,title,detail,status,open){
        const Icon=icons[kind];
        return <li key={key}><button type="button" className="buildy-job-row" onClick={open}>
            <Icon size={21} aria-hidden="true"/><span><strong>{title}</strong><small>{detail}</small>{status && <small>{status}</small>}</span><ChevronRight size={17} aria-hidden="true"/>
        </button></li>;
    }
    const welcomes=directory.categories.filter(cat=>cat.destination);
    return <>
        {!data.canPost && <p role="status">{l('noSender')}</p>}
        {!welcomes.length&&!data.jobs.length && <p>{l('empty')}</p>}
        <ul className="buildy-job-list">
            {welcomes.map(cat=>row(cat.id,'welcome',t('buildyAdmin.welcome'),cat.name+' · '+scopes.get('room:'+cat.destination),
                l('onJoin'),()=>{
                    const target=cat.rooms.find(room=>room.id===cat.destination);
                    const scope=target?.policy.welcomeEn || target?.policy.welcomeEs ? target.policy.scope : cat.policy.scope;
                    openJob({job:'welcome',scope});
                }))}
            {data.jobs.map(job=>{
                const room=rooms.get(job.scope);
                const unavailable=!scopes.has(job.scope) || (room && room.staffOnly!==job.staffOnly) || job.pausedReason==='destination';
                let status=!job.enabled?l('paused'):l('enabled');
                if(unavailable)status=l('reviewTarget');
                else if(job.enabled && job.kind==='scheduled' && job.nextRunAt) status=t('buildyJobs.next',{date:date(job.nextRunAt)});
                else if(job.enabled && job.kind==='moderation') status=l('policyOnly');
                else if(job.enabled && job.kind==='reply') status=t('buildyJobs.matches',{phrase:job.phrase});
                const details=[l(job.kind),scopes.get(job.scope)||l('unavailable')];
                if(job.kind==='scheduled' && job.cron) {
                    const {repeat,time,day}=scheduleParts(job.cron);
                    if(repeat==='custom') details.push(job.cron);
                    else details.push((repeat==='weekly'?l(weekdays[Number(day)]):l('daily'))+' '+time);
                }
                return row(job.id,job.kind,job.name,details.join(' · '),status,()=>openJob({job:job.id}));
            })}
        </ul>
    </>;
}
