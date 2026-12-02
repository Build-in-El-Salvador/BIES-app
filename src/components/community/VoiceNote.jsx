// Voice note (the design study's `voice` screen): record, look at it, then
// send it as an encrypted voice attachment, or discard it. Reached from the
// Notes to self composer's microphone key, as in the study.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Mic, Send, Square, X } from 'lucide-react';
import { Btn, PageTitle, STROKE } from '../../design/kit';
import { describeVoice, encryptAttachment } from '../../services/privateAttachment';
import { prepareAttachment } from './PrivateMedia';
import { PageBack } from './CommunityPages';

const LIMIT = 180;
const FLAT = '2'.repeat(22);
const clock = (seconds) => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

/** The study's 22-bar wave (design-css.css 202-203); peaks are hex digits. */
function Wave({ peaks = FLAT }) {
    const bars = Array.from({ length: 22 }, (_, i) => parseInt(peaks[Math.floor(i * peaks.length / 22)] || '2', 16));
    return <div className="lk-wave" aria-hidden="true">{bars.map((h, i) => <i key={i} style={{ height: 3 + Math.round(h * 1.33) }} />)}</div>;
}

export default function VoiceNote({ owner, status, onSend, onBack }) {
    const { t } = useTranslation();
    const [phase, setPhase] = useState('idle');
    const [seconds, setSeconds] = useState(0);
    const [take, setTake] = useState(null);
    const [level, setLevel] = useState(FLAT);
    const [issue, setIssue] = useState('');
    const recorder = useRef(null), stream = useRef(null), timer = useRef(null), meter = useRef(null), live = useRef(true), prepared = useRef(null);

    function release() {
        clearInterval(timer.current);
        stream.current?.getTracks().forEach((track) => track.stop());
        stream.current = null;
        meter.current?.close().catch(() => {});
        meter.current = null;
    }
    useEffect(() => () => {
        live.current = false;
        if (recorder.current?.state === 'recording') { const rec = recorder.current; recorder.current = null; rec.stop(); }
        release();
    }, []);

    async function record() {
        if (phase !== 'idle') return;
        setIssue(''); setPhase('permission'); setTake(null); prepared.current = null;
        try {
            if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw Error(t('lkChat.voice.unavailable'));
            // Unlock Web Audio during the tap, before a permission prompt uses up the gesture.
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (AudioContext) { try { meter.current = new AudioContext(); meter.current.resume().catch(() => {}); } catch { /* metering is optional */ } }
            const media = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (!live.current) { media.getTracks().forEach((track) => track.stop()); return; }
            stream.current = media;
            const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find((type) => MediaRecorder.isTypeSupported(type));
            const rec = new MediaRecorder(media, mime ? { mimeType: mime } : undefined);
            recorder.current = rec;
            const chunks = [];
            rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
            rec.onerror = () => {
                if (recorder.current !== rec) return;
                recorder.current = null; release();
                if (live.current) { setIssue(t('lkChat.voice.stopped')); setPhase('idle'); }
            };
            rec.onstop = async () => {
                if (recorder.current !== rec) return;
                recorder.current = null; release();
                if (!live.current) return;
                const type = rec.mimeType.split(';')[0], ext = type === 'audio/mp4' ? 'm4a' : type === 'audio/ogg' ? 'ogg' : 'webm';
                const file = new File(chunks, 'Voice message.' + ext, { type });
                const details = await describeVoice(file);
                if (!live.current) return;
                setTake({ file, ...details });
                setPhase('recorded');
            };
            let analyser = null, samples = null;
            try {
                analyser = meter.current?.createAnalyser();
                if (analyser) { analyser.fftSize = 1024; meter.current.createMediaStreamSource(media).connect(analyser); samples = new Float32Array(analyser.fftSize); }
            } catch { analyser = null; }
            rec.start(500); setPhase('recording'); setSeconds(0);
            const start = Date.now();
            const heights = [];
            timer.current = setInterval(() => {
                const elapsed = (Date.now() - start) / 1000;
                setSeconds(Math.floor(elapsed));
                if (analyser) {
                    analyser.getFloatTimeDomainData(samples);
                    let energy = 0;
                    for (const value of samples) energy += value * value;
                    const db = 10 * Math.log10(energy / samples.length + 1e-12);
                    heights.push(Math.round(15 * Math.max(0, Math.min(1, (db + 55) / 45))).toString(16));
                    if (heights.length > 22) heights.shift();
                    setLevel(heights.join('').padStart(22, '2'));
                }
                if (elapsed >= LIMIT && rec.state === 'recording') rec.stop();
            }, 120);
        } catch (e) {
            release();
            if (live.current) { setPhase('idle'); setIssue(e.name === 'NotAllowedError' ? t('lkChat.voice.allowMic') : e.message); }
        }
    }
    function stop() { if (recorder.current?.state === 'recording') recorder.current.stop(); }
    function discard() {
        if (recorder.current?.state === 'recording') { const rec = recorder.current; recorder.current = null; rec.stop(); release(); }
        setTake(null); setPhase('idle'); setSeconds(0); setLevel(FLAT); prepared.current = null;
    }
    async function send() {
        if (!take || phase === 'sending' || status !== 'ready') return;
        setPhase('sending'); setIssue('');
        try {
            if (!prepared.current) prepared.current = await encryptAttachment(take.file, true, { duration: take.duration, waveform: take.waveform });
            prepared.current = await prepareAttachment(owner, take.file, prepared.current, {}, true, t('lkChat.uploadUnverified'));
            await onSend(prepared.current);
            if (live.current) onBack();
        } catch (e) {
            if (live.current) { setIssue(e.message || t('lkChat.sendFailed')); setPhase('recorded'); }
        }
    }

    const duration = take?.duration ? clock(take.duration) : clock(seconds);
    const line = phase === 'recording' ? t('lkChat.voice.recording', { time: clock(seconds) })
        : take ? t('lkChat.voice.recorded', { time: duration })
            : phase === 'permission' ? t('lkChat.voice.opening') : t('lkChat.voice.ready');
    return <div className="lk-page lk-chat-sub">
        <PageBack onBack={onBack} />
        <PageTitle title={t('lkChat.voiceNote')} lede={t('lkChat.voice.lede')} />
        <div className="lk-box lk-voice-box">
            <p className="lk-meta" role="status"><Mic strokeWidth={STROKE} aria-hidden="true" />{line}</p>
            <Wave peaks={take?.waveform ? take.waveform : phase === 'recording' ? level : FLAT} />
        </div>
        {issue && <p className="lk-chat-status" role="alert">{issue}</p>}
        <div className="lk-actions">
            {take ? <Btn icon={Send} onClick={send} disabled={phase === 'sending' || status !== 'ready'}>{phase === 'sending' ? t('lkChat.sending') : t('lkChat.voice.send')}</Btn>
                : phase === 'recording' ? <Btn icon={Square} onClick={stop}>{t('lkChat.voice.stop')}</Btn>
                    : <Btn icon={Mic} onClick={record} disabled={phase !== 'idle'}>{t('lkChat.voice.record')}</Btn>}
            <Btn variant="secondary" icon={X} onClick={take || phase === 'recording' ? discard : onBack} disabled={phase === 'sending'}>
                {take || phase === 'recording' ? t('lkChat.voice.discard') : t('lkChat.moderation.cancel')}</Btn>
        </div>
    </div>;
}
