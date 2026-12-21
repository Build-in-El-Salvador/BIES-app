/**
 * How a cover photo shows on its page. When members add a cover they
 * position it (components/CoverFramer.jsx): the part of the photo inside the
 * outline is what the page shows, and the photo itself is kept whole, so
 * tapping the cover still opens all of it. That part is stored with the
 * cover as "x,y,w,h", each a percentage of the photo, x,y its top-left
 * corner (server/src/utils/coverFrame.ts checks it). Zoomed out past the
 * photo's edges, to show all of a flyer, it goes below 0 or past 100, and
 * the page fills the space around with a blurred copy (components/CoverPhoto.jsx).
 * Empty: the photo centred, as before.
 *
 * Pure module (no browser globals) so it runs under `node --test`.
 */

// A listing's banner on its page in the app (design/areas/directory.css
// .lkd-hero: a phone's width, min(35vw, 150.5px) tall).
const LISTING_BANNER = 18 / 7;

/** Each cover's shape on its page (width / height): the outline members position the photo in. */
export const COVER_ASPECT = {
    event: 16 / 10,
    listing: 16 / 9,
    // A talent's and an opportunity's pages show their banner as a listing's (listingParts.jsx ListingHero).
    talent: LISTING_BANNER,
    opportunity: LISTING_BANNER,
    // A member's banner: a strip about as wide as a phone (it stays 150px tall on wider screens).
    banner: 5 / 2,
    // A BIES event's highlight card on Events, as phones show it (4:3 on wide screens).
    card: 4 / 5,
    // A listing's banner on its page, and (thumb) its square in lists.
    listingBanner: LISTING_BANNER,
    // An event's banner on its page (design/areas/events.css .lke-art: 16:9 on a phone).
    eventBanner: 16 / 9,
    thumb: 1,
};

/** The highlight card's shade, which its words sit on (Events.jsx; shown when positioning it too). */
export const CARD_SHADE = 'linear-gradient(180deg, rgba(10, 20, 60, 0) 30%, rgba(10, 20, 60, 0.55) 58%, rgba(8, 15, 45, 0.92) 100%)';

const NUMBER = String.raw`-?\d{1,4}(?:\.\d{1,2})?`;
const FRAME = new RegExp(`^${NUMBER}(?:,${NUMBER}){3}$`);

/** A stored position as { x, y, w, h }, or null for none (or one that makes no sense). */
export function parseFrame(text) {
    if (typeof text !== 'string' || !FRAME.test(text)) return null;
    const [x, y, w, h] = text.split(',').map(Number);
    if (!(w > 0 && h > 0 && w <= 2000 && h <= 2000 && x < 100 && y < 100 && x + w > 0 && y + h > 0)) return null;
    return { x, y, w, h };
}

const round = (n) => Math.round(n * 100) / 100;
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/** { x, y, w, h } as stored: two decimals at most, inside what the server takes. */
export function formatFrame({ x, y, w, h }) {
    const width = clamp(round(w), 0.01, 2000);
    const height = clamp(round(h), 0.01, 2000);
    const left = clamp(round(x), -1999.99, 99.99);
    const top = clamp(round(y), -1999.99, 99.99);
    return [left, top, width, height].map((n) => String(n === 0 ? 0 : n)).join(',');
}

/**
 * The CSS object-position that keeps the chosen part in view where the photo
 * is cropped to another shape (a card, a square thumbnail). Centred without one.
 */
export function focusOf(frame) {
    if (!frame) return '50% 50%';
    const cx = clamp(round(frame.x + frame.w / 2), 0, 100);
    const cy = clamp(round(frame.y + frame.h / 2), 0, 100);
    return `${cx}% ${cy}%`;
}

// On one axis: an image at least as big as the box leaves no gap at either
// edge; a smaller one stays inside the box.
function inBox(offset, size, box) {
    return size >= box ? clamp(offset, box - size, 0) : clamp(offset, 0, box - size);
}

/**
 * Where to draw the photo (px, in the box) so the chosen part shows. In a box
 * of the outline's shape that's exactly what the member saw. In another shape
 * the whole chosen part still shows, with more of the photo around it, and
 * the photo slides so it leaves no gap it could fill.
 * @param {{x:number,y:number,w:number,h:number}} frame
 * @param {{width:number,height:number}} natural - the photo's own size
 * @param {{width:number,height:number}} box
 */
export function placeFrame(frame, natural, box) {
    const scale = Math.min(box.width / ((frame.w / 100) * natural.width), box.height / ((frame.h / 100) * natural.height));
    const width = natural.width * scale;
    const height = natural.height * scale;
    const left = box.width / 2 - ((frame.x + frame.w / 2) / 100) * width;
    const top = box.height / 2 - ((frame.y + frame.h / 2) / 100) * height;
    return { left: inBox(left, width, box.width), top: inBox(top, height, box.height), width, height };
}

/** Whether a placed photo leaves space in the box (filled with a blurred copy). Half a pixel is no gap. */
export function leavesSpace(place, box) {
    return place.left > 0.5 || place.top > 0.5 || place.left + place.width < box.width - 0.5 || place.top + place.height < box.height - 0.5;
}

// ─── Positioning (CoverFramer) ────────────────────────────────────────────────
// react-easy-crop draws the photo at `zoom` times its size fitted in the
// editor (`media`), moved `crop` px from the centre, under an outline of
// `outline` px. These turn that into a frame and back.

/** The zooms between all of the photo inside the outline and four times filling it. */
export function zoomRange(media, outline) {
    const fit = Math.min(outline.width / media.width, outline.height / media.height);
    const fill = Math.max(outline.width / media.width, outline.height / media.height);
    return { min: fit, fill, max: fill * 4 };
}

/** A move kept so the photo never leaves a gap it could fill, nor slides out of the outline. */
export function keepInOutline(crop, media, outline, zoom) {
    const limit = (size, box) => Math.abs(size * zoom - box) / 2;
    const lx = limit(media.width, outline.width);
    const ly = limit(media.height, outline.height);
    return { x: clamp(crop.x, -lx, lx), y: clamp(crop.y, -ly, ly) };
}

/** The part of the photo inside the outline, in % (react-easy-crop's own sums, without its 0–100 limit). */
export function frameFromCrop(crop, zoom, media, outline) {
    return {
        x: (((media.width - outline.width / zoom) / 2 - crop.x / zoom) / media.width) * 100,
        y: (((media.height - outline.height / zoom) / 2 - crop.y / zoom) / media.height) * 100,
        w: (outline.width / (media.width * zoom)) * 100,
        h: (outline.height / (media.height * zoom)) * 100,
    };
}

/** The zoom and move that show this frame in the outline: frameFromCrop backwards. */
export function cropFromFrame(frame, media, outline) {
    const zoom = outline.width / (media.width * (frame.w / 100));
    return {
        zoom,
        crop: {
            x: (media.width * zoom - outline.width) / 2 - (frame.x / 100) * media.width * zoom,
            y: (media.height * zoom - outline.height) / 2 - (frame.y / 100) * media.height * zoom,
        },
    };
}

// ─── Crops inside the photo (components/PhotoCrops.jsx) ───────────────────────
// One photo, several outlines (a listing's banner and its thumbnail), each
// moved and resized over the whole photo and kept inside it. Frames are in %
// of the photo, as above; `aspect` is the outline's width / height in pixels,
// `natural` the photo's own size.

/** Frames reported by the crop editor after one outline moves. */
export function editedFrames(crops, active, rects) {
    return Object.fromEntries(crops.map(c => [c.key, c.key === active ? formatFrame(rects[active]) : c.frame || '']));
}

/** The crops belonging to an opportunity's display photo. */
export function opportunityFrames(item, photo) {
    if (!photo || photo !== item.thumbnail) return { banner: '', thumb: '' };
    return { banner: item.coverFrame || '', thumb: item.thumbFrame || '' };
}

/** How far in a crop can go: this many times smaller than the largest. */
export const MAX_CROP_ZOOM = 5;

/** The largest crop of this shape inside the photo: { w, h } in %. */
export function largestCrop(aspect, natural) {
    const width = Math.min(natural.width, natural.height * aspect);
    return { w: (width / natural.width) * 100, h: (width / aspect / natural.height) * 100 };
}

/** A crop `w` % wide, of this shape, centred on (cx, cy) % and kept inside the photo. */
function cropAt(cx, cy, w, aspect, natural) {
    const max = largestCrop(aspect, natural);
    const width = clamp(w, max.w / MAX_CROP_ZOOM, max.w);
    const height = (width / max.w) * max.h;
    return {
        x: clamp(cx - width / 2, 0, 100 - width),
        y: clamp(cy - height / 2, 0, 100 - height),
        w: width,
        h: height,
    };
}

/**
 * Where an outline starts: its stored frame made to fit (the largest crop of
 * its shape inside it, inside the photo: one saved zoomed out past the
 * photo's edges comes back in), or without one the largest crop, centred
 * across and `focusY` % of the way down, as CSS object-position puts it (the
 * page's own crop of an unframed photo: the listing banner's is 46%).
 */
export function startCrop(frame, aspect, natural, focusY = 50) {
    const max = largestCrop(aspect, natural);
    if (!frame) return { x: (100 - max.w) / 2, y: (clamp(focusY, 0, 100) / 100) * (100 - max.h), w: max.w, h: max.h };
    const width = Math.min(frame.w, ((frame.h / 100) * natural.height * aspect / natural.width) * 100);
    return cropAt(frame.x + frame.w / 2, frame.y + frame.h / 2, width, aspect, natural);
}

/** The crop moved by (dx, dy) %, kept inside the photo. */
export function moveCrop(crop, dx, dy) {
    return { ...crop, x: clamp(crop.x + dx, 0, 100 - crop.w), y: clamp(crop.y + dy, 0, 100 - crop.h) };
}

/** The crop at `w` % wide around its centre (between the largest and MAX_CROP_ZOOM times smaller). */
export function resizeCrop(crop, w, aspect, natural) {
    return cropAt(crop.x + crop.w / 2, crop.y + crop.h / 2, w, aspect, natural);
}

/**
 * The crop resized by dragging one corner (`corner`: 'nw' | 'ne' | 'sw' | 'se')
 * to (px, py) % of the photo: the opposite corner stays put, and the shape
 * holds, so the corner follows whichever way the finger went further.
 */
export function dragCorner(crop, corner, px, py, aspect, natural) {
    const west = corner.includes('w');
    const north = corner.includes('n');
    const ax = west ? crop.x + crop.w : crop.x; // the corner that stays
    const ay = north ? crop.y + crop.h : crop.y;
    const max = largestCrop(aspect, natural);
    // As wide as the finger asks, across or (in the crop's shape) down.
    const wanted = Math.max(Math.abs(ax - px), (Math.abs(ay - py) / max.h) * max.w);
    // No wider than the photo leaves beyond the corner that stays, either way.
    const room = Math.min(west ? ax : 100 - ax, ((north ? ay : 100 - ay) / max.h) * max.w);
    const w = clamp(wanted, Math.min(max.w / MAX_CROP_ZOOM, room), Math.min(room, max.w));
    const h = (w / max.w) * max.h;
    return { x: west ? ax - w : ax, y: north ? ay - h : ay, w, h };
}

/**
 * Styles for an <img> in a box of the frame's own shape (overflow hidden,
 * position relative) that show exactly the frame: no measuring, so a list
 * of photos stays cheap. A box of another shape would stretch it.
 */
export function cropStyle(frame) {
    const pct = (n) => `${round(n)}%`;
    return {
        position: 'absolute',
        maxWidth: 'none',
        width: pct(10000 / frame.w),
        height: pct(10000 / frame.h),
        left: pct((-100 * frame.x) / frame.w),
        top: pct((-100 * frame.y) / frame.h),
    };
}

/**
 * How a display photo fills a square in lists: the square chosen in its form
 * (`item.thumbFrame`) as Avatar's `frame`, else its banner's middle
 * (`item.coverFrame`) as `position`. Both belong to `cover`, the photo they
 * were cropped on (a talent's `photo`, an opportunity's first photo, its
 * `thumbnail`); a list that shows another one (`photo`: a talent's work, a
 * BIES event's card) gets neither. Spread onto <Avatar>.
 */
export function squareOf(item, photo, cover) {
    if (!item || !photo || photo !== cover) return {};
    if (parseFrame(item.thumbFrame)) return { frame: item.thumbFrame };
    const banner = parseFrame(item.coverFrame);
    return banner ? { position: focusOf(banner) } : {};
}

/**
 * How an event's photo fills a square in lists (`photo`: the one the list
 * shows, its cover unless a BIES event's card has its own), as squareOf.
 */
export function eventSquare(event, photo = event?.cardImage || event?.thumbnail) {
    return squareOf(event, photo, event?.thumbnail);
}
