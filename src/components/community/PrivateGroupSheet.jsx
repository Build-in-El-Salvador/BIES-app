import { useRef, useState } from 'react';
import { Users } from 'lucide-react';
import ModerationSheet from '../moderation/ModerationSheet';

export default function PrivateGroupSheet({group,people,ownPubkey,onCreate,onMembership,onClose}) {
    const [name,setName]=useState('');
    const [friends,setFriends]=useState([]);
    const [busy,setBusy]=useState(false);
    const [confirm,setConfirm]=useState(false);
    const [error,setError]=useState('');
    const attempt=useRef(null);
    const eligible=people.filter(p=>!p.group && p.id!==ownPubkey && p.following && p.followsYou);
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
    return <ModerationSheet className="community-context-sheet" title={group ? group.name : 'New private group'} onClose={busy ? undefined : onClose}>
        {!group ? <form className="dm-group-form" onSubmit={e=>{e.preventDefault();save('create');}}>
            <label>Group name<input value={name} maxLength={64} required autoComplete="off" onChange={e=>setName(e.target.value)}/></label>
            <fieldset disabled={busy}><legend>Invite friends</legend>
                {eligible.map(p=><label key={p.id}><input type="checkbox" checked={friends.includes(p.id)}
                    disabled={friends.length>=11 && !friends.includes(p.id)}
                    onChange={e=>setFriends(prior=>e.target.checked?[...prior,p.id]:prior.filter(id=>id!==p.id))}/>{p.name}</label>)}
                {!eligible.length && <p className="mod-muted">Follow each other to invite a friend.</p>}
            </fieldset>
            <p className="mod-muted">Invite up to 11 friends. Each can read messages sent after they join.</p>
            <button className="mod-button" type="submit" disabled={busy || !name.trim() || !friends.length}>{busy?'Creating…':'Create group'}</button>
        </form> : <>
            {invited && group.founder && <p className="mod-muted">Invited by {people.find(p=>p.id===group.founder)?.name || 'a friend'}</p>}
            <ul className="dm-roster">{group.participants.map(p=><li key={p.id}>
                <span>{p.id===ownPubkey?'You':people.find(person=>person.id===p.id)?.name || 'Member'}</span>
                <small>{p.state==='invited'?'Invited':'Joined'}</small>
            </li>)}</ul>
            {invited && <><p className="mod-muted">Join to receive new messages in this group.</p>
                <button className="mod-button" disabled={busy} onClick={()=>save('join')}><Users size={17}/>Join group</button></>}
            {confirm && <p className="mod-muted">Leaving removes this group from your inbox and stops new messages.</p>}
            <button className="mod-button secondary" disabled={busy} onClick={()=>{
                if (!invited && !confirm) setConfirm(true); else save('leave');
            }}>{invited?'Decline invitation':confirm?'Confirm leave':'Leave group'}</button>
        </>}
        {error && <p role="alert" className="pilot-status">{error}</p>}
    </ModerationSheet>;
}
