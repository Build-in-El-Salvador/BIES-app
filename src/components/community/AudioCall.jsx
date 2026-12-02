import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Bluetooth, Check, ChevronDown, Headphones, Mic, MicOff, Phone, PhoneOff, Smartphone, Volume2 } from 'lucide-react';
import { audioCallController } from '../../services/audioCall';
import { addBackHandler } from '../../utils/backHandlers';
import { STROKE } from '../../design/kit';
import Avatar from '../Avatar';
import InitialAvatar from '../InitialAvatar';
import './AudioCall.css';
import '../../design/areas/chat.css';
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

/** One of the call screen's round keys: an icon, its name for screen readers. */
function CallKey({icon: Icon, label, tone, ...props}) {
    return <button type="button" className={'lk-call-key' + (tone ? ' lk-' + tone : '')} aria-label={label} title={label} {...props}>
        <Icon strokeWidth={STROKE} aria-hidden="true" />
    </button>;
}

function CallPanel({call, controller}) {
    const { t } = useTranslation();
    const titleId = useId();
    const layer = useRef(null);
    const labels = {incoming:t('lkChat.call.incoming'), preparing:t('lkChat.call.preparing'), ringing:t('lkChat.call.ringing'), connecting:t('lkChat.call.connecting'), connected:t('lkChat.call.connected')};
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

    const outputName = selected?.kind === 'bluetooth' ? t('lkChat.call.bluetooth') : selected?.kind === 'speaker' ? t('lkChat.call.speaker')
        : selected?.kind === 'receiver' ? t('lkChat.call.earpiece') : selected?.kind === 'headset' ? t('lkChat.call.headset') : t('lkChat.call.audio');
    const routePicker = choosing && !ended && !canToggleSpeaker && <div className="call-routes" role="group" aria-label={t('lkChat.call.output')}>
        <strong>{t('lkChat.call.output')}</strong>
        {outputs.map(output => {
            const Icon = outputIcons[output.kind] || Headphones;
            return <button key={output.id} type="button" aria-pressed={output.id === selected?.id}
                onClick={() => { controller.selectRoute(output.id); setChoosing(false); }}>
                <Icon size={18}/><span>{output.label}</span>{output.id === selected?.id && <Check size={17}/>}
            </button>;
        })}
        {call.outputs?.canChoose && <button type="button" onClick={() => {controller.selectRoute(); setChoosing(false);}}>
            <Headphones size={18}/>{t('lkChat.call.chooseDevice')}</button>}
        {!outputs.length && !call.outputs?.canChoose && <p>{t('lkChat.call.deviceControls')}</p>}
    </div>;

    // The minimized bar's keys (in the app bar).
    const actions = ended ? <button className="call-done" type="button" onClick={controller.dismiss}>{t('lkChat.call.done')}</button> : <>
        {incoming ? <Control icon={Phone} label={t('lkChat.call.answer')} data-tone="answer" onClick={controller.answer}/> : <>
            <Control icon={call.muted ? MicOff : Mic} label={call.muted ? t('lkChat.call.unmute') : t('lkChat.call.mute')}
                aria-pressed={call.muted} disabled={!call.hasMic} onClick={controller.mute}/>
            {canToggleSpeaker ? <Control icon={Volume2} label={t('lkChat.call.speaker')} aria-pressed={selected.id === speaker.id}
                onClick={() => controller.selectRoute(selected.id === speaker.id ? receiver.id : speaker.id)}/> :
            <Control icon={OutputIcon} label={outputName}
                aria-label={t('lkChat.call.outputIs', { name: selected?.label || call.outputs?.label || t('lkChat.call.deviceAudio') })}
                aria-expanded={choosing} disabled={!call.hasMic} onClick={() => setChoosing(open => !open)}/>}
        </>}
        <Control icon={PhoneOff} label={incoming ? t('lkChat.call.decline') : t('lkChat.call.end')} data-tone="end" onClick={controller.end}/>
    </>;

    if (compact && !ended) {
        const strip = <div className="call-banner" role="group" aria-label={t('lkChat.call.controls')}>
            <div className="call-banner-inner" ref={compactBar} onKeyDown={event => {
                if (event.key === 'Escape' && choosing) {
                    setChoosing(false);
                    compactBar.current?.querySelector('[aria-expanded]')?.focus();
                }
            }}>
                <button type="button" className="call-banner-return" ref={banner}
                    aria-label={t('lkChat.call.returnTo', { name: call.name })} onClick={() => {
                        if (call.needsPlayback) void controller.play();
                        setChoosing(false); setCompact(false);
                    }}>
                    <Phone size={16} fill="currentColor" aria-hidden="true"/>
                    <span className="call-banner-details"><strong>{call.name}</strong>
                        {call.routeError ? <span role="alert" title={call.routeError}>{t('lkChat.call.switchFailed')}</span> :
                            call.needsPlayback ? <span role="status">{t('lkChat.call.tapToHear')}</span> :
                            call.micInterrupted ? <span role="status">{t('lkChat.call.micInterrupted')}</span> :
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

    // The design study's call screen: the title, then a dark stage with
    // the person, the state, round keys and a caption.
    const caption = incoming ? t('lkChat.call.answerOrDecline') : ended ? '' :
        (call.muted ? t('lkChat.call.muted') : t('lkChat.call.micOn')) + ' · ' + outputName;
    return createPortal(<CallLayer layer={layer} titleId={titleId} onEscape={ended ? controller.dismiss : minimize}>
        <div className="lk-call-bar">
            <button type="button" className="lk-key" onClick={ended ? controller.dismiss : minimize}
                aria-label={ended ? t('lkChat.call.close') : t('lkChat.call.minimize')} title={ended ? t('lkChat.call.close') : t('lkChat.call.minimize')}>
                <ChevronDown strokeWidth={STROKE} aria-hidden="true"/></button>
        </div>
        <div className="lk-page">
            <h1 className="lk-title" id={titleId}>{incoming ? t('lkChat.call.incomingTitle') : t('lkChat.call.title')}</h1>
            <div className="lk-callstage">
                <span className="lk-avatar lk-call-face"><Avatar src={call.avatar} size={72} fallback={<InitialAvatar name={call.name}/>} /></span>
                <h2>{call.name}</h2>
                <p><span role="status">{status}</span>{call.connectedAt && !ended && <> · <CallTime since={call.connectedAt}/></>}</p>
                {call.micInterrupted && !ended && <button type="button" className="lk-call-note" onClick={controller.restoreMicrophone}>{t('lkChat.call.reconnectMic')}</button>}
                {call.needsPlayback && <button type="button" className="lk-call-note" onClick={controller.play}>{t('lkChat.call.playAudio')}</button>}
                {ended ? <button type="button" className="lk-call-note" onClick={controller.dismiss}>{t('lkChat.call.done')}</button> :
                    <div className="lk-call-actions">
                        {incoming ? <CallKey icon={Phone} label={t('lkChat.call.answer')} onClick={controller.answer}/> : <>
                            <CallKey icon={call.muted ? MicOff : Mic} label={t('lkChat.call.toggleMic')} aria-pressed={call.muted} disabled={!call.hasMic} onClick={controller.mute}/>
                            {canToggleSpeaker ? <CallKey icon={Volume2} label={t('lkChat.call.toggleSpeaker')} aria-pressed={selected.id === speaker.id}
                                onClick={() => controller.selectRoute(selected.id === speaker.id ? receiver.id : speaker.id)}/> :
                                <CallKey icon={OutputIcon} label={t('lkChat.call.outputIs', { name: selected?.label || call.outputs?.label || t('lkChat.call.deviceAudio') })}
                                    aria-expanded={choosing} disabled={!call.hasMic} onClick={() => setChoosing(open => !open)}/>}
                        </>}
                        <CallKey icon={PhoneOff} tone="end" label={incoming ? t('lkChat.call.decline') : t('lkChat.call.end')} onClick={controller.end}/>
                    </div>}
                {caption && <small>{caption}</small>}
                {routePicker}
                {call.routeError && <p className="lk-call-error" role="alert">{call.routeError}</p>}
            </div>
        </div>
    </CallLayer>, document.body);
}

/** The call screen over the app: a dialog that takes the focus and gives Escape to minimize. */
function CallLayer({ layer, titleId, onEscape, children }) {
    const escape = useRef(onEscape);
    escape.current = onEscape;
    useEffect(() => {
        const trigger = document.activeElement;
        const first = ['.lk-call-actions button:not([disabled])', '.lk-call-note', '.lk-key'].map((sel) => layer.current?.querySelector(sel)).find(Boolean);
        first?.focus({ preventScroll: true });
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); escape.current(); } };
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('keydown', onKey);
            if (trigger?.isConnected) trigger.focus?.({ preventScroll: true });
        };
    }, [layer]);
    return <div ref={layer} className="lk-call-layer" role="dialog" aria-modal="true" aria-labelledby={titleId}>{children}</div>;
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
