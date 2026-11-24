import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, Check, ChevronRight, Grip, GripVertical, LayoutGrid, List, PanelBottom, Pin, PinOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { canPin, moveApp, NAV_PAGES_BY_ID, pageEnabled } from '../config/navPages';
import { CUSTOM_BOTTOM_NAV_ENABLED } from '../config/featureFlags';
import useHubLayout from '../hooks/useHubLayout';
import usePointerDrag from '../hooks/usePointerDrag';
import useFlipLayout from '../hooks/useFlipLayout';
import { useChatHold } from '../components/community/useChatHold';
import AppGlyph from '../components/AppGlyph';
import ModerationSheet from '../components/moderation/ModerationSheet';
import './BuildersHub.css';

function TileContents({ page, pinned, list, editing, descriptionId }) {
    const { t } = useTranslation();
    const name = t(page.labelKey);
    return <>
        <span className="hub-icon"><AppGlyph page={page} />
            {pinned && <span className="hub-pin" aria-hidden="true"><Pin size={9} fill="currentColor" /></span>}
        </span>
        <span className="hub-copy"><span className={'hub-name' + (name.length > 12 ? ' long-name' : '')}>{name}</span>
            {list && <span id={descriptionId} className="hub-description">{t('hub.descriptions.' + page.id, {defaultValue: ''})}</span>}
        </span>
        {list && (editing ? <GripVertical size={18} aria-hidden="true" /> : <ChevronRight size={17} aria-hidden="true" />)}
    </>;
}

function HubTile({ page, list, pinned, editing, selected, hidden, onSelect, onHold, startDrag, offset, consumeDrag, step }) {
    const { t } = useTranslation();
    const hold = useChatHold(editing ? null : onHold);
    return <div className="hub-slot" data-slot={page.id}>
        <button type="button" className={'hub-tile' + (selected ? ' is-selected' : '')}
            aria-label={t(page.labelKey)} aria-describedby={list ? 'hub-desc-' + page.id : undefined}
            aria-pressed={editing ? selected : undefined} aria-haspopup={editing ? undefined : 'dialog'}
            data-page-id={page.id} style={{ opacity: hidden ? 0 : undefined, translate: offset }}
            {...hold} {...(editing ? {
                onPointerDown: e => startDrag(e, page.id, 'hub'),
                onKeyDown: e => {
                    if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) {
                        e.preventDefault();
                        step(page.id, ['ArrowLeft','ArrowUp'].includes(e.key) ? -1 : 1);
                    }
                },
            } : {})}
            onClick={() => { if (!consumeDrag()) onSelect(); }}>
            <TileContents page={page} descriptionId={'hub-desc-' + page.id} list={list} pinned={pinned} editing={editing} />
        </button>
    </div>;
}

export default function BuildersHub() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { user } = useAuth();
    const { flags } = useFeatureFlags();
    const { order, pins, view, setView, move, togglePin } = useHubLayout(user?.id);
    const ids = order.filter(id => pageEnabled(NAV_PAGES_BY_ID[id], flags, user));
    const list = view === 'list';
    const [editing, setEditing] = useState(false);
    const [selected, setSelected] = useState(null);
    const [menu, setMenu] = useState(null);
    const [hover, setHover] = useState(null);
    const [notice, setNotice] = useState('');
    const surface = useRef(null);
    const slots = useRef(new Map());
    const finger = useRef(null);
    const { capture, play } = useFlipLayout([surface]);
    const { dragging, ghostRef, startDrag, consumeDrag } = usePointerDrag({
        onDragStart(id) {
            setSelected(id);
            slots.current = new Map(Array.from(surface.current.children, node => [
                node.dataset.slot, { x: node.offsetLeft, y: node.offsetTop, w: node.offsetWidth, h: node.offsetHeight },
            ]));
        },
        onDragMove({ x, y }) {
            finger.current = { x, y };
            setHover(targetAt(x, y));
        },
        onDragEnd({ id, x, y }) {
            finger.current = null;
            const target = targetAt(x, y);
            capture({ [id]: ghostRef.current?.getBoundingClientRect() });
            if (target) move(id, target);
            setHover(null);
        },
        onDragCancel() { finger.current = null; setHover(null); },
    });
    useLayoutEffect(() => { play(); }, [order, dragging, play]);

    // Keep a long list moving while the finger rests near the edge of the
    // usable screen. The slot offsets stay relative to the scrolling grid.
    useEffect(() => {
        if (!dragging) return;
        let frame;
        let previous = performance.now();
        const top = (document.querySelector('.navbar')?.getBoundingClientRect().bottom || 0) + 42;
        const bottom = (document.querySelector('.mobile-bottom-nav')?.getBoundingClientRect().top || innerHeight) - 42;
        function scroll(time) {
            const point = finger.current;
            if (point) {
                const edge = point.y < top ? point.y - top : Math.max(0, point.y - bottom);
                if (edge) {
                    const distance = Math.max(-1, Math.min(1, edge / 45)) * Math.min(32, time-previous) * .46;
                    window.scrollBy(0, distance);
                    setHover(targetAt(point.x, point.y));
                }
            }
            previous = time;
            frame = requestAnimationFrame(scroll);
        }
        frame = requestAnimationFrame(scroll);
        return () => cancelAnimationFrame(frame);
    }, [dragging]);

    function targetAt(x, y) {
        const box = surface.current.getBoundingClientRect();
        const left = x - box.left, top = y - box.top;
        for (const [id, slot] of slots.current) {
            if (left >= slot.x && left <= slot.x + slot.w && top >= slot.y && top <= slot.y + slot.h) return id;
        }
        return null;
    }
    const preview = dragging && hover ? moveApp(ids, dragging.id, hover) : ids;
    function offsetFor(id) {
        if (!dragging) return;
        const from = slots.current.get(id);
        const to = slots.current.get(ids[preview.indexOf(id)]);
        if (from && to && from !== to) return (to.x-from.x) + 'px ' + (to.y-from.y) + 'px';
    }
    function step(id, direction) {
        const target = ids[ids.indexOf(id) + direction];
        if (!target) return;
        capture();
        setSelected(id);
        move(id, target);
        setNotice(t('hub.moved', {page: t(NAV_PAGES_BY_ID[id].labelKey), position: ids.indexOf(target) + 1}));
    }
    function arrange(id) {
        setEditing(true);
        setSelected(id || ids[0]);
        setMenu(null);
    }
    const showPage = NAV_PAGES_BY_ID[menu];
    const ghost = dragging && NAV_PAGES_BY_ID[dragging.id];
    return <div className="builders-hub">
        <header className="hub-hero">
            <h1>{t('hub.title')}</h1>
            <p>{t('hub.hint')}</p>
        </header>
        <section className="hub-library" aria-labelledby="hub-apps">
            <div className="hub-toolbar">
                <h2 id="hub-apps">{t('hub.apps')}</h2>
                <div className="hub-views" role="group" aria-label={t('hub.view')}>
                    {[['grid', LayoutGrid], ['list', List]].map(([mode, Icon]) =>
                        <button key={mode} type="button" aria-label={t('hub.' + mode)} aria-pressed={view === mode}
                            onClick={() => setView(mode)}><Icon size={17} /></button>)}
                </div>
                <button type="button" className="hub-arrange" onClick={() => editing ? setEditing(false) : arrange()}>
                    {editing ? <Check size={15} /> : <Grip size={15} />}{t(editing ? 'hub.done' : 'hub.arrange')}
                </button>
            </div>
            {editing && <div className="hub-stepper">
                <span>{t('hub.moveHint')}</span>
                <button type="button" aria-label={t('hub.earlier')} disabled={ids.indexOf(selected) <= 0} onClick={() => step(selected, -1)}><ArrowLeft size={17} /></button>
                <button type="button" aria-label={t('hub.later')} disabled={!selected || ids.indexOf(selected) >= ids.length - 1} onClick={() => step(selected, 1)}><ArrowRight size={17} /></button>
            </div>}
            <div ref={surface} className={'hub-surface ' + (list ? 'hub-list' : 'hub-grid') + (editing ? ' is-editing' : '') + (dragging ? ' is-dragging' : '')}>
                {ids.map(id => <HubTile key={id} page={NAV_PAGES_BY_ID[id]} list={list} editing={editing}
                    pinned={pins.includes(id)} selected={editing && selected === id} hidden={dragging?.id === id}
                    offset={offsetFor(id)} startDrag={startDrag} consumeDrag={consumeDrag} step={step}
                    onHold={() => setMenu(id)} onSelect={() => editing ? setSelected(id) : navigate(NAV_PAGES_BY_ID[id].path)} />)}
            </div>
        </section>
        <div className="hub-sr" aria-live="polite">{notice}</div>
        {ghost && createPortal(<div ref={ghostRef} aria-hidden="true" className={'hub-ghost hub-tile ' + (list ? 'hub-card-ghost' : '')}
            style={{width: slots.current.get(ghost.id)?.w}}>
            <TileContents page={ghost} pinned={pins.includes(ghost.id)} list={list} editing />
        </div>, document.body)}
        {showPage && <ModerationSheet title={<span className="hub-sheet-title"><AppGlyph page={showPage} />{t(showPage.labelKey)}</span>}
            className="hub-sheet" onClose={() => setMenu(null)}>
            {canPin(menu) && <button type="button" onClick={() => {
                togglePin(menu);
                setNotice(t(pins.includes(menu) ? 'hub.unpinned' : 'hub.pinned', {page:t(showPage.labelKey)}));
                setMenu(null);
            }}>{pins.includes(menu) ? <PinOff /> : <Pin />}{t(pins.includes(menu) ? 'hub.unpin' : 'hub.pin')}</button>}
            {CUSTOM_BOTTOM_NAV_ENABLED && <button type="button" onClick={() => navigate('/settings/navbar', {state:{hubPage:menu}})}>
                <PanelBottom />{t('hub.bottom')}</button>}
            <button type="button" onClick={() => arrange(menu)}><Grip />{t('hub.rearrange')}</button>
        </ModerationSheet>}
    </div>;
}
