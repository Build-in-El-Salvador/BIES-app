import { MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const width = 136;

export default function SwipeConversation({name, side, onReveal, onMenu, onOpen, actions, active, children}) {
    const press = useRef(null);
    const hold = useRef(null);
    const suppressClick = useRef(false);
    const [offset, setOffset] = useState(null);
    const resting = side * width;
    const x = offset ?? resting;
    function cancel() {
        clearTimeout(hold.current);
        press.current = null;
        setOffset(null);
    }
    useEffect(() => () => clearTimeout(hold.current), []);
    function menu() {
        cancel();
        suppressClick.current = true;
        onMenu();
    }
    function down(event) {
        if (!event.isPrimary || event.button !== 0) return;
        cancel();
        suppressClick.current = false;
        press.current = {x:event.clientX, y:event.clientY, origin:resting, drag:false};
        hold.current = setTimeout(menu, 500);
    }
    function move(event) {
        const p = press.current;
        if (!p) return;
        const dx = event.clientX - p.x, dy = event.clientY - p.y;
        if (!p.drag) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
            clearTimeout(hold.current);
            if (Math.abs(dy) >= Math.abs(dx)) { suppressClick.current=true; cancel(); return; }
            p.drag = true;
            suppressClick.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
        }
        setOffset(Math.max(-width, Math.min(width,p.origin + dx)));
    }
    function up(event) {
        const p = press.current;
        if (p?.drag) {
            const dx = event.clientX - p.x;
            onReveal(Math.abs(dx) < 32 ? side : Math.sign(dx) === -side ? 0 : Math.sign(dx));
        }
        cancel();
    }
    const visibleSide = Math.sign(x);
    return <div className="dm-swipe">
        {visibleSide !== 0 && <div className={'dm-tray '+(visibleSide > 0 ? 'left' : 'right')} inert={offset !== null ? true : undefined}>
            {(visibleSide > 0 ? actions.slice(0,2) : actions.slice(2,4)).map(({label, Icon, run, color}) =>
                <button type="button" key={color} className={'dm-tool '+color} onClick={run}><Icon size={18}/>{label}</button>)}
        </div>}
        <button type="button" className="dm-contact" aria-current={active || undefined}
            aria-keyshortcuts="Shift+F10 ArrowLeft ArrowRight" aria-label={name}
            style={{transform:`translateX(${x}px)`, transition:offset === null ? undefined : 'none'}}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
            onPointerLeave={()=>{if (!press.current?.drag) cancel();}} onBlur={cancel}
            onContextMenu={e=>{e.preventDefault();menu();}}
            onKeyDown={e=>{
                if (e.key==='ContextMenu' || (e.shiftKey && e.key==='F10')) {e.preventDefault();menu();}
                if (e.key==='ArrowRight' || e.key==='ArrowLeft') {e.preventDefault();onReveal(e.key==='ArrowRight'?1:-1);}
                if (e.key==='Escape') onReveal(0);
            }}
            onClick={e=>{
                if (suppressClick.current && e.detail !== 0) {suppressClick.current=false;return;}
                if (side) onReveal(0); else onOpen();
            }}>{children}</button>
        <button type="button" className="dm-access-menu" aria-label={'Options for '+name} aria-haspopup="dialog" onClick={onMenu}>
            <MoreHorizontal size={18}/>
        </button>
    </div>;
}
