import { useEffect, useState } from 'react';
import { getAssetUrl } from '../utils/assets';
import { thumbnailUrl } from '../utils/thumbnail';
import { cropStyle, parseFrame } from '../utils/coverFrame';

/**
 * A member's (or listing's) photo for lists and grids.
 *
 * - The server's small copy first (utils/thumbnail.js): a few KB for a 72px
 *   circle instead of the full photo. No copy, or it fails: the photo itself.
 * - Loads only when it nears the screen and decodes off the main thread, so
 *   a page of 48 photos doesn't download and decode them all at once (on an
 *   iPhone that ran out of memory and left photos half drawn or missing).
 * - Relative /uploads/... paths are made absolute, which the phone app needs.
 * - A photo that fails to load shows `fallback` instead of WebKit's "?".
 *
 * @param {string} src - the photo's address (absolute, or /uploads/...)
 * @param {string} alt
 * @param {number} [size] - the displayed size in px, for the browser's layout
 * @param {string} [className]
 * @param {React.ReactNode} fallback - shown when there's no photo or it fails
 * @param {string} [position] - CSS object-position: a cover's chosen part
 *   (utils/coverFrame.js focusOf) where the box crops the photo
 * @param {string} [frame] - the part of the photo to show exactly, "x,y,w,h"
 *   (a listing's thumbnail): only for a box of the same shape, which it fills
 */
// Fills its box and clips the photo to it, rounded as the box is.
const FRAMED = { position: 'relative', display: 'block', width: '100%', height: '100%', overflow: 'hidden', borderRadius: 'inherit' };

export default function Avatar({ src, alt = '', size, className, fallback = null, position, frame }) {
    const thumb = thumbnailUrl(src);
    // 0: the small copy (when there is one), 1: the photo, 2: the fallback.
    const [stage, setStage] = useState(thumb ? 0 : 1);
    useEffect(() => { setStage(thumbnailUrl(src) ? 0 : 1); }, [src]);

    if (!src || stage === 2) return fallback;
    // The small copy keeps the photo's shape, so the same % pick the same part.
    const crop = parseFrame(frame);
    if (crop) return <span className="lk-framed" style={FRAMED}>
        <img key={stage} src={getAssetUrl(stage === 0 ? thumb : src)} alt={alt} className={className} loading="lazy" decoding="async"
            onError={() => setStage((s) => s + 1)} style={{ ...cropStyle(crop), borderRadius: 0, objectFit: 'fill' }} />
    </span>;
    return (
        <img
            key={stage}
            src={getAssetUrl(stage === 0 ? thumb : src)}
            alt={alt}
            className={className}
            width={size}
            height={size}
            loading="lazy"
            decoding="async"
            onError={() => setStage((s) => s + 1)}
            {...(position ? { style: { objectPosition: position } } : {})}
        />
    );
}
