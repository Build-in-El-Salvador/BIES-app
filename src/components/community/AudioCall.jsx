import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bluetooth, Check, ChevronDown, Headphones, Mic, MicOff, Phone, PhoneOff, Smartphone, Volume2, X } from 'lucide-react';
import { audioCallController } from '../../services/audioCall';
import { addBackHandler } from '../../utils/backHandlers';
import ModerationSheet from '../moderation/ModerationSheet';
import Avatar from '../Avatar';
import InitialAvatar from '../InitialAvatar';
import './AudioCall.css';

const labels = {incoming:'Incoming voice call', preparing:'Opening microphone…', ringing:'Calling…', connecting:'Connecting…', connected:'Voice call'};
const outputIcons = {speaker:Volume2, receiver:Smartphone, bluetooth:Bluetooth, headset:Headphones};

function CallTime({since}) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    const seconds = Math.max(0, Math.floor((now - since) / 1000));
    return <span className="call-time" role="timer">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>;
}

function Control({icon: Icon, label, ...props}) {
    return <button type="button" className="call-control" title={props['aria-label'] || label} aria-label={label} {...props}>
        <span className="call-control-icon"><Icon size={23} aria-hidden="true" /></span>
        <span className="call-control-label">{label}</span>
    </button>;
}

function CallPanel({call, controller}) {
    const [compact, setCompact] = useState(false);
    const [choosing, setChoosing] = useState(false);
    const banner = useRef(null);
    const compactBar = useRef(null);
    const ended = call.phase === 'ended';
    const incoming = call.phase === 'incoming';
    const status = call.message || labels[call.phase];
    const outputs = call.outputs?.routes || [];
    const selected = outputs.find(output => output.id === call.outputs?.selected);
    const receiver = outputs.find(output => output.kind === 'receiver');
    const speaker = outputs.find(output => output.kind === 'speaker');
    const canToggleSpeaker = selected && outputs.length === 2 && receiver && speaker;
    const OutputIcon = outputIcons[selected?.kind] || Volume2;
    const minimize = () => { setChoosing(false); setCompact(true); };
    useEffect(() => {
        if (!compact) return;
        if (ended) { controller.dismiss(); return; }
        banner.current?.focus({preventScroll:true});
    }, [compact, ended, controller]);
    useEffect(() => {
        if (choosing) return addBackHandler(() => setChoosing(false));
        if (!compact) return addBackHandler(ended ? controller.dismiss : minimize);
    }, [compact, ended, choosing, controller]);
    useEffect(() => {
        if (!compact || !choosing) return;
        const closeOutside = event => {
            if (!compactBar.current?.contains(event.target)) setChoosing(false);
        };
        document.addEventListener('pointerdown', closeOutside);
        document.addEventListener('focusin', closeOutside);
        return () => {
            document.removeEventListener('pointerdown', closeOutside);
            document.removeEventListener('focusin', closeOutside);
        };
    }, [compact, choosing]);

    const routePicker = choosing && !ended && !canToggleSpeaker && <div className="call-routes" role="group" aria-label="Audio output">
        <strong>Audio output</strong>
        {outputs.map(output => {
            const Icon = outputIcons[output.kind] || Headphones;
            return <button key={output.id} type="button" aria-pressed={output.id === selected?.id}
                onClick={() => { controller.selectRoute(output.id); setChoosing(false); }}>
                <Icon size={18}/><span>{output.label}</span>{output.id === selected?.id && <Check size={17}/>}
            </button>;
        })}
        {call.outputs?.canChoose && <button type="button" onClick={() => {controller.selectRoute(); setChoosing(false);}}>
            <Headphones size={18}/>Choose a device…</button>}
        {!outputs.length && !call.outputs?.canChoose && <p>Use your device’s audio controls to change the output.</p>}
    </div>;

    const actions = ended ? <button className="call-done" type="button" onClick={controller.dismiss}>Done</button> : <>
        {incoming ? <Control icon={Phone} label="Answer" data-tone="answer" onClick={controller.answer}/> : <>
            <Control icon={call.muted ? MicOff : Mic} label={call.muted ? 'Unmute' : 'Mute'}
                aria-pressed={call.muted} disabled={!call.hasMic} onClick={controller.mute}/>
            {canToggleSpeaker ? <Control icon={Volume2} label="Speaker" aria-pressed={selected.id === speaker.id}
                onClick={() => controller.selectRoute(selected.id === speaker.id ? receiver.id : speaker.id)}/> :
            <Control icon={OutputIcon} label={selected?.kind === 'bluetooth' ? 'Bluetooth' : selected?.kind === 'speaker' ? 'Speaker' : 'Audio'}
                aria-label={'Audio output, ' + (selected?.label || call.outputs?.label || 'Device audio')}
                aria-expanded={choosing} disabled={!call.hasMic} onClick={() => setChoosing(open => !open)}/>}
        </>}
        <Control icon={PhoneOff} label={incoming ? 'Decline' : 'End call'} data-tone="end" onClick={controller.end}/>
    </>;

    if (compact && !ended) {
        const strip = <div className="call-banner" role="group" aria-label="Call controls">
            <div className="call-banner-inner" ref={compactBar} onKeyDown={event => {
                if (event.key === 'Escape' && choosing) {
                    setChoosing(false);
                    compactBar.current?.querySelector('[aria-expanded]')?.focus();
                }
            }}>
                <button type="button" className="call-banner-return" ref={banner}
                    aria-label={'Return to call with ' + call.name} onClick={() => {
                        if (call.needsPlayback) void controller.play();
                        setChoosing(false); setCompact(false);
                    }}>
                    <Phone size={16} fill="currentColor" aria-hidden="true"/>
                    <span className="call-banner-details"><strong>{call.name}</strong>
                        {call.routeError ? <span role="alert" title={call.routeError}>Audio switch failed</span> :
                            call.needsPlayback ? <span role="status">Tap to hear call</span> :
                            call.micInterrupted ? <span role="status">Microphone interrupted</span> :
                            call.connectedAt ? <CallTime since={call.connectedAt}/> : <span>{status}</span>}
                    </span>
                    <ChevronDown size={14} aria-hidden="true"/>
                </button>
                {actions}
                {routePicker}
            </div>
        </div>;
        const slot = document.getElementById('navbar-call');
        return slot ? createPortal(strip, slot) : strip;
    }

    return <ModerationSheet title={<>
        <span className="call-avatar" aria-hidden="true"><Avatar src={call.avatar} size={76} fallback={<InitialAvatar name={call.name}/>} /></span>
        {call.name}
    </>} className="call-sheet" onClose={ended ? controller.dismiss : minimize}
        closeLabel={ended ? 'Close call details' : 'Minimize call'} closeIcon={ended ? X : ChevronDown}>
        <div className="call-status"><span role="status">{status}</span>{call.connectedAt && !ended && <CallTime since={call.connectedAt}/>}</div>
        {call.micInterrupted && !ended && <button type="button" className="call-play" onClick={controller.restoreMicrophone}>Reconnect microphone</button>}
        {call.needsPlayback && <button type="button" className="call-play" onClick={controller.play}>Play call audio</button>}
        <div className="call-tray">
            {routePicker}
            {call.routeError && <p className="call-error" role="alert">{call.routeError}</p>}
            <div className="call-actions">
                {actions}
            </div>
        </div>
    </ModerationSheet>;
}

export default function AudioCall() {
    const audio = useRef(null), controller = useRef(null);
    const [call, setCall] = useState(null);
    useEffect(() => {
        controller.current = audioCallController(setCall, audio.current);
        return () => controller.current.close();
    }, []);
    return <><audio ref={audio} autoPlay playsInline/>
        {call && <CallPanel key={call.id} call={call} controller={controller.current}/>}
    </>;
}
