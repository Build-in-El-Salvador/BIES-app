import { useLayoutEffect } from 'react';

// Where the highlight last sat. A bar that mounts again (another layout)
// still slides from the tab you left, instead of appearing on the new one.
let lastSpot = null;

const spotOf = (tab) => ({ x: tab.offsetLeft, y: tab.offsetTop, w: tab.offsetWidth, h: tab.offsetHeight });
const sameSpot = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

function put(pill, spot, slide) {
    pill.classList.toggle('is-sliding', slide);
    pill.style.transform = `translate(${spot.x}px, ${spot.y}px)`;
    pill.style.width = `${spot.w}px`;
    pill.style.height = `${spot.h}px`;
}

/**
 * The bottom bar's highlight slides to the tab you tap, as in WhatsApp,
 * instead of jumping there. One pill sits behind the tabs; on each page
 * change it moves to the tab marked `aria-current="page"`. With no tab
 * current (Settings, say) it fades out, and it reappears in place.
 * `key` changes whenever the current tab might have: the page, or the tabs.
 */
export default function useSlidingTab(navRef, pillRef, key) {
    useLayoutEffect(() => {
        const nav = navRef.current;
        const pill = pillRef.current;
        if (!nav || !pill) return undefined;

        const place = (slide) => {
            const tab = nav.querySelector(':scope > [aria-current="page"]');
            if (!tab) {
                pill.classList.add('is-sliding');
                pill.style.opacity = '0';
                return;
            }
            const spot = spotOf(tab);
            const shown = pill.style.opacity === '1';
            put(pill, spot, slide && shown);
            pill.style.opacity = '1';
            lastSpot = spot;
        };

        // A new bar starts where the last one left off, then slides.
        if (!pill.style.transform && lastSpot) {
            const tab = nav.querySelector(':scope > [aria-current="page"]');
            if (tab && !sameSpot(lastSpot, spotOf(tab))) {
                put(pill, lastSpot, false);
                pill.style.opacity = '1';
                void pill.offsetWidth; // commit the start before sliding
            }
        }
        place(true);

        // Rotating the phone or resizing the window: follow without sliding.
        const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => place(false)) : null;
        resized?.observe(nav);
        return () => resized?.disconnect();
    }, [navRef, pillRef, key]);
}
