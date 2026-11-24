import { useState } from 'react';
import { Archive, ArrowLeft, ChevronRight, Plus } from 'lucide-react';
import { ChannelIconPicker } from './ChannelIcon';
import ChannelOrganizer from './ChannelOrganizer';
import ModerationSheet from '../moderation/ModerationSheet';
import { communityApi } from '../../services/api';

function Entry({ icon: Icon, name, onClick }) {
    return <button type="button" className="chat-manage-entry" onClick={onClick}><Icon size={17}/><span>{name}</span><ChevronRight size={16}/></button>;
}

export default function ManageChannels({ categories, rooms, archivedRooms, onClose, onSaved, initialForm }) {
    const [form,setForm]=useState(initialForm || null);
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [confirmShare,setConfirmShare]=useState(false);
    const edit=(kind, item={})=>{
        setError(''); setConfirmShare(false);
        setForm({name:'',topic:'',categoryId:categories[0]?.id,staffOnly:false,readOnly:false,archived:false,...item,kind});
    };
    const field=(key,value)=>setForm(old=>({...old,[key]:value}));
    const isRoom=form?.kind==='channels';
    const original=[...rooms,...archivedRooms].find(r=>r.id===form?.id);
    const widening=isRoom && original?.staffOnly && !form.staffOnly;
    async function move(kind,id,revision,target) {
        if (busy) return false;
        setBusy(true); setError('');
        try {
            await communityApi.write('manage/'+kind+'/'+id+'/move',{...target,revision});
            await onSaved();
            return true;
        } catch(err) {
            setError(err.message || 'Could not save the new order.');
            if (err.status===409) await onSaved().catch(()=>{});
            return false;
        } finally { setBusy(false); }
    }
    async function save(event) {
        event.preventDefault();
        if (busy) return;
        setBusy(true); setError('');
        try {
            const {kind,id,revision,name,position,categoryId,topic,staffOnly,readOnly,archived}=form;
            const body={name:name.trim(),...(id ? {revision} : {})};
            if (isRoom) {
                const append=!id || categoryId!==original?.categoryId;
                const placement=append ? Math.min(9999,rooms.reduce((max,r)=>r.categoryId===categoryId?Math.max(max,r.position):max,-1)+1) : position;
                Object.assign(body,{icon:form.icon ?? null,categoryId,position:placement,topic,staffOnly,readOnly,...(id ? {archived} : {})});
            }
            await communityApi.write('manage/'+kind+(id ? '/'+id : ''),body);
            await onSaved();
            setForm(null); setConfirmShare(false);
        } catch(err) {setError(err.message || 'Could not save changes.');}
        finally {setBusy(false);}
    }
    const title=form ? (form.id ? 'Edit ' : 'New ')+(isRoom?'channel':'category') : 'Manage channels';
    return <ModerationSheet avoidKeyboard title={title} onClose={busy ? undefined : onClose}>
        <div className="chat-management">
        {form ? <form onSubmit={save} className="chat-admin-form">
            {isRoom && form.id && <button className="chat-organize-link" type="button" disabled={busy} onClick={()=>{setForm(null);setError('');}}><ArrowLeft size={16}/>Organize channels</button>}
            <label>Name<input autoComplete="off" required maxLength={isRoom?64:48} value={form.name} onChange={e=>field('name',e.target.value)} /></label>
            {isRoom && <>
                <ChannelIconPicker room={form} onChange={icon=>field('icon',icon)}/>
                <label>Topic<textarea rows={2} maxLength={500} value={form.topic} onChange={e=>field('topic',e.target.value)} placeholder="What belongs in this channel?" /></label>
                <label>Category<select value={form.categoryId} onChange={e=>field('categoryId',e.target.value)}>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
                <label>Who can see this channel?<select disabled={form.id==='staff'} value={form.staffOnly?'staff':'members'} onChange={e=>field('staffOnly',e.target.value==='staff')}><option value="members">All members</option><option value="staff">Admins and moderators</option></select></label>
                {widening && <label className="chat-admin-check"><input type="checkbox" required checked={confirmShare} onChange={e=>setConfirmShare(e.target.checked)}/>Share existing channel history with all members</label>}
                <label>Who can post?<select value={form.readOnly?'staff':'members'} onChange={e=>field('readOnly',e.target.value==='staff')}><option value="members">Everyone who can see the channel</option><option value="staff">Admins and moderators only</option></select></label>
            </>}
            {isRoom && form.id && <label className="chat-admin-check"><input type="checkbox" checked={form.archived} onChange={e=>field('archived',e.target.checked)}/>Archive channel and keep its history</label>}
            {error && <p role="alert">{error}</p>}
            <div className="chat-form-actions"><button type="button" className="mod-button secondary" disabled={busy} onClick={()=>{setForm(null);setError('');}}>Back</button><button className="mod-button primary" type="submit" disabled={busy || (widening&&!confirmShare)}>{busy?'Saving…':'Save'}</button></div>
        </form> : <>
            <div className="chat-form-actions"><button className="mod-button primary" disabled={busy} onClick={()=>edit('channels')}><Plus size={16}/>Channel</button><button className="mod-button secondary" disabled={busy} onClick={()=>edit('categories')}><Plus size={16}/>Category</button></div>
            {error && <p role="alert">{error}</p>}
            <ChannelOrganizer categories={categories} rooms={rooms} onEdit={edit} onMove={move} busy={busy}/>
            {archivedRooms.length>0 && <section><h3>Archived channels</h3>{archivedRooms.map(r=><Entry key={r.id} icon={Archive} name={r.name} onClick={()=>edit('channels',r)}/>)}</section>}
        </>}
        </div>
    </ModerationSheet>;
}
