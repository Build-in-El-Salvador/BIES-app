import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, PenLine, RotateCcw, ScanLine } from 'lucide-react';
import ModerationSheet from './moderation/ModerationSheet';
import { Btn, PageTitle } from '../design/kit';
import './wallet/ScanPayment.css';

/** `page` ({ lede }): the member app's page (the design study's scan) instead of a sheet. */
export default function QrScanner({ title, scanningHint, unsupportedHint, parse, onClose, onRead, onEnter, page }) {
    const es = useTranslation().i18n.language.startsWith('es');
    const video = useRef(null);
    const [state, setState] = useState('starting');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let active = true, stream, frame;
        const stop = () => {
            active = false;
            cancelAnimationFrame(frame);
            stream?.getTracks().forEach(track => track.stop());
        };
        const hidden = () => { if (document.hidden) { stop(); onClose(); } };
        document.addEventListener('visibilitychange', hidden);
        async function start() {
            try {
                if (!navigator.mediaDevices?.getUserMedia) throw new Error('unavailable');
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
                });
                if (!active) { stop(); return; }
                const element = video.current;
                element.srcObject = stream;
                await element.play();
                const { default: decode } = await import('jsqr');
                if (!active) return;
                const canvas = document.createElement('canvas');
                const context = canvas.getContext('2d', { willReadFrequently: true });
                if (!context) throw new Error('unavailable');
                let last = -Infinity;
                setState('scanning');
                const scan = now => {
                    if (!active) return;
                    if (now - last >= 130 && element.readyState >= 2 && element.videoWidth) {
                        last = now;
                        const scale = Math.min(1, 800 / Math.max(element.videoWidth, element.videoHeight));
                        const width = Math.round(element.videoWidth * scale), height = Math.round(element.videoHeight * scale);
                        if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
                        context.drawImage(element, 0, 0, width, height);
                        const code = decode(context.getImageData(0, 0, width, height).data, width, height);
                        if (code) {
                            const destination = parse(code.data);
                            if (destination) { stop(); onRead(destination); return; }
                            setState('unsupported');
                        }
                    }
                    frame = requestAnimationFrame(scan);
                };
                frame = requestAnimationFrame(scan);
            } catch (err) {
                if (!active) return;
                stop();
                setState(err.name === 'NotAllowedError' ? 'denied' : 'unavailable');
            }
        }
        start();
        return () => { stop(); document.removeEventListener('visibilitychange', hidden); };
    }, [attempt, onClose, onRead, parse]);
    const error = state === 'unavailable' || state === 'denied';
    const hints = es ? {
        starting: 'Abriendo la cámara…', scanning: scanningHint,
        denied: 'Permite el acceso a la cámara en los ajustes del dispositivo.', unavailable: 'La cámara no está disponible.',
        unsupported: unsupportedHint,
    } : {
        starting: 'Opening camera…', scanning: scanningHint,
        denied: 'Allow camera access in your device settings.', unavailable: 'The camera is unavailable.',
        unsupported: unsupportedHint,
    };
    const retry = () => { setState('starting'); setAttempt(n => n+1); };
    if (page) return <div className="wa-scan">
        <PageTitle title={title} lede={page.lede} />
        <div className={'scan-view wa-scan-view' + (state === 'scanning' ? ' wa-live' : '')}>
            <video ref={video} autoPlay playsInline muted />{state === 'scanning' ? <span className="scan-frame" />
                : error ? <Camera aria-hidden="true" /> : <ScanLine aria-hidden="true" />}</div>
        <p role="status" className="lk-meta wa-scan-status">{hints[state]}</p>
        <Btn block icon={PenLine} onClick={onEnter}>{page.enter}</Btn>
        {error && <Btn block variant="secondary" icon={RotateCcw} onClick={retry}>{es ? 'Reintentar' : 'Retry camera'}</Btn>}
    </div>;
    return <ModerationSheet title={title} onClose={onClose}>
        <div className="scan-view"><video ref={video} autoPlay playsInline muted />{error ? <Camera size={36} /> : <span className="scan-frame" />}</div>
        <p role="status" className="mod-muted">{hints[state]}</p>
        {error && <button className="mod-button secondary" onClick={() => { setState('starting'); setAttempt(n => n+1); }}>{es ? 'Reintentar' : 'Retry camera'}</button>}
        <button className="mod-button secondary" onClick={onEnter}>{es ? 'Introducir manualmente' : 'Enter manually'}</button>
    </ModerationSheet>;
}
