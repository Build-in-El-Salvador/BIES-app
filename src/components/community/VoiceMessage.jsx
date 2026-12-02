import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Pause, Play } from 'lucide-react';
import { describeVoice } from '../../services/privateAttachment';
import Avatar from './ChatAvatar';
import { useLongPressMenu } from '../../hooks/useLongPressMenu';

const speeds = [1, 1.5, 2];
const emptyWaveform = '4'.repeat(32);
let requestedVoice;
let playingVoice;

function formatDuration(seconds) {
    return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

export default function VoiceMessage({ meta, name, avatar, file, url, loading, load, onMenu, onError }) {
    const audioRef = useRef(null);
    const hold = useLongPressMenu(onMenu);
    const [playing, setPlaying] = useState(false);
    const [speed, setSpeed] = useState(1);
    const [elapsed, setElapsed] = useState(0);
    const [mediaDuration, setMediaDuration] = useState(0);
    const [decoded, setDecoded] = useState({});
    const duration = mediaDuration || meta.duration || decoded.duration || 0;
    const waveform = meta.waveform || decoded.waveform || emptyWaveform;

    useEffect(() => {
        if (!file || (meta.waveform && meta.duration)) return;
        let active = true;
        describeVoice(file).then(result => { if (active) setDecoded(result); });
        return () => { active = false; };
    }, [file, meta.waveform, meta.duration]);

    useEffect(() => {
        const audio = audioRef.current;
        return () => {
            if (requestedVoice === audio) requestedVoice = null;
            if (playingVoice === audio) playingVoice = null;
            audio.pause();
        };
    }, []);

    const play = useCallback(audio => {
        audio.play().catch(error => {
            if (audioRef.current !== audio || requestedVoice !== audio) return;
            if (!['NotAllowedError', 'AbortError'].includes(error.name)) onError('This voice message could not be played.');
        });
    }, [onError]);

    useEffect(() => {
        const audio = audioRef.current;
        if (url && requestedVoice === audio) play(audio);
    }, [url, play]); // A tap before the encrypted file arrived requested playback.

    function toggle() {
        const audio = audioRef.current;
        if (loading) return;
        if (!audio.paused) {
            audio.pause();
            return;
        }
        requestedVoice = audio;
        onError('');
        if (url) play(audio);
        else load();
    }

    function start(event) {
        const audio = event.currentTarget;
        if (requestedVoice !== audio) {
            audio.pause();
            return;
        }
        if (playingVoice !== audio) playingVoice?.pause();
        playingVoice = audio;
        setPlaying(true);
    }

    function changeSpeed() {
        const next = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
        audioRef.current.playbackRate = next;
        setSpeed(next);
    }

    const Icon = loading ? Loader2 : playing ? Pause : Play;
    const progress = duration ? elapsed / duration : 0;
    return <div className="dm-voice" {...hold}>
        <button type="button" className="dm-voice-play" aria-label={playing ? 'Pause voice message' : 'Play voice message'}
            aria-keyshortcuts="Shift+F10" aria-busy={loading || undefined} onClick={toggle}>
            <Icon size={21} fill={loading ? 'none' : 'currentColor'} aria-hidden="true" />
        </button>
        <div className="dm-voice-track">
            <div className="dm-voice-wave">
                <div className="dm-voice-bars" aria-hidden="true">
                    {Array.from(waveform, (peak, index) => <span key={index}
                        style={{ height: 4 + parseInt(peak, 16) * 1.55 }}
                        className={index / waveform.length < progress ? 'dm-voice-played' : undefined} />)}
                </div>
                {url && duration > 0 && <input type="range" min={0} max={duration} step="any" value={Math.min(elapsed, duration)}
                    aria-label="Voice message position" aria-valuetext={formatDuration(elapsed)}
                    onChange={event => {
                        audioRef.current.currentTime = event.currentTarget.valueAsNumber;
                        setElapsed(audioRef.current.currentTime);
                    }} />}
            </div>
            <small>{duration || playing ? formatDuration(playing || elapsed ? elapsed : duration) : 'Voice message'}</small>
        </div>
        {playing ? <button type="button" className="dm-voice-speed" aria-label={`Playback speed ${speed}×, tap to change`} onClick={changeSpeed}>
            {speed}×
        </button> : <Avatar name={name} src={avatar} />}
        <audio ref={audioRef} src={url || undefined} preload="metadata" onPlay={start} onPause={() => setPlaying(false)}
            onEnded={() => { setPlaying(false); setElapsed(0); }}
            onTimeUpdate={event => setElapsed(event.currentTarget.ended ? 0 : event.currentTarget.currentTime)}
            onDurationChange={event => {
                const value = event.currentTarget.duration;
                if (Number.isFinite(value) && value > 0) setMediaDuration(value);
            }} />
    </div>;
}
