import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { beginSwipeMotion } from '../utils/swipeMotion';
import { hasBackHandler, runBackHandler } from '../utils/backHandlers';

const modalSelector = '[data-swipe-layer], [aria-modal="true"], dialog[open]';
const layerSelector = modalSelector + ', [role="dialog"]';

function visibleControl(scope, selector) {
    return Array.from(scope.querySelectorAll(selector)).reverse().find(el =>
        !el.disabled && !el.closest('[data-swipe-preview]') && el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
}

function ownsHorizontalGesture(target) {
    if (target.closest('input, textarea, select, [contenteditable="true"], [role="slider"], [data-swipe-ignore], [data-photo-dismiss], audio, video, canvas, .dm-swipe, .leaflet-container, .mobile-bottom-nav')) return true;
    for (let el = target; el && el !== document.body; el = el.parentElement) {
        if (el.scrollWidth > el.clientWidth + 2 && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) return true;
    }
    return false;
}

const isSectionHome = path => path.split('/').filter(Boolean).length <= 1;

// Record the first history index of each visit to a section on its own history
// entry. POP and reload recover it, including after following a host across routes.
export default function useSectionSwipeBack() {
    const location = useLocation();
    const action = useNavigationType();
    const navigate = useNavigate();
    const previous = useRef(null);
    useLayoutEffect(() => {
        const state = window.history.state;
        if (!Number.isInteger(state?.idx)) return;
        const root = isSectionHome(location.pathname);
        const filtered = location.search && previous.current?.path === location.pathname;
        const boundary = location.state?.sectionEntry || (root && !filtered && !location.state?.fromPage);
        let floor = previous.current?.floor ?? state.idx;
        if (action === 'POP') floor = state.biesSectionStart ?? state.idx;
        else if (boundary) floor = state.idx;
        floor = Math.min(state.idx, floor);
        if (state.biesSectionStart !== floor) window.history.replaceState({ ...state, biesSectionStart: floor }, '');
        previous.current = { path: location.pathname, floor };
    }, [location, action]);

    useEffect(() => {
        let start, settling;
        function resolve(target) {
            const layer = target.closest(layerSelector);
            if (!layer && visibleControl(document, modalSelector)) return null;
            if (!layer && hasBackHandler()) return { back: runBackHandler, menu: true };
            const control = visibleControl(layer || document, '[data-swipe-back]');
            if (control) return { control, back: () => { if (control.isConnected) control.click(); } };
            if (layer) return null;
            const state = window.history.state;
            if (state?.idx > state?.biesSectionStart) return { back: () => navigate(-1) };
            if (!isSectionHome(location.pathname)) {
                const parent = visibleControl(document, '[data-swipe-parent]')?.dataset.swipeParent;
                if (parent && parent !== '/' && parent !== location.pathname) return { back: () => navigate(parent, { replace:true }) };
            }
            return null;
        }
        function settle(commit) {
            if (!start) return;
            const { motion, command } = start;
            start = null;
            if (!motion) { if (commit) command.back(); return; }
            settling = motion;
            motion.finish(commit, () => {
                if (commit) command.back();
                settling = null;
            });
        }
        function cancel() { settle(false); }
        function begin(event) {
            if (start) cancel();
            const target = event.target;
            if (settling || event.touches.length !== 1 || !(target instanceof Element) || ownsHorizontalGesture(target)) return;
            const touch = event.touches[0];
            start = { x:touch.clientX, y:touch.clientY, target, time:performance.now() };
        }
        function move(event) {
            if (!start) return;
            const touch = event.touches[0];
            if (event.touches.length !== 1) { cancel(); return; }
            const dx = touch.clientX - start.x, dy = Math.abs(touch.clientY - start.y);
            if (!start.command) {
                if (dy > Math.max(12,dx*.65) || dx < -10) { cancel(); return; }
                if (dx < 9) return;
                const command = resolve(start.target);
                if (!command || window.getSelection()?.isCollapsed === false) { cancel(); return; }
                start.command = command;
                if (!command.menu) start.motion = beginSwipeMotion(start.target, command.control, window.history.state?.idx);
            }
            if (event.cancelable) event.preventDefault();
            start.motion?.move(dx);
        }
        function end(event) {
            if (!start) return;
            const { x,y,target,time,command } = start;
            if (!command) { cancel(); return; }
            const dx = event.changedTouches[0].clientX-x;
            const fast = dx / Math.max(1,performance.now()-time) > .45;
            const commit = !event.touches.length && target.isConnected &&
                dx >= (fast ? 40 : Math.min(110,window.innerWidth*.24)) && Math.abs(event.changedTouches[0].clientY-y) < dx*.75;
            if (event.cancelable) event.preventDefault();
            settle(commit);
        }
        document.addEventListener('touchstart', begin, { passive: true, capture: true });
        document.addEventListener('touchmove', move, { passive: false, capture: true });
        document.addEventListener('touchcancel', cancel, true);
        document.addEventListener('touchend', end, { passive: false, capture: true });
        return () => {
            start?.motion?.clear(); settling?.clear();
            document.removeEventListener('touchstart', begin, true);
            document.removeEventListener('touchmove', move, true);
            document.removeEventListener('touchcancel', cancel, true);
            document.removeEventListener('touchend', end, true);
        };
    }, [location, navigate]);
}
