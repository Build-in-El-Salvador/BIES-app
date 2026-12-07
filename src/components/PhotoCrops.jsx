import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { STROKE } from '../design/kit';
import { getAssetUrl } from '../utils/assets';
import {
    MAX_CROP_ZOOM, cropStyle, dragCorner, formatFrame, largestCrop, moveCrop, parseFrame, resizeCrop, startCrop,
} from '../utils/coverFrame';
import './PhotoCrops.css';

// Room around the photo for the corners' handles (44px to touch, centred on the corner).
const PAD = 22;
const CORNERS = ['nw', 'ne', 'sw', 'se'];

/**
 * One photo, several crops of it, in the form itself: a listing's display
 * photo is both the banner on its page and the square in lists. A toggle
 * picks which outline shows over the whole photo; drag inside it (or anywhere
 * on the photo) to move it, drag a corner or pinch to resize it, or use the
 * size slider. Each outline keeps its shape and stays inside the photo. The
 * toggle's buttons show each crop as it will look. The photo is kept whole.
 *
 * @param {string} src - the photo (absolute, or /uploads/...)
 * @param {Array<{ key: string, label: string, hint: string, aspect: number, frame?: string, radius?: number, focusY?: number }>} crops
 *   - aspect: the crop's width / height on the page (utils/coverFrame.js COVER_ASPECT);
 *     frame: its stored "x,y,w,h"; radius: the page's corner rounding as a share of
 *     the crop's width; focusY: where an unframed photo is cropped, % down
 * @param {string} label - names the toggle for screen readers
 * @param {(frames: Record<string, string>) => void} onChange - each crop's frame, by key,
 *   once a move or resize ends (not on every frame of a drag)
 */
export default function PhotoCrops({ src, crops, label, onChange }) {
    const { t } = useTranslation();
    const url = getAssetUrl(src);
    const areaRef = useRef(null);
    const photoRef = useRef(null);
    const [areaWidth, setAreaWidth] = useState(0);
    const [natural, setNatural] = useState(null);
    const [active, setActive] = useState(crops[0].key);
    const [rects, setRects] = useState(null);
    const rectsRef = useRef(rects);
    rectsRef.current = rects;
    const pointers = useRef(new Map());
    const gesture = useRef(null);

    useLayoutEffect(() => {
        const el = areaRef.current;
        const measure = () => setAreaWidth(el.clientWidth);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    // The photo's own size, then where each outline starts.
    useEffect(() => {
        let live = true;
        const img = new Image();
        img.onload = () => {
            if (!live || !img.naturalWidth) return;
            const size = { width: img.naturalWidth, height: img.naturalHeight };
            setNatural(size);
            setRects(Object.fromEntries(crops.map((c) => [c.key, startCrop(parseFrame(c.frame), c.aspect, size, c.focusY)])));
        };
        img.src = url;
        return () => { live = false; };
    }, [url]); // the crops' starting frames are read once, when the photo arrives

    const crop = crops.find((c) => c.key === active);
    const current = rects?.[active];
    // The whole photo, as large as fits.
    const maxHeight = Math.min(380, Math.round((typeof window !== 'undefined' ? window.innerHeight : 800) * 0.46));
    const scale = natural && areaWidth ? Math.min((areaWidth - PAD * 2) / natural.width, (maxHeight - PAD * 2) / natural.height) : 0;
    const disp = natural ? { w: natural.width * scale, h: natural.height * scale } : null;
    const box = disp ? { left: (areaWidth - disp.w) / 2, top: PAD } : null;
    const px = current && disp ? {
        left: (current.x / 100) * disp.w, top: (current.y / 100) * disp.h,
        width: (current.w / 100) * disp.w, height: (current.h / 100) * disp.h,
    } : null;
    const radius = px ? (crop.radius || 0) * px.width : 0;

    const set = (next) => setRects((r) => ({ ...r, [active]: next }));
    // What the form keeps: every crop, as stored.
    const report = (all = rectsRef.current) => {
        if (all) onChange(Object.fromEntries(crops.map((c) => [c.key, formatFrame(all[c.key])])));
    };
    const toPhoto = (x, y) => {
        const r = photoRef.current.getBoundingClientRect();
        return { x: ((x - r.left) / r.width) * 100, y: ((y - r.top) / r.height) * 100 };
    };
    const startMove = (x, y) => { gesture.current = { kind: 'move', start: rectsRef.current[active], x, y }; };

    const down = (e) => {
        if (!rectsRef.current || !disp) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const start = rectsRef.current[active];
        if (pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            gesture.current = { kind: 'pinch', start, dist: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
            return;
        }
        if (pointers.current.size > 2) return;
        const corner = e.target.closest?.('[data-corner]')?.dataset.corner;
        if (corner) {
            // Where the finger is from the corner, so the corner doesn't jump to it.
            const at = toPhoto(e.clientX, e.clientY);
            const cx = corner.includes('w') ? start.x : start.x + start.w;
            const cy = corner.includes('n') ? start.y : start.y + start.h;
            gesture.current = { kind: 'corner', corner, start, dx: at.x - cx, dy: at.y - cy };
        } else startMove(e.clientX, e.clientY);
    };
    const move = (e) => {
        if (!pointers.current.has(e.pointerId)) return;
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const g = gesture.current;
        if (!g || !disp) return;
        if (g.kind === 'move') set(moveCrop(g.start, ((e.clientX - g.x) / disp.w) * 100, ((e.clientY - g.y) / disp.h) * 100));
        else if (g.kind === 'corner') {
            const at = toPhoto(e.clientX, e.clientY);
            set(dragCorner(g.start, g.corner, at.x - g.dx, at.y - g.dy, crop.aspect, natural));
        } else if (g.kind === 'pinch' && pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            set(resizeCrop(g.start, (g.start.w * Math.hypot(a.x - b.x, a.y - b.y)) / g.dist, crop.aspect, natural));
        }
    };
    const up = (e) => {
        if (!pointers.current.delete(e.pointerId)) return;
        // One finger left after a pinch carries on moving.
        const left = [...pointers.current.values()];
        if (left.length === 1) startMove(left[0].x, left[0].y);
        else if (!left.length) {
            if (gesture.current) report();
            gesture.current = null;
        }
    };
    const change = (next) => {
        const all = { ...rectsRef.current, [active]: next };
        setRects(all);
        report(all);
    };

    const max = natural ? largestCrop(crop.aspect, natural) : null;
    const zoom = current && max ? max.w / current.w : 1;
    const keys = (e) => {
        if (!current) return;
        const step = e.shiftKey ? 5 : 1;
        const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (moves[e.key]) change(moveCrop(current, ...moves[e.key]));
        else if (e.key === '+' || e.key === '=') change(resizeCrop(current, current.w * 1.05, crop.aspect, natural));
        else if (e.key === '-' || e.key === '_') change(resizeCrop(current, current.w / 1.05, crop.aspect, natural));
        else return;
        e.preventDefault();
    };

    return <div className="pc">
        <div className="lk-seg pc-tabs" role="group" aria-label={label}>
            {crops.map((c) => <button type="button" key={c.key} aria-pressed={active === c.key} onClick={() => setActive(c.key)}>
                <span className="pc-mini" style={{ width: Math.round(22 * c.aspect), borderRadius: Math.max(3, (c.radius || 0) * 22 * c.aspect) }} aria-hidden="true">
                    {rects && <img src={url} alt="" style={cropStyle(rects[c.key])} />}
                </span>
                {c.label}
            </button>)}
        </div>
        <p className="pc-hint">{crop.hint}</p>
        {/* Moving the outline sideways isn't swiping back (useSectionSwipeBack). */}
        <div ref={areaRef} className="pc-area" data-swipe-ignore="" style={{ height: disp ? disp.h + PAD * 2 : maxHeight }}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            {disp && <>
                <div ref={photoRef} className="pc-photo" style={{ left: box.left, top: box.top, width: disp.w, height: disp.h }}>
                    <img src={url} alt="" draggable={false} />
                    {px && <span className="pc-dim" style={{ ...px, borderRadius: radius }} />}
                </div>
                {px && <div className="pc-rect" tabIndex={0} role="group" aria-label={t('lkd.crop.outline', { label: crop.label })} onKeyDown={keys}
                    style={{ left: box.left + px.left, top: box.top + px.top, width: px.width, height: px.height, borderRadius: radius, '--pc-r': radius + 'px' }}>
                    {CORNERS.map((c) => <span key={c} className="pc-handle" data-corner={c} aria-hidden="true" />)}
                </div>}
            </>}
        </div>
        <label className="pc-zoom">
            <ZoomOut strokeWidth={STROKE} aria-hidden="true" />
            <input type="range" min={1} max={MAX_CROP_ZOOM} step="any" value={zoom} disabled={!current} aria-label={t('lkd.crop.size')}
                onChange={(e) => change(resizeCrop(current, max.w / Number(e.target.value), crop.aspect, natural))} />
            <ZoomIn strokeWidth={STROKE} aria-hidden="true" />
        </label>
    </div>;
}
