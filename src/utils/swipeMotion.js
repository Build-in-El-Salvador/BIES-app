const previews = new WeakMap();
export function clearSwipePreviews(el) { previews.delete(el); }

export function saveSwipePreview(el, key, path) {
    if (!el || !navigator.maxTouchPoints || key == null) return;
    // Keep private inboxes and account/recovery screens out of the visual history.
    if (/^\/(messages|community|wallet|settings|login|signup|admin|dashboard)(\/|$)/.test(path)) return;
    const copy = el.cloneNode(true);
    copy.querySelectorAll('script,iframe,object,embed,audio,video,canvas,input,textarea,[contenteditable=true]').forEach(node => node.remove());
    const views = previews.get(el) || new Map();
    views.delete(key);
    views.set(key, { copy, top: el.getBoundingClientRect().top, width: window.innerWidth });
    if (views.size > 6) views.delete(views.keys().next().value);
    previews.set(el, views);
}

// The surface being dragged is live. For chat, reveal its already mounted parent pane.
// For a route, the inert visual copy stands in until the router restores the actual page.
export function beginSwipeMotion(target, control, index) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    const page = document.querySelector('.app-content');
    const pane = control?.closest('.pilot-room,.chat-area');
    const chat = pane?.closest('.pilot-app,.messages-layout');
    const layer = target.closest('[aria-modal=true], [data-swipe-layer], dialog[open]');
    const front = layer || pane || page;
    if (!front) return null;
    let beneath, preview;
    if (chat && !layer && window.innerWidth <= 768) {
        const parent = pane.matches('.chat-area') ? '.messages-sidebar' : pane.matches('.pilot-dm-room') ? '.pilot-inbox' : pane.matches('.pilot-thread') ? '.pilot-channel' : '.pilot-channel-list';
        beneath = chat.querySelector(parent);
        chat.classList.add('swipe-chat-stack');
        beneath?.classList.add('swipe-parent-pane');
    } else if (!layer && (!control || control.dataset.swipePreviewKey)) {
        const saved = previews.get(page)?.get(control?.dataset.swipePreviewKey ?? index - 1);
        if (saved && saved.width === window.innerWidth) {
            preview = document.createElement('div');
            preview.className = 'swipe-route-preview';
            preview.dataset.swipePreview = '';
            preview.inert = true;
            preview.setAttribute('aria-hidden','true');
            saved.copy.style.marginTop = saved.top + 'px';
            preview.append(saved.copy);
            page.before(preview);
            beneath = preview;
        }
    }
    const width = Math.max(1, window.innerWidth);
    front.classList.add('swipe-front');
    if (front === page) front.classList.add('swipe-front-page');
    beneath?.classList.add('swipe-beneath');
    let distance = 0, frame = 0, timer;
    function draw(x) {
        distance = Math.max(0,Math.min(width,x));
        front.style.setProperty('--swipe-x',distance+'px');
        beneath?.style.setProperty('--swipe-x',(-.22*(width-distance))+'px');
    }
    draw(0);
    function clear() {
        cancelAnimationFrame(frame); clearTimeout(timer);
        for (const el of [front,beneath]) {
            if (!el) continue;
            el.classList.remove('swipe-front','swipe-front-page','swipe-parent-pane','swipe-beneath','swipe-settling');
            el.style.removeProperty('--swipe-x'); el.style.removeProperty('--swipe-ms');
        }
        chat?.classList.remove('swipe-chat-stack');
        preview?.remove();
    }
    return {
        move(x) { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => draw(x)); },
        finish(commit, onEnd) {
            cancelAnimationFrame(frame);
            const end = commit ? width : 0;
            const ms = Math.round(145 + 95 * Math.abs(end-distance)/width);
            for (const el of [front,beneath]) {
                if (!el) continue;
                el.style.setProperty('--swipe-ms',ms+'ms');
                el.classList.add('swipe-settling');
            }
            draw(end);
            timer = setTimeout(() => {
                onEnd?.();
                // Keep the final frame over the router until React paints the destination.
                frame = requestAnimationFrame(clear);
            },ms);
        },
        clear,
    };
}
