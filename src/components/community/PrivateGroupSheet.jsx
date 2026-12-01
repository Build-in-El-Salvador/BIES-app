import { Link } from 'react-router-dom';
import { useRef, useState } from 'react';
import { Info, Users } from 'lucide-react';
import { useModerationDialogs } from '../moderation/useModerationDialogs';
import { AttachmentMessage } from './PrivateMedia';
import ModerationSheet from '../moderation/ModerationSheet';

export default function PrivateGroupSheet({group,people,ownPubkey,messages = [],messageButton,onCreate,onMembership,onClose}) {
    const [name,setName]=useState('');
    const [friends,setFriends]=useState([]);
    const [busy,setBusy]=useState(false);
    const [confirm,setConfirm]=useState(false);
    const [error,setError]=useState('');
    const [search,setSearch]=useState('');
    const [adding,setAdding]=useState(false);
    const [showRoles,setShowRoles]=useState(false);
    const {dialogs,openReport}=useModerationDialogs();
    const attempt=useRef(null);
    const eligible=people.filter(p=>!p.group && p.id!==ownPubkey && p.following && p.followsYou && !group?.participants.some(m=>m.id===p.id))
        .sort((a,b)=>a.name.localeCompare(b.name));
    const invited=group?.state==='invited';
    async function save(action) {
        if (busy) return;
        setBusy(true);setError('');
        try {
            if (action==='create') {
                const selection=JSON.stringify([name.trim(),friends]);
                if (selection!==attempt.current?.selection) attempt.current={selection,nonce:crypto.randomUUID()};
                await onCreate({nonce:attempt.current.nonce,name:name.trim(),friends});
            } else await onMembership(group,action);
            onClose();
        } catch(e) {setError(e.message || 'Could not update this group. Try again.');}
        finally {setBusy(false);}
    }
    const friendsList = <><input type="search" aria-label="Search friends" placeholder="Search friends" value={search} onChange={e=>setSearch(e.target.value)}/>
        {eligible.filter(p=>p.name.toLowerCase().includes(search.trim().toLowerCase())).map(p=><label className="luma-pin" key={p.id}>{p.name}<input type="checkbox" checked={friends.includes(p.id)} onChange={()=>setFriends(old=>old.includes(p.id)?old.filter(k=>k!==p.id):[...old,p.id])}/></label>)}</>;
    async function change(action,data) {
        setBusy(true);setError('');
        try {await onMembership(group,action,data);setAdding(false);setFriends([]);}
        catch(e){setError(e.message);}
        finally{setBusy(false);}
    }
    return <><ModerationSheet className="luma-top-sheet" title={group ? group.name : 'New private group'} onClose={busy ? undefined : onClose}>
        {!group ? <form className="dm-group-form" onSubmit={e=>{e.preventDefault();save('create');}}>
            <label>Group name<input value={name} maxLength={64} required autoComplete="off" onChange={e=>setName(e.target.value)}/></label>
            <fieldset disabled={busy}><legend>Invite friends</legend>
                {friendsList}
            {!eligible.length && <p className="mod-muted">Follow each other to invite a friend.</p>}
            </fieldset>
            <p className="mod-muted">Invite up to 11 friends. Each can read messages sent after they join.</p>
            <button className="mod-button" type="submit" disabled={busy || !name.trim() || !friends.length}>{busy?'Creating…':'Create group'}</button>
        </form> : <>
            {invited && group.founder && <p className="mod-muted">Invited by {people.find(p=>p.id===group.founder)?.name || 'a friend'}</p>}
            <div className="luma-pins-head"><h3>Members</h3><button aria-label="About group roles" aria-expanded={showRoles} onClick={()=>setShowRoles(!showRoles)}><Info size={18}/></button></div>
            {showRoles && <p>Owners manage roles and invite people. Admins can invite people. Members can chat and share files.</p>}
            <ul className="dm-roster">{group.participants.map(p=>{
                const member=people.find(person=>person.id===p.id);
                return <li key={p.id}>{member?.userId ? <Link to={'/builder/'+member.userId}>{member.name}</Link> : <span>{member?.name || 'Member'}</span>}
                {group.role==='owner' && p.state==='joined' ? <select aria-label={'Role for '+(member?.name || 'member')} value={p.role} disabled={busy} onChange={e=>change('role',{person:p.id,role:e.target.value})}>
                    <option value="owner">Owner</option><option value="admin">Admin</option><option value="member">Member</option>
                </select> : <small>{p.state==='invited'?'Invited':p.role}</small>}</li>;
            })}</ul>
            {!invited && ['admin','owner'].includes(group.role) && <>
                <button className="community-menu-item" onClick={()=>setAdding(!adding)}>Add members</button>
                {adding && <div>{friendsList}<button className="mod-button" disabled={busy||!friends.length} onClick={()=>change('invite',{friends})}>Invite selected</button></div>}
            </>}
            <h3>Shared media and files</h3>
            {messages.length ? messages.map(m=><AttachmentMessage button={messageButton} key={m.id} owner={ownPubkey} message={m} name={m.name}/>) : <p>No shared files yet.</p>}
            <button className="community-menu-item" onClick={()=>openReport({type:'group',id:group.id},{name:group.name})}>Report group</button>
            {invited && <><p className="mod-muted">Join to receive new messages in this group.</p>
                <button className="mod-button" disabled={busy} onClick={()=>save('join')}><Users size={17}/>Join group</button></>}
            {confirm && <p className="mod-muted">Leaving removes this group from your inbox and stops new messages.</p>}
            <button className="mod-button secondary" disabled={busy} onClick={()=>{
                if (!invited && !confirm) setConfirm(true); else save('leave');
            }}>{invited?'Decline invitation':confirm?'Confirm leave':'Leave group'}</button>
        </>}
        {error && <p role="alert" className="pilot-status">{error}</p>}
    </ModerationSheet>{dialogs}</>;
}
