import { useLayoutEffect, useRef } from 'react';

// The full photo stays in its original aspect ratio as the preview's crop closes around it.
export default function usePhotoDismiss({ enabled, src, overlayRef, stageRef, origin, close }) {
    const dismiss = useRef(close);
    useLayoutEffect(() => {
        dismiss.current = close;
        const overlay = overlayRef.current, stage = stageRef.current;
        if (!enabled || !overlay || !stage) return;
        const thumb = origin?.querySelector('img');
        let start, frame, timer, progress = 0, closing = false, geometry;
        function measure() {
            const full = stage.getBoundingClientRect();
            const dest = thumb?.getBoundingClientRect();
            if (!dest?.width || !dest.height || !full.width || !full.height) return null;
            const scale = Math.max(dest.width / full.width, dest.height / full.height);
            return {
                x: dest.left + dest.width / 2 - full.left - full.width / 2,
                y: dest.top + dest.height / 2 - full.top - full.height / 2, scale,
                cropX: Math.max(0, (1 - dest.width / (full.width * scale)) * 50),
                cropY: Math.max(0, (1 - dest.height / (full.height * scale)) * 50),
            };
        }
        function draw(value) {
            progress = value;
            const { x, y, scale, cropX, cropY } = geometry || { x: 0, y: innerHeight / 4, scale: .7, cropX: 0, cropY: 0 };
            stage.style.transform = 'translate3d(' + x*value + 'px,' + y*value + 'px,0) scale(' + (1+(scale-1)*value) + ')';
            stage.style.clipPath = 'inset(' + cropY*value + '% ' + cropX*value + '% round ' + 10*value + 'px)';
            overlay.style.setProperty('--photo-shade', 1-value);
            overlay.style.setProperty('--photo-chrome', Math.max(0,1-value*4));
        }
        function settle(exit) {
            if (closing) return;
            closing = exit;
            cancelAnimationFrame(frame);
            geometry ||= measure();
            if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
                if (exit) close(); else draw(0);
                return;
            }
            const duration = exit ? Math.max(130, 265*(1-progress)) : 190;
            overlay.style.setProperty('--photo-settle', duration + 'ms');
            draw(exit ? 1 : 0);
            clearTimeout(timer);
            timer = setTimeout(() => {
                if (exit) close();
                else { stage.style.transform = ''; stage.style.clipPath = ''; geometry = null; overlay.style.removeProperty('--photo-settle'); }
            }, duration);
        }
        dismiss.current = () => settle(true);
        function begin(e) {
            if (closing || e.touches.length !== 1 || e.target.closest('button,[data-swipe-ignore]')) {
                if (start?.active) settle(false);
                start = null;
                return;
            }
            if (geometry && !progress) return;
            const t = e.touches[0];
            start = { x:t.clientX, y:t.clientY, active:false };
        }
        function move(e) {
            if (!start || e.touches.length !== 1) return;
            const dx = e.touches[0].clientX - start.x, dy = e.touches[0].clientY - start.y;
            if (!start.active) {
                if (Math.max(Math.abs(dx),Math.abs(dy)) < 9) return;
                if (Math.max(dx,dy) < Math.max(Math.abs(dx),Math.abs(dy)) || stage.querySelector('[data-swipe-ignore]')) { start = null; return; }
                start.active = true;
                start.horizontal = dx > dy;
                geometry = measure();
            }
            if (e.cancelable) e.preventDefault();
            const value = Math.max(0, Math.min(1, (start.horizontal ? dx : dy) / (start.horizontal ? overlay.clientWidth : overlay.clientHeight*.68)));
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => draw(value));
        }
        function end(e) {
            if (start?.active) {
                if (e.cancelable) e.preventDefault();
                const t = e.changedTouches[0];
                settle(e.type !== 'touchcancel' && (start.horizontal ? t.clientX-start.x : t.clientY-start.y) >= 64);
            }
            start = null;
        }
        overlay.addEventListener('touchstart',begin,{passive:true});
        overlay.addEventListener('touchmove',move,{passive:false});
        overlay.addEventListener('touchend',end,{passive:false});
        overlay.addEventListener('touchcancel',end);
        return () => {
            cancelAnimationFrame(frame); clearTimeout(timer); dismiss.current = close;
            overlay.removeEventListener('touchstart',begin); overlay.removeEventListener('touchmove',move);
            overlay.removeEventListener('touchend',end); overlay.removeEventListener('touchcancel',end);
        };
    }, [enabled, src, overlayRef, stageRef, origin, close]);
    return dismiss;
}
