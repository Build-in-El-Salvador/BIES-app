import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { adminApi } from '../../services/api';
import BuildyJobs from './BuildyJobs';
import './AdminBuildy.css';

function PolicyEditor({entry, category, creating, onSaved, onCancel, reload, scopes}) {
    const { t } = useTranslation();
    const label = key => t('buildyAdmin.' + key);
    const {policy, inherited} = entry;
    const [changes, setChanges] = useState({});
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState('');
    const [language, setLanguage] = useState('welcomeEn');
    const isCategory = entry === category;
    const draft = {...policy, destination:category?.destination ?? '', ...changes};
    const dirty = Object.keys(changes).length > 0;
    function edit(key,value) {
        setChanges(previous => ({...previous,[key]:value}));
        setNotice('');
    }
    async function save(event) {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        try {
            const texts = {};
            for (const key of ['welcomeEn','welcomeEs']) {
                texts[key] = key in changes ? (changes[key].trim() === inherited[key] ? '' : changes[key].trim()) : policy[key];
            }
            const result = await adminApi.saveBuildy({scope:policy.scope,revision:policy.revision,...texts,instructions:draft.instructions,
                ...(isCategory && {destination:draft.destination})});
            onSaved(result);
        } catch (err) { setNotice(err.status === 409 ? 'conflict' : 'failed'); }
        finally { setBusy(false); }
    }
    const target = category?.rooms.find(room => room.id === draft.destination);
    return <form className="buildy-job-editor" onSubmit={save}>
        <fieldset className="buildy-policy-fields" disabled={busy} aria-labelledby="buildy-welcome-title">
            <h2 id="buildy-welcome-title">{label('welcome')}</h2>
            {isCategory && <label>{label('destination')}
                <select aria-label={label('destination')} required={creating} value={draft.destination} onChange={e=>edit('destination',e.target.value)}>
                    <option value="">{creating ? t('buildyJobs.choose') : label('off')}</option>
                    {category.rooms.filter(room=>!room.staffOnly && !room.readOnly).map(room=><option key={room.id} value={room.id}>#{room.name}</option>)}
                </select>
            </label>}
            {!isCategory && category && <p>{target?.id === entry.id ? label('here') :
                (target ? t('buildyAdmin.elsewhere',{channel:'#'+target.name}) : label('noDestination'))}</p>}
            <label>{label('language')}
                <select aria-label={label('language')} value={language} onChange={e=>setLanguage(e.target.value)}>
                    <option value="welcomeEn">English</option><option value="welcomeEs">Español</option>
                </select>
            </label>
            <label>{label('message')}
                <textarea aria-label={label('message')} maxLength={1000} rows={5}
                    value={changes[language] ?? entry.effective[language]} onChange={e=>edit(language,e.target.value)}/>
            </label>
            <small>{label('mention')}</small>
            {isCategory && target?.policy[language] && <p>{t('buildyAdmin.channelOverride',{channel:'#'+target.name})}</p>}
            {policy[language] && <button type="button" onClick={()=>edit(language,inherited[language])}>{label('inherit')}</button>}
        </fieldset>
        <details>
            <summary>{label('advanced')}</summary>
            {scopes(busy || dirty)}
            <fieldset className="buildy-policy-fields" disabled={busy} aria-labelledby="buildy-moderation-title">
                <h2 id="buildy-moderation-title">{label('moderation')}</h2>
                <p>{label('planned')}</p>
                {entry.rules?.map(rule=><div key={rule.id} className="buildy-example"><strong>{rule.name}</strong><p>{rule.body}</p></div>)}
                {inherited.instructions && <div className="buildy-example"><strong>{label('inheritedRules')}</strong><p>{inherited.instructions}</p></div>}
                <label>{label('instructions')}
                    <textarea aria-label={label('instructions')} maxLength={2000} rows={3} value={draft.instructions} placeholder={label('instructionExample')}
                        onChange={e=>edit('instructions',e.target.value)}/>
                </label>
            </fieldset>
        </details>
        {notice && <p role="alert">{label(notice)} {notice === 'conflict' && <button type="button" onClick={reload}>{label('reload')}</button>}</p>}
        <div className="buildy-actions"><button type="submit" className="btn-primary" disabled={!dirty || busy}>{t('buildyJobs.save')}</button>
            <button type="button" disabled={busy} onClick={onCancel}>{t('buildyJobs.cancel')}</button></div>
    </form>;
}

export default function AdminBuildy() {
    const { t } = useTranslation();
    const label = key => t('buildyAdmin.' + key);
    const [data,setData] = useState(null);
    const [error,setError] = useState(false);
    const [params,setParams] = useSearchParams();
    const navigate = useNavigate();
    const {state} = useLocation();
    const openJob = query=>setParams(query,{state:{fromBuildyJobs:true}});
    const selected = params.get('scope');
    const job = params.get('job');
    const creating = job === 'new';
    const type = params.get('type') || '';
    const welcome = !!selected || job === 'welcome' || (creating && type === 'welcome');
    const editing = !!job || welcome;
    const section = useRef(null);
    useLayoutEffect(()=>{
        window.scrollTo({top:0,behavior:'instant'});
        section.current?.closest('main')?.scrollTo({top:0,behavior:'instant'});
    },[editing,job]);
    const load = useCallback(async () => {
        setError(false);
        try { setData(await adminApi.buildy()); }
        catch { setError(true); }
    },[]);
    useEffect(()=>{load();},[load]);
    const cats = data?.categories || [];
    const available = cats.filter(cat=>!cat.destination && cat.rooms.some(room=>!room.staffOnly && !room.readOnly));
    const category = cats.find(cat=>cat.policy.scope===selected || cat.rooms.some(room=>room.policy.scope===selected));
    const entry = category?.rooms.find(room=>room.policy.scope===selected) || category || (selected==='default' && data?.community);
    const close = ()=>state?.fromBuildyJobs ? navigate(-1) : setParams({},{replace:true});
    function selectScope(scope) {
        setParams(creating ? {job:'new',type:'welcome',scope} : {job:'welcome',scope},{replace:true,state});
    }
    function scopes(disabled) {
        if(creating) return null;
        return <label>{label('scope')}<select aria-label={label('scope')} value={selected} disabled={disabled} onChange={e=>selectScope(e.target.value)}>
            <option value="default">{label('community')}</option>
            {cats.map(cat=><optgroup key={cat.id} label={cat.name}>
                <option value={cat.policy.scope}>{t('buildyAdmin.category',{name:cat.name})}</option>
                {cat.rooms.map(room=><option key={room.id} value={room.policy.scope}>#{room.name}</option>)}
            </optgroup>)}
        </select></label>;
    }
    return <section ref={section} className="admin-buildy">
        {editing && <button type="button" className="buildy-back" data-swipe-back onClick={close}><ArrowLeft size={18}/>{t('buildyJobs.jobs')}</button>}
        <div className="buildy-jobs-heading"><h1>{editing ? t('buildyJobs.'+(creating?'new':'edit')) : 'Buildy'}</h1>
            {data && !editing && <button type="button" className="btn btn-primary" onClick={()=>openJob({job:'new'})}>
                <Plus size={18} aria-hidden="true"/>{t('buildyJobs.new')}
            </button>}
        </div>
        {error && <p role="alert">{label('failed')} <button type="button" onClick={load}>{label('retry')}</button></p>}
        {!data && !error && <p role="status">{label('loading')}</p>}
        {data && creating && <label>{t('buildyJobs.type')}<select aria-label={t('buildyJobs.type')} value={type} onChange={e=>setParams({job:'new',type:e.target.value},{replace:true,state})}>
            <option value="" disabled>{t('buildyJobs.chooseType')}</option>
            {['scheduled','reply','moderation'].map(k=><option key={k} value={k}>{t('buildyJobs.'+k)}</option>)}
            <option value="welcome">{label('welcome')}</option>
        </select></label>}
        {data && !welcome && (!creating || type) && <BuildyJobs directory={data} newType={type} openJob={openJob} close={close}/>}
        {data && welcome && <>
            {creating && <label>{t('buildyJobs.category')}<select aria-label={t('buildyJobs.category')} value={selected || ''} onChange={e=>selectScope(e.target.value)}>
                <option value="" disabled>{t('buildyJobs.chooseCategory')}</option>
                {available.map(cat=><option key={cat.id} value={cat.policy.scope}>{cat.name}</option>)}
            </select></label>}
            {creating && !available.length && <p>{t('buildyJobs.noCategories')}</p>}
            {!creating && entry && <p className="buildy-scope-name">{entry===category ? category.name : (category ? '#'+entry.name : label('community'))}</p>}
            {entry && (!creating || available.includes(entry)) && <PolicyEditor key={entry.policy.scope+':'+entry.policy.revision}
                entry={entry} category={category} creating={creating} scopes={scopes} onCancel={close}
                onSaved={result=>{setData(result);close();}} reload={load}/>}
            {!creating && !entry && <p>{t('buildyJobs.missing')}</p>}
        </>}
    </section>;
}
