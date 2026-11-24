import { useEffect, useRef } from 'react';

export function useChatHold(onHold) {
    const timer = useRef(null);
    const start = useRef(null);
    const opened = useRef(false);

    function cancel() {
        clearTimeout(timer.current);
        start.current = null;
    }
    useEffect(() => cancel, []);

    function showActions() {
        cancel();
        opened.current = true;
        onHold();
    }

    if (!onHold) return {};
    return {
        onClickCapture(event) {
            if (opened.current && event.detail !== 0) {
                event.preventDefault();
                event.stopPropagation();
            }
            opened.current = false;
        },
        onPointerDown(event) {
            cancel();
            opened.current = false;
            if (!event.isPrimary || event.button !== 0) return;
            start.current = {x:event.clientX,y:event.clientY};
            timer.current = setTimeout(showActions, 500);
        },
        onPointerMove(event) {
            if (start.current && Math.hypot(event.clientX-start.current.x,event.clientY-start.current.y)>9) cancel();
        },
        onPointerUp: cancel,
        onPointerCancel: cancel,
        onPointerLeave: cancel,
        onBlur(event) {
            if (!event.currentTarget.contains(event.relatedTarget)) cancel();
        },
        onContextMenu(event) {
            event.preventDefault();
            showActions();
        },
        onKeyDown(event) {
            if (event.key==='ContextMenu' || (event.shiftKey && event.key==='F10')) {
                event.preventDefault();
                showActions();
            }
        },
    };
}
