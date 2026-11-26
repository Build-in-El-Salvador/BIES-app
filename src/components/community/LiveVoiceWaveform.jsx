import { useEffect, useRef, useState } from 'react';

const barSpacing = 5;
const sampleInterval = 75;

export default function LiveVoiceWaveform({ audioContext, stream }) {
    const track = useRef(null);
    const [path, setPath] = useState('');

    useEffect(() => {
        if (!audioContext || !stream) return;
        const element = track.current;
        let source, analyser, timer;
        try {
            analyser = audioContext.createAnalyser();
            analyser.fftSize = 4096;
            source = audioContext.createMediaStreamSource(stream);
            source.connect(analyser);

            const samples = new Float32Array(analyser.fftSize);
            const heights = [];
            const sample = () => {
                if (audioContext.state !== 'running') {
                    heights.length = 0;
                    setPath('');
                    return;
                }
                analyser.getFloatTimeDomainData(samples);
                let energy = 0;
                for (const value of samples) energy += value * value;
                const decibels = 10 * Math.log10(energy / samples.length);
                // Map the speech range (-55 to -10 dBFS) into a 28px envelope.
                const level = Math.max(0, Math.min(1, (decibels + 55) / 45));
                const capacity = Math.max(1, Math.ceil(element.clientWidth / barSpacing));
                heights.unshift(Math.round(level * 13));
                if (heights.length > capacity) heights.length = capacity;
                setPath(heights.map((height, i) =>
                    `M${-barSpacing * (i + 0.5)} ${16 - height}v${2 * height + 0.1}`
                ).join(' '));
            };
            sample();
            timer = setInterval(sample, sampleInterval);
        } catch {
            // The recorder still works on devices without Web Audio metering.
            setPath('');
        }
        return () => {
            clearInterval(timer);
            source?.disconnect();
            analyser?.disconnect();
        };
    }, [audioContext, stream]);

    return <span className="dm-live-wave" ref={track} aria-hidden="true">
        {path ? <svg width="100%" height="32" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
            <line x1="100%" x2="0" y1="16" y2="16" strokeDasharray=".1 4.9" strokeDashoffset="-2.5" opacity=".23" />
            <path className="dm-live-bars" d={path} />
        </svg> : 'Recording'}
    </span>;
}
