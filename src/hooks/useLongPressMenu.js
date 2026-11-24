import { useEffect, useRef } from 'react';
import { Haptics, ImpactStyle } from '@capacitor/haptics';

export function useLongPressMenu(onOpen) {
    const timer = useRef(null);
    const press = useRef(null);
    const opened = useRef(null);

    function cancel() {
        clearTimeout(timer.current);
        press.current = null;
    }
    useEffect(() => cancel, []);

    function open(point, tactile) {
        cancel();
        if (opened.current === point.target) return;
        opened.current = point.target;
        onOpen(point);
        if (tactile) {
            // Unsupported browsers can still use every menu action.
            void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
        }
    }
    function position(event) {
        return { target: event.currentTarget, x: event.clientX, y: event.clientY };
    }

    if (!onOpen) return {};
    return {
        onClickCapture(event) {
            if (opened.current === event.currentTarget && event.detail !== 0) {
                event.preventDefault();
                event.stopPropagation();
            }
            opened.current = null;
        },
        onPointerDown(event) {
            cancel();
            opened.current = null;
            if (!event.isPrimary || event.button !== 0) return;
            const point = position(event);
            press.current = point;
            timer.current = setTimeout(() => open(point, true), 500);
        },
        onPointerMove(event) {
            const point = press.current;
            if (point && Math.hypot(event.clientX - point.x, event.clientY - point.y) >= 9) cancel();
        },
        onPointerUp: cancel,
        onPointerCancel: cancel,
        onPointerLeave: cancel,
        onBlur(event) {
            if (!event.currentTarget.contains(event.relatedTarget)) cancel();
        },
        onContextMenu(event) {
            event.preventDefault();
            open(position(event), event.nativeEvent.pointerType === 'touch' || !!press.current);
        },
        onKeyDown(event) {
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault();
                opened.current = null;
                open({ target: event.currentTarget }, false);
            }
        },
    };
}
