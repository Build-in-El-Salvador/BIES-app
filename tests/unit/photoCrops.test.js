/**
 * One photo, two crops (src/utils/coverFrame.js, components/PhotoCrops.jsx):
 * a listing's banner and its thumbnail, each moved and resized over the
 * photo and kept inside it.
 *
 * Run: npm run test:unit   (node --test; no network)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    COVER_ASPECT, MAX_CROP_ZOOM, cropStyle, dragCorner, editedFrames, largestCrop, moveCrop, opportunityFrames, resizeCrop, startCrop,
} from '../../src/utils/coverFrame.js';

const near = (actual, expected, label = '') => {
    for (const key of Object.keys(expected)) assert.ok(Math.abs(actual[key] - expected[key]) < 0.01, `${label} ${key}: ${actual[key]} ≠ ${expected[key]}`);
};
const landscape = { width: 1600, height: 1200 };
const portrait = { width: 900, height: 1600 };
const BANNER = COVER_ASPECT.listingBanner;
// A crop's shape in pixels, whatever the photo's.
const shape = (crop, natural) => ((crop.w / 100) * natural.width) / ((crop.h / 100) * natural.height);
const inside = (crop) => crop.x >= -1e-9 && crop.y >= -1e-9 && crop.x + crop.w <= 100 + 1e-9 && crop.y + crop.h <= 100 + 1e-9;

test('moving the banner preserves the stored thumbnail, including the automatic crop', () => {
    const rects = { banner: { x: 5, y: 10, w: 50, h: 25 }, thumb: { x: 20, y: 0, w: 60, h: 100 } };
    for (const thumb of ['', '-10,0,120,100']) {
        const crops = [{ key: 'banner', frame: '' }, { key: 'thumb', frame: thumb }];
        assert.deepEqual(editedFrames(crops, 'banner', rects), { banner: '5,10,50,25', thumb });
    }
});

test('an opportunity keeps its frames only on the matching display photo', () => {
    const item = { thumbnail: 'cover', coverFrame: '0,10,100,50', thumbFrame: '5,0,90,100' };
    assert.deepEqual(opportunityFrames(item, 'cover'), { banner: item.coverFrame, thumb: item.thumbFrame });
    assert.deepEqual(opportunityFrames(item, 'gallery'), { banner: '', thumb: '' });
    assert.deepEqual(opportunityFrames({ ...item, thumbnail: '' }, ''), { banner: '', thumb: '' });
});

test('the largest crop of a shape fills the photo one way', () => {
    near(largestCrop(1, landscape), { w: 75, h: 100 });
    near(largestCrop(1, portrait), { w: 100, h: 56.25 });
    const banner = largestCrop(BANNER, landscape);
    assert.equal(banner.w, 100);
    near({ r: shape({ ...banner, x: 0, y: 0 }, landscape) }, { r: BANNER });
});

test('with nothing stored, a crop starts as large as it goes, centred', () => {
    near(startCrop(null, 1, landscape), { x: 12.5, y: 0, w: 75, h: 100 });
    near(startCrop(null, 1, portrait), { x: 0, y: 21.875, w: 100, h: 56.25 });
    // The banner of an unframed photo: what the page shows, object-position "center 46%".
    const banner = startCrop(null, BANNER, portrait, 46);
    assert.ok(inside(banner));
    near({ y: banner.y }, { y: 0.46 * (100 - banner.h) });
});

test('a stored crop comes back in its shape and inside the photo', () => {
    near(startCrop({ x: 20, y: 10, w: 30, h: 40 }, 1, landscape), { x: 20, y: 10, w: 30, h: 40 });
    // Zoomed out past the photo's edges (the old cover framing): pulled back in.
    const out = startCrop({ x: -40, y: 0, w: 180, h: 100 }, BANNER, portrait);
    assert.ok(inside(out));
    near({ r: shape(out, portrait) }, { r: BANNER });
    // The wrong shape: the largest of the right shape inside it, same centre.
    const wrong = startCrop({ x: 10, y: 10, w: 60, h: 20 }, 1, landscape);
    near(wrong, { x: 32.5, y: 10, w: 15, h: 20 });
});

test('moving stops at the photo’s edges', () => {
    const crop = { x: 10, y: 10, w: 50, h: 50 };
    near(moveCrop(crop, -30, 5), { x: 0, y: 15 });
    near(moveCrop(crop, 80, 80), { x: 50, y: 50 });
});

test('resizing keeps the centre, the shape and the limits', () => {
    const crop = startCrop(null, 1, landscape);
    const half = resizeCrop(crop, crop.w / 2, 1, landscape);
    near(half, { x: 31.25, y: 25, w: 37.5, h: 50 });
    // No smaller than MAX_CROP_ZOOM times in, no larger than the photo.
    near(resizeCrop(crop, 0.1, 1, landscape), { w: 75 / MAX_CROP_ZOOM });
    near(resizeCrop(half, 500, 1, landscape), { w: 75, h: 100 });
    // Grown near an edge: it slides back inside rather than spilling over.
    const corner = { x: 0, y: 0, w: 30, h: 40 };
    assert.ok(inside(resizeCrop(corner, 60, 1, landscape)));
});

test('dragging a corner moves only that corner, in the crop’s shape', () => {
    const crop = { x: 25, y: 25, w: 30, h: 40 }; // square in a 4:3 photo
    // Bottom-right corner out to (70, 70): wider across wins (45 across > 45 down as a square).
    const se = dragCorner(crop, 'se', 70, 70, 1, landscape);
    near(se, { x: 25, y: 25 });
    near({ r: shape(se, landscape) }, { r: 1 });
    assert.ok(se.w > crop.w);
    // Top-left corner, the bottom-right stays put.
    const nw = dragCorner(crop, 'nw', 40, 45, 1, landscape);
    near({ right: nw.x + nw.w, bottom: nw.y + nw.h }, { right: 55, bottom: 65 });
    // Past the photo's edge: as large as the room beyond the fixed corner.
    const far = dragCorner(crop, 'se', 400, 400, 1, landscape);
    assert.ok(inside(far));
    near({ r: shape(far, landscape) }, { r: 1 });
    // Dragged across the fixed corner: never smaller than the limit.
    const tiny = dragCorner(crop, 'se', 25, 25, 1, landscape);
    near(tiny, { w: 75 / MAX_CROP_ZOOM });
});

test('a list’s box shows exactly the crop', () => {
    assert.deepEqual(cropStyle({ x: 25, y: 0, w: 50, h: 100 }), {
        position: 'absolute', maxWidth: 'none', width: '200%', height: '100%', left: '-50%', top: '0%',
    });
    const style = cropStyle({ x: 10, y: 20, w: 40, h: 30 });
    // The crop's left edge at the box's left edge, its width the box's.
    assert.equal(parseFloat(style.left) + (10 / 100) * parseFloat(style.width), 0);
    assert.equal(Math.round((40 / 100) * parseFloat(style.width)), 100);
});
