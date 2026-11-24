import { useEffect, useState } from 'react';
import { Pin, PinOff, Trash2 } from 'lucide-react';
import { communityApi } from '../../services/api';
import ModerationSheet from '../moderation/ModerationSheet';

export function PinnedMessages({ room, onClose }) {
    const [messages,setMessages]=useState(null);
    const [error,setError]=useState(false);
    const [attempt,setAttempt]=useState(0);
    useEffect(()=>{
        let active=true;
        setError(false);
        communityApi.read('rooms/'+room.id+'/pins').then(r=>{if(active)setMessages(r.messages);}).catch(()=>{if(active)setError(true);});
        return ()=>{active=false;};
    },[room.id,attempt]);
    return <ModerationSheet title="Pinned messages" onClose={onClose}>
        {error ? <button className="mod-button secondary" onClick={()=>setAttempt(a=>a+1)}>Retry loading pins</button>
            : messages?.length ? <div className="chat-pin-list">{messages.map(m=><article key={m.id}><strong>{m.name}</strong><p>{m.content}</p></article>)}</div>
                : <p className="mod-muted">{messages ? 'No pinned messages in this channel.' : 'Loading pins…'}</p>}
    </ModerationSheet>;
}

export function ModerateMessage({ room,message,onSaved,onClose }) {
    const [confirm,setConfirm]=useState(false), [busy,setBusy]=useState(false), [error,setError]=useState('');
    async function apply(action) {
        setBusy(true);setError('');
        try {
            await communityApi.write('moderation/'+room.id+'/'+message.id,{action});
            await onSaved();
            onClose();
        } catch(e){setError(e.message || 'Could not update the message.');}
        finally {setBusy(false);}
    }
    return <ModerationSheet title={confirm?'Remove message?':'Message actions'} onClose={busy?undefined:onClose}>
        <article className="chat-message-preview"><strong>{message.name}</strong><p>{message.content}</p></article>
        {error && <p role="alert">{error}</p>}
        {confirm ? <>
            <p className="mod-muted">{message.parent?'This reply will be removed from the thread.':'This post and its replies will be removed from the channel.'}</p>
            <div className="chat-form-actions"><button className="mod-button secondary" disabled={busy} onClick={()=>setConfirm(false)}>Cancel</button><button className="mod-button danger" disabled={busy} onClick={()=>apply('remove')}>Remove message</button></div>
        </> : <div className="mod-actions">
            {!message.parent && <button className="mod-button secondary" disabled={busy} onClick={()=>apply(message.pinned?'unpin':'pin')}>{message.pinned?<PinOff size={16}/>:<Pin size={16}/>} {message.pinned?'Unpin message':'Pin message'}</button>}
            <button className="mod-button danger" disabled={busy} onClick={()=>setConfirm(true)}><Trash2 size={16}/> Remove message</button>
        </div>}
    </ModerationSheet>;
}
