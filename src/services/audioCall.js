import { communityApi } from './api';
import { createPoll } from '../utils/recoveringPoll';
import { getPlatform } from '../utils/platform';

const api='calls/';
const write=(path,body={})=>communityApi.write(api+path,body);
const normalize=sdp=>sdp.trimEnd()+'\r\n';

async function localSdp(pc, description) {
    await pc.setLocalDescription(description);
    if (pc.iceGatheringState!=='complete') await new Promise(resolve=>{
        const done=()=>{clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',changed);resolve();};
        const changed=()=>{if(pc.iceGatheringState==='complete' || pc.signalingState==='closed')done();};
        const timer=setTimeout(done,6500);
        pc.addEventListener('icegatheringstatechange',changed);
        changed();
    });
    if (!pc.localDescription?.sdp?.includes('a=candidate:')) throw Error('Could not find a network route for this call.');
    return pc.localDescription.sdp;
}
export function audioCallController(render, audio) {
    let current=null, stopped=false, native, nativeListener, registeredToken='', needsAction;
    let lastKeep=0, checkingNative=false, nativeChangedAgain=false;
    const calls = createPoll(async () => {
        if (document.hidden && !current && !needsAction) return null;
        await readCall();
        return current ? (current.phase === 'connected' ? 7000 : 2200) : 18000;
    });
    function update(call,phase) {
        if (stopped || call!==current) return;
        call.phase=phase;
        render({id:call.id,name:call.name,phase,muted:!!call.muted,needsPlayback:!!call.needsPlayback});
    }
    function clear(call, message, notifyPeer=false) {
        if (!call || call!==current) return;
        current=null;
        clearTimeout(call.deadline);clearTimeout(call.connectionTimer);clearTimeout(call.leaseTimer);
        call.stream?.getTracks().forEach(track=>track.stop());
        if (call.pc) {call.pc.onconnectionstatechange=null;call.pc.ontrack=null;call.pc.close();}
        if (audio) audio.srcObject=null;
        native?.finish({id:call.id}).catch(()=>{});
        if (notifyPeer) write(call.id+'/end').catch(()=>{});
        if (!stopped) render(message?{phase:'ended',name:call.name,message}:null);
    }
    function renewLease(call,ttl) {
        clearTimeout(call.leaseTimer);
        call.leaseTimer=setTimeout(()=>clear(call,'Call access expired.',true),Math.max(0,Math.min(100000,ttl)));
    }
    async function playback(call) {
        if (call!==current || !audio?.srcObject) return;
        try {await audio.play();call.needsPlayback=false;} catch {call.needsPlayback=true;}
        update(call,call.phase);
    }
    async function connect(call) {
        if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw Error('Audio calling is unavailable on this device.');
        const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
        if (call!==current) {stream.getTracks().forEach(t=>t.stop());throw Error('Call ended.');}
        call.stream=stream;
        const config=await communityApi.read(api+'ice',{peer:call.peer});
        if (call!==current) throw Error('Call ended.');
        const pc=new RTCPeerConnection(config);
        call.pc=pc;
        pc.ontrack=e=>{if(call===current){audio.srcObject=e.streams[0] || new MediaStream([e.track]);void playback(call);}};
        pc.onconnectionstatechange=()=>{
            if (call!==current) return;
            if (pc.connectionState==='connected') {clearTimeout(call.deadline);clearTimeout(call.connectionTimer);update(call,'connected');}
            if (pc.connectionState==='failed') clear(call,'The call could not connect on this network.',true);
            if (pc.connectionState==='disconnected') {
                clearTimeout(call.connectionTimer);
                call.connectionTimer=setTimeout(()=>clear(call,'The connection was lost.',true),12000);
            }
        };
        stream.getTracks().forEach(t=>pc.addTrack(t,stream));
        return pc;
    }
    const problem=e=>e?.name==='NotAllowedError'?'Allow microphone access to make or answer calls.':(e?.message || 'The call could not connect.');
    async function start({detail}) {
        if (current || stopped) return;
        const call=current={id:crypto.randomUUID(),peer:detail.peer,name:detail.name,outgoing:true};
        update(call,'preparing');
        try {
            const pc=await connect(call), offer=await localSdp(pc,await pc.createOffer());
            if (current!==call) return;
            call.submitted=true;
            await communityApi.write('calls',{id:call.id,peer:call.peer,offer});
            if (current!==call) {await write(call.id+'/end');return;}
            call.published=true;update(call,'ringing');
            call.deadline=setTimeout(()=>clear(call,'No answer.',true),52000);
            calls.wake();
        } catch(e) {clear(call,problem(e),call.submitted);}
    }
    async function answer(fromNative=false) {
        const call=current;
        if (!call || call.phase!=='incoming') return;
        if (!fromNative && native) {
            if (call.requestingAnswer) return;
            call.requestingAnswer=true;
            try {
                const state=await native.snapshot();
                if (call!==current || call.phase!=='incoming') return;
                if (state.ring===call.id) {
                    await native.answer({id:call.id});
                    return;
                }
            } catch { /* The app can still answer an in-app invitation. */ }
            finally {call.requestingAnswer=false;}
        }
        if (call!==current || call.phase!=='incoming') return;
        update(call,'connecting');
        try {
            const pc=await connect(call);
            await pc.setRemoteDescription({type:'offer',sdp:normalize(call.offer)});
            const value=await localSdp(pc,await pc.createAnswer());
            if (current!==call) return;
            await write(call.id+'/answer',{answer:value});
            if (current!==call) return;
            call.answered=true;
            renewLease(call,100000);
            native?.answered({id:call.id}).catch(()=>{});
            if (pc.connectionState!=='connected') call.deadline=setTimeout(()=>clear(call,'The call could not connect on this network.',true),25000);
            calls.wake();
        } catch(e) {clear(call,problem(e),e.status!==409);}
    }
    async function readCall() {
        try {
            const before=current, wasPublished=before?.published;
            const {call:remote}=await communityApi.read(api+'current');
            if (stopped || current!==before) return;
            if (needsAction && (!remote || remote.id!==needsAction.id)) {
                native?.finish({id:needsAction.id}).catch(()=>{});needsAction=null;
            }
            if (before && (!remote || remote.id!==before.id)) {
                if (wasPublished && before.phase!=='preparing') clear(before,before.phase==='ringing'?'Call ended or went unanswered.':'Call ended.');
                return;
            }
            if (!remote) return;
            if (!current) {
                if (remote.outgoing || remote.answer) return; // Another device is handling this call.
                current={...remote,published:true};
                update(current,'incoming');
                const ringing=current;
                ringing.deadline=setTimeout(()=>clear(ringing,'Missed call.'),Math.max(1,remote.validForMs ?? Date.parse(remote.expiresAt)-Date.now()));
            }
            const call=current;
            if (needsAction?.id===call.id) {
                const action=needsAction.action;needsAction=null;
                if (action==='end') {clear(call,null,true);return;}
                if (action==='answer') {clearTimeout(call.deadline);void answer(true);}
            }
            if (!remote.outgoing && remote.answer && call.phase==='incoming') {clear(call,null);return;}
            if (call.outgoing && call.pc && remote.answer && !call.pc.remoteDescription) {
                clearTimeout(call.deadline);
                update(call,'connecting');
                await call.pc.setRemoteDescription({type:'answer',sdp:normalize(remote.answer)});
                if (call===current && call.pc.connectionState!=='connected') call.deadline=setTimeout(()=>clear(call,'The call could not connect on this network.',true),25000);
            }
            if (remote.answer && call===current && call.pc) {
                renewLease(call,remote.validForMs ?? Date.parse(remote.expiresAt)-Date.now());
            }
            if (remote.answer && call===current && call.pc && Date.now()-lastKeep>25000) {
                await write(call.id+'/keep');lastKeep=Date.now();
            }
        } catch(e) {
            if(current && [401,403,404].includes(e.status)) clear(current,'Call access ended.');
            throw e;
        }
    }
    async function nativeState() {
        if (!native || stopped) return;
        if (checkingNative) {nativeChangedAgain=true;return;}
        checkingNative=true;
        try {
            const state=await native.snapshot({consumeAction:true});
            if (stopped) return;
            if (state.id && state.action) {needsAction={id:state.id,action:state.action};}
            if (state.ring && !state.action && !document.hidden) calls.wake();
            if (needsAction) calls.wake();
            if (state.token && state.token!==registeredToken) {await write('device',{token:state.token});registeredToken=state.token;}
        } catch { /* Foreground calls keep working while registration is offline. */ }
        finally {
            checkingNative=false;
            if (nativeChangedAgain) {nativeChangedAgain=false;void nativeState();}
        }
    }
    async function listenNative() {
        if (getPlatform()!=='ios' || !window.Capacitor?.isPluginAvailable?.('MemberCalls')) return;
        const {registerPlugin}=await import('@capacitor/core');
        if (stopped) return;
        native=registerPlugin('MemberCalls');
        nativeListener=await native.addListener('changed',nativeState);
        if (stopped) {nativeListener.remove();return;}
        await native.start();await nativeState();
    }
    const wake=()=>{if(!document.hidden){void nativeState();calls.wake();}};
    window.addEventListener('bies:start-audio-call',start);
    window.addEventListener('bies:call-changed',calls.wake);
    document.addEventListener('visibilitychange',wake);
    void listenNative().catch(()=>{});calls.wake();
    return {answer:()=>{if(current)clearTimeout(current.deadline);return answer();},end:()=>{if(current)clear(current,null,true);else render(null);},
        mute:()=>{if(current?.stream){current.muted=!current.muted;current.stream.getAudioTracks().forEach(t=>{t.enabled=!current.muted;});update(current,current.phase);}},
        play:()=>playback(current),
        close:()=>{stopped=true;calls.close();if(current)clear(current,null,true);
            nativeListener?.remove();document.removeEventListener('visibilitychange',wake);
            window.removeEventListener('bies:start-audio-call',start);window.removeEventListener('bies:call-changed',calls.wake);}};
}

