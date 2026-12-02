import { watchCallAudioRoutes } from './callAudioRoutes';
import { communityApi } from './api';
import { createPoll } from '../utils/recoveringPoll';
import { getPlatform } from '../utils/platform';

const api='calls/';
const displayName = value => {
    const name = value?.trim();
    return name && !/^(?:nostr:|npub1[0-9a-z]+|[0-9a-f]{64}$|[0-9a-f]{8,}(?:…|\.{3}))/i.test(name) ? name : 'BIES member';
};
const write=(path,body={})=>communityApi.write(api+path,body);
const normalize=sdp=>sdp.trimEnd()+'\r\n';
const openMicrophone = () => navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
const micInterrupted = track => track?.muted || track?.readyState === 'ended';

async function localSdp(pc, description) {
    await pc.setLocalDescription(description);
    if (pc.iceGatheringState !== 'complete') await new Promise(resolve => {
        // Signaling sends SDP once. Give slow TURN allocations (including TCP)
        // time to arrive before sending an offer or answer with only LAN addresses.
        const needsRelay = pc.getConfiguration().iceServers?.some(server =>
            [server.urls].flat().some(url => /^turns?:/i.test(url)));
        let initialWaitOver = false;
        const finish = () => {
            clearTimeout(initialTimer);
            clearTimeout(relayTimer);
            pc.removeEventListener('icegatheringstatechange', check);
            pc.removeEventListener('icecandidate', check);
            resolve();
        };
        const check = () => {
            if (pc.iceGatheringState === 'complete' || pc.signalingState === 'closed' ||
                (initialWaitOver && (!needsRelay || / typ relay\b/.test(pc.localDescription?.sdp)))) finish();
        };
        const initialTimer = setTimeout(() => { initialWaitOver = true; check(); }, 6500);
        const relayTimer = needsRelay ? setTimeout(finish, 15000) : undefined;
        pc.addEventListener('icegatheringstatechange', check);
        pc.addEventListener('icecandidate', check);
        check();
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
        render({id:call.id, name:call.name, avatar:call.avatar, phase, muted:!!call.muted, hasMic:!!call.stream,
            connectedAt:call.connectedAt, outputs:call.outputs, routeError:call.routeError, needsPlayback:!!call.needsPlayback, micInterrupted:!call.muted && !!micInterrupted(call.sender?.track)});
    }
    function clear(call, message, notifyPeer=false) {
        if (!call || call!==current) return;
        current=null;
        call.routing?.close();
        clearTimeout(call.deadline);clearTimeout(call.connectionTimer);clearTimeout(call.leaseTimer);
        clearTimeout(call.micTimer);
        call.unwatchMic?.();
        call.stream?.getTracks().forEach(track=>track.stop());
        if (call.remoteTrack) call.remoteTrack.onunmute = null;
        if (call.pc) {call.pc.onconnectionstatechange=null;call.pc.ontrack=null;call.pc.close();}
        if (audio) audio.srcObject=null;
        native?.finish({id:call.id}).catch(()=>{});
        if (notifyPeer) write(call.id+'/end').catch(()=>{});
        if (!stopped) render(message?{id:call.id,phase:'ended',name:call.name,avatar:call.avatar,message}:null);
    }
    function renewLease(call,ttl) {
        clearTimeout(call.leaseTimer);
        call.leaseTimer=setTimeout(()=>clear(call,'Call access expired.',true),Math.max(0,Math.min(100000,ttl)));
    }
    async function playback(call) {
        if (!call || call!==current || !audio?.srcObject) return;
        try {await audio.play();call.needsPlayback=false;} catch {call.needsPlayback=audio.paused;}
        update(call,call.phase);
    }
    function playbackPaused() {
        if (current?.remoteTrack && audio.srcObject && audio.paused) {
            current.needsPlayback = true;
            update(current, current.phase);
        }
    }
    function watchMicrophone(call, track) {
        const check = () => {
            if (call !== current) return;
            update(call, call.phase);
            scheduleMicrophoneRecovery(call);
        };
        for (const event of ['mute', 'unmute', 'ended']) track.addEventListener(event, check);
        call.unwatchMic = () => {
            for (const event of ['mute', 'unmute', 'ended']) track.removeEventListener(event, check);
        };
    }
    function scheduleMicrophoneRecovery(call) {
        if (!call) return;
        clearTimeout(call.micTimer);
        if (call.phase === 'connected' && !call.muted && micInterrupted(call.sender?.track)) {
            // Give the OS a chance to resume the existing input after a route change.
            call.micTimer = setTimeout(() => { void restoreMicrophone(call); }, 1200);
        }
    }
    async function restoreMicrophone(call) {
        const previous = call?.sender?.track;
        if (!call || call !== current || call.muted || call.recoveringMic || !micInterrupted(previous)) return;
        call.recoveringMic = true;
        let replacement;
        try {
            replacement = await openMicrophone();
            const track = replacement.getAudioTracks()[0];
            if (!track || track.readyState === 'ended' || call !== current || !micInterrupted(previous)) return;
            track.enabled = !call.muted;
            await call.sender.replaceTrack(track);
            if (call !== current) return;
            track.enabled = !call.muted;
            call.unwatchMic();
            call.stream.getTracks().forEach(old => old.stop());
            call.stream = replacement;
            replacement = null;
            watchMicrophone(call, track);
        } catch { /* The call panel offers another attempt while the microphone is interrupted. */ }
        finally {
            replacement?.getTracks().forEach(track => track.stop());
            call.recoveringMic = false;
            update(call, call.phase);
        }
    }
    async function connect(call, systemCall) {
        if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw Error('Audio calling is unavailable on this device.');
        if (systemCall) {
            try { await native.waitForAudio({id:call.id}); }
            catch (error) { if (error.code !== 'UNIMPLEMENTED') throw error; }
        }
        if (call !== current) throw Error('Call ended.');
        const stream=await openMicrophone();
        if (call!==current) {stream.getTracks().forEach(t=>t.stop());throw Error('Call ended.');}
        call.stream=stream;
        const mic = stream.getAudioTracks()[0];
        if (!mic || mic.readyState === 'ended') throw Error('No active microphone is available for this call.');
        stream.getAudioTracks().forEach(track => { track.enabled = !call.muted; });
        call.routing = watchCallAudioRoutes(call.id, audio, outputs => {
            call.outputs = outputs;
            update(call, call.phase);
        });
        update(call, call.phase);
        const config=await communityApi.read(api+'ice',{peer:call.peer});
        if (call!==current) throw Error('Call ended.');
        const pc=new RTCPeerConnection(config);
        call.pc=pc;
        pc.ontrack = ({track}) => {
            if (call !== current || track.kind !== 'audio') return;
            if (call.remoteTrack) call.remoteTrack.onunmute = null;
            call.remoteTrack = track;
            audio.srcObject = new MediaStream([track]);
            track.onunmute = () => { void playback(call); };
            void playback(call);
        };
        pc.onconnectionstatechange=()=>{
            if (call!==current) return;
            if (pc.connectionState==='connected') {
                clearTimeout(call.deadline); clearTimeout(call.connectionTimer);
                if (!call.connectedAt) {
                    call.connectedAt = Date.now();
                    if (call.outgoing) native?.connected({id:call.id}).catch(()=>{});
                }
                update(call,'connected');
                scheduleMicrophoneRecovery(call);
            }
            if (pc.connectionState==='failed') clear(call,'The call could not connect on this network.',true);
            if (pc.connectionState==='disconnected') {
                clearTimeout(call.connectionTimer);
                call.connectionTimer=setTimeout(()=>clear(call,'The connection was lost.',true),12000);
            }
        };
        call.sender = pc.addTrack(mic, stream);
        watchMicrophone(call, mic);
        return pc;
    }
    const problem=e=>e?.name==='NotAllowedError'?'Allow microphone access to make or answer calls.':(e?.message || 'The call could not connect.');
    async function start({detail}) {
        if (current || stopped) return;
        const call=current={id:crypto.randomUUID(),peer:detail.peer,name:displayName(detail.name),avatar:detail.avatar,outgoing:true};
        update(call,'preparing');
        try {
            await nativeReady;
            if (current !== call) return;
            let systemCall = false;
            if (native) {
                try {
                    await native.startOutgoing({id:call.id, name:call.name});
                    systemCall = true;
                }
                catch (e) {
                    if (e.code !== 'UNIMPLEMENTED' && e.code !== 'CALLKIT_UNAVAILABLE') throw e;
                }
                if (current !== call) { native.finish({id:call.id}).catch(()=>{}); return; }
            }
            const pc=await connect(call, systemCall), offer=await localSdp(pc,await pc.createOffer());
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
                await native.answer({id:call.id, name:call.name});
                return;
            } catch { /* The app can still answer an in-app invitation. */ }
            finally {call.requestingAnswer=false;}
        }
        if (call!==current || call.phase!=='incoming') return;
        update(call,'connecting');
        try {
            const pc=await connect(call, fromNative);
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
                current={...remote,name:displayName(remote.name),published:true};
                update(current,'incoming');
                const ringing=current;
                ringing.deadline=setTimeout(()=>clear(ringing,'Missed call.'),Math.max(1,remote.validForMs ?? Date.parse(remote.expiresAt)-Date.now()));
            }
            const call=current;
            const name = displayName(remote.name);
            if ((name !== 'BIES member' && call.name !== name) || (remote.avatar && remote.avatar !== call.avatar)) {
                if (name !== 'BIES member') call.name = name;
                call.avatar = remote.avatar || call.avatar;
                update(call,call.phase);
            }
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
            if (current && state.ring === current.id && state.audioActivation > (current.audioActivation || 0)) {
                current.audioActivation = state.audioActivation;
                scheduleMicrophoneRecovery(current);
                void playback(current);
            }
            if (current && state.ring === current.id && state.muteRevision > (current.muteRevision || 0)) {
                current.muteRevision = state.muteRevision;
                setMute(current, state.muted);
            }
            if (current && state.action === 'end' && state.id === current.id) clear(current, null, current.submitted || current.published);
            else if (state.id && state.action) needsAction={id:state.id,action:state.action};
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
        await native.start();
        void nativeState();
    }
    const wake = () => {
        if (document.hidden) return;
        if (audio?.paused) void playback(current);
        scheduleMicrophoneRecovery(current);
        void nativeState();
        calls.wake();
    };
    window.addEventListener('bies:start-audio-call',start);
    window.addEventListener('bies:call-changed',calls.wake);
    document.addEventListener('visibilitychange',wake);
    audio?.addEventListener('pause',playbackPaused);
    const nativeReady = listenNative().catch(()=>{});
    calls.wake();
    function setMute(call, muted) {
        call.muted = muted;
        call.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
        update(call, call.phase);
        scheduleMicrophoneRecovery(call);
    }
    return {restoreMicrophone:()=>restoreMicrophone(current),answer:()=>{if(current)clearTimeout(current.deadline);return answer();},end:()=>{if(current)clear(current,null,true);else render(null);},
        dismiss:()=>{if(!current) render(null);},
        mute:()=>{
            if (!current?.stream) return;
            setMute(current, !current.muted);
            native?.setMuted({id:current.id, muted:current.muted}).catch(()=>{});
        },
        selectRoute:async route=>{
            const call = current;
            if (!call?.routing) return;
            call.routeError = '';
            try { await call.routing.select(route); }
            catch (error) { if (error.name !== 'AbortError') call.routeError = 'Could not switch audio. Check that the device is connected.'; }
            update(call, call.phase);
        },
        play:()=>playback(current),
        close:()=>{stopped=true;calls.close();if(current)clear(current,null,true);
            nativeListener?.remove();document.removeEventListener('visibilitychange',wake);
            audio?.removeEventListener('pause',playbackPaused);
            window.removeEventListener('bies:start-audio-call',start);window.removeEventListener('bies:call-changed',calls.wake);}};
}

