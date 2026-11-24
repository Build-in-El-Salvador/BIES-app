import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Phone, PhoneOff } from 'lucide-react';
import { audioCallController } from '../../services/audioCall';
import ModerationSheet from '../moderation/ModerationSheet';

const labels={incoming:'Incoming audio call',preparing:'Opening microphone…',ringing:'Calling…',connecting:'Connecting…',connected:'Audio call'};
export default function AudioCall() {
    const audio=useRef(null), ctl=useRef(null), [state,setState]=useState(null);
    useEffect(()=>{ctl.current=audioCallController(setState,audio.current);return ()=>ctl.current?.close();},[]);
    return <><audio ref={audio} autoPlay playsInline/>
        {state && <ModerationSheet title={state.name} className="community-context-sheet" onClose={state.phase==='ended'?()=>ctl.current.end():undefined}>
            <p className="community-menu-note" role="status">{state.message || labels[state.phase]}</p>
            <div className="community-menu-group">
                {state.phase==='incoming' && <button className="community-menu-item" onClick={()=>ctl.current.answer()}><Phone size={20}/>Answer</button>}
                {state.phase==='connected' && <button className="community-menu-item" onClick={()=>ctl.current.mute()}>
                    {state.muted?<MicOff size={20}/>:<Mic size={20}/>} {state.muted?'Unmute':'Mute'}</button>}
                {state.needsPlayback && <button className="community-menu-item" onClick={()=>ctl.current.play()}>Play call audio</button>}
                <button className="community-menu-item" onClick={()=>ctl.current.end()}><PhoneOff size={20}/>
                    {state.phase==='ended'?'Done':state.phase==='incoming'?'Decline':'End call'}</button>
            </div>
        </ModerationSheet>}
    </>;
}

