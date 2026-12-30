import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, ChevronRight, Clock, X } from 'lucide-react';
import { STROKE } from '../../design/kit';

/*
 * The numbered steps of an application's page (Staff → Buildy → Membership
 * applications and Media Leads): the bar at the top, and a box for each step.
 * A step's state is done, now (to do), next (still to come), declined or
 * notyet (where it stopped), off (not reached) or skipped. Styles: staff.css.
 */

const cx = (...names) => names.filter(Boolean).join(' ');

/**
 * On a phone, once the step bar is stuck and the page scrolls on, it shrinks
 * to its bars, floating just under the header with nothing behind them
 * (staff.css, .is-mini). The whole bar comes back at the top of the page.
 * Only a transform moves the bars, so the page under them doesn't shift.
 */
function useFloatingBar() {
    const mark = useRef(null);
    const bar = useRef(null);
    const [mini, setMini] = useState(false);
    useEffect(() => {
        const nav = bar.current;
        const spot = mark.current;
        if (!nav || !spot) return undefined;
        const phone = window.matchMedia('(max-width: 768px)');
        let stickyTop = 0, gap = 0, small = false, frame = 0;
        const set = (next) => { small = next; setMini(next); };
        const measure = () => {
            stickyTop = parseFloat(getComputedStyle(nav).top) || 0;
            const header = document.querySelector('.lk-appbar-wrap');
            const first = nav.querySelector('.lks-seg i');
            if (!header || !first) return;
            // offsetTop leaves out the transform, so this holds while the bars are moved.
            const shift = header.getBoundingClientRect().bottom + 2 - (stickyTop + first.offsetTop);
            nav.style.setProperty('--lks-shift', Math.round(shift) + 'px');
        };
        const check = () => {
            frame = 0;
            if (!phone.matches) { if (small) set(false); return; }
            const top = nav.getBoundingClientRect().top;
            const spotTop = spot.getBoundingClientRect().top;
            // Not stuck yet: how far the bar sits below its mark (folded margins can make it 0).
            if (top > stickyTop + 0.5) gap = top - spotTop;
            // How far the page has scrolled since the bar stuck.
            const past = top - spotTop - gap;
            const next = small ? past > 2 : past > 12;
            if (next !== small) set(next);
        };
        const onScroll = () => { if (!frame) frame = requestAnimationFrame(check); };
        const refresh = () => { measure(); check(); };
        refresh();
        document.fonts?.ready.then(refresh).catch(() => {});
        // The header grows with a call banner or a sub-menu.
        const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(refresh) : null;
        const header = document.querySelector('.lk-appbar-wrap');
        if (sizes) { sizes.observe(nav); if (header) sizes.observe(header); }
        // Capture: a scroll inside any scroller reaches here too.
        document.addEventListener('scroll', onScroll, { passive: true, capture: true });
        window.addEventListener('resize', refresh);
        phone.addEventListener?.('change', refresh);
        return () => {
            cancelAnimationFrame(frame);
            sizes?.disconnect();
            document.removeEventListener('scroll', onScroll, { capture: true });
            window.removeEventListener('resize', refresh);
            phone.removeEventListener?.('change', refresh);
        };
    }, []);
    return { mark, bar, mini };
}

/** Goes to a step's box, and so does the keyboard. */
export function scrollToStep(n) {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => {
        const box = document.getElementById('lks-step-' + n);
        box?.focus({ preventScroll: true });
        box?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    });
}

/**
 * The bar at the top: where it is (`label`, and `current`, past the last one
 * once they're all done), and a button for each of the `names` that scrolls to
 * its step. `alert`: the step that's missing something, in orange.
 * `stateName(state)`: its own word for a state, for screen readers.
 */
export function StepBar({ names, current, label, alert, stateOf, stateName, onGo }) {
    const { t } = useTranslation();
    const { mark, bar, mini } = useFloatingBar();
    return <><div ref={mark} className="lks-stepbar-mark" aria-hidden="true" />
    <nav ref={bar} className={cx('lks-stepbar', mini && 'is-mini')} aria-label={t('lks.explorer.steps.label')}>
        <p>{label}</p>
        <ol>
            {names.map((name, i) => {
                const n = i + 1;
                const st = stateOf(n);
                return <li key={n}>
                    <button type="button" className={cx('lks-seg', 'lks-seg-' + st, n === alert && 'lks-seg-alert')} onClick={() => onGo(n)}
                        aria-current={n === current ? 'step' : undefined}
                        aria-label={t('lks.explorer.steps.goTo', { n, name, state: stateName?.(st) || t('lks.explorer.steps.state.' + st) })}>
                        <span aria-hidden="true">{n}</span><i aria-hidden="true" />
                    </button>
                </li>;
            })}
        </ol>
    </nav></>;
}

/** One step: its number (a tick once done), name and line, and what to do in it. A step done can be folded open. */
export function Step({ n, name, state, line, tag, alert, open, canOpen, onToggle, children }) {
    const title = n + '. ' + name;
    const Mark = state === 'done' ? Check : state === 'declined' ? X : state === 'notyet' ? Clock : null;
    const inner = <>
        <span className="lks-step-num" aria-hidden="true">{Mark ? <Mark strokeWidth={2.4} /> : n}</span>
        <span className="lks-step-text"><strong>{title}</strong><small>{line}</small></span>
        {(tag || canOpen) && <span className="lks-step-end">{tag}{canOpen && (open ? <ChevronDown strokeWidth={STROKE} aria-hidden="true" /> : <ChevronRight strokeWidth={STROKE} aria-hidden="true" />)}</span>}
    </>;
    return <section id={'lks-step-' + n} tabIndex={-1} className={cx('lks-step', 'lks-step-' + state, alert && 'lks-step-alert')} aria-label={title}>
        {canOpen ? <button type="button" className="lks-step-head" aria-expanded={open} onClick={onToggle}>{inner}</button>
            : <div className="lks-step-head">{inner}</div>}
        {open && children && <div className="lks-step-body">{children}</div>}
    </section>;
}
