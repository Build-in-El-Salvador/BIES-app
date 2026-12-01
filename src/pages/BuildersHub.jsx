import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, Grip, LayoutGrid, List, PanelBottom, Pin, PinOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { canPin, moveApp, NAV_PAGES_BY_ID, pageEnabled } from '../config/navPages';
import { CUSTOM_BOTTOM_NAV_ENABLED } from '../config/featureFlags';
import useHubLayout from '../hooks/useHubLayout';
import usePointerDrag from '../hooks/usePointerDrag';
import useFlipLayout from '../hooks/useFlipLayout';
import { useLongPressMenu } from '../hooks/useLongPressMenu';
import EcosystemHero from '../components/EcosystemHero';
import { EcosystemCardContents, cardTitleKey } from '../components/EcosystemCard';
import AppGlyph from '../components/AppGlyph';
import ModerationSheet from '../components/moderation/ModerationSheet';
import './BuildersHub.css';

function TileContents({ page, pinned, list, editing, descriptionId, badge }) {
    const { t } = useTranslation();
    if (list) return <EcosystemCardContents page={page} editing={editing} descriptionId={descriptionId} />;
    const name = t(page.labelKey);
    return <>
        <span className="hub-icon"><AppGlyph page={page} />
            {badge>0 && <span className="luma-hub-count" aria-label={badge+' unread'}>{badge>99?'99+':badge}</span>}
            {pinned && <span className="hub-pin" aria-hidden="true"><Pin size={9} fill="currentColor" /></span>}
        </span>
        <span className={'hub-name' + (name.length > 12 ? ' long-name' : '')}>{name}</span>
    </>;
}

function HubTile({ page, list, pinned, editing, badge, hidden, onSelect, onHold, startDrag, offset, consumeDrag, step }) {
    const { t } = useTranslation();
    const hold = useLongPressMenu(editing ? null : onHold);
    return <div className="hub-slot" data-slot={page.id}>
        <button type="button" className={'hub-tile ' + (list ? 'home-card' : 'hub-grid-tile')}
            aria-label={t(list ? cardTitleKey(page) : page.labelKey)} aria-describedby={list ? 'hub-desc-' + page.id : undefined}
            aria-haspopup={editing ? undefined : 'dialog'}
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
            onClick={() => { if (!consumeDrag() && !editing) onSelect(); }}>
            <TileContents page={page} descriptionId={'hub-desc-' + page.id} list={list} pinned={pinned} editing={editing} badge={badge} />
        </button>
    </div>;
}

export default function BuildersHub() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { user, notifications=[], unreadCount=0 } = useAuth();
    const badges = {notifications:unreadCount};
    for (const note of notifications || []) {
        if(note.isRead)continue;
        let data=note.data;
        if(typeof data==='string') {try{data=JSON.parse(data);}catch{continue;}}
        const path=data?.link?.split(/[?#]/)[0];
        const page=Object.values(NAV_PAGES_BY_ID).find(p=>path===p.path || path?.startsWith(p.path+'/'));
        const id=page?.id || (note.type==='NEW_MESSAGE'?'messages':null);
        if(id && id!=='notifications')badges[id]=(badges[id] || 0)+1;
    }
    const { flags } = useFeatureFlags();
    const { order, pins, view, setView, move, togglePin } = useHubLayout(user?.id);
    const ids = order.filter(id => pageEnabled(NAV_PAGES_BY_ID[id], flags, user));
    const list = view === 'list';
    const [editing, setEditing] = useState(false);
    const [menu, setMenu] = useState(null);
    const [hover, setHover] = useState(null);
    const [notice, setNotice] = useState('');
    const surface = useRef(null);
    const slots = useRef(new Map());
    const finger = useRef(null);
    const { capture, play } = useFlipLayout([surface]);
    const { dragging, ghostRef, startDrag, consumeDrag } = usePointerDrag({
        onDragStart() {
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
        move(id, target);
        setNotice(t('hub.moved', {page: t(NAV_PAGES_BY_ID[id].labelKey), position: ids.indexOf(target) + 1}));
    }
    function arrange() {
        setEditing(true);
        setMenu(null);
    }
    const showPage = NAV_PAGES_BY_ID[menu];
    const ghost = dragging && NAV_PAGES_BY_ID[dragging.id];
    return <div className="home-page builders-hub">
        <section className="home-content hub-library" aria-labelledby="hub-apps">
            <div className="hub-toolbar">
                <h2 id="hub-apps">{t('hub.title')}</h2>
                <div className="hub-views" role="group" aria-label={t('hub.view')}>
                    {[['grid', LayoutGrid], ['list', List]].map(([mode, Icon]) =>
                        <button key={mode} type="button" aria-label={t('hub.' + mode)} aria-pressed={view === mode}
                            onClick={() => setView(mode)}><Icon size={17} /></button>)}
                </div>
                <button type="button" className="hub-arrange" onClick={() => editing ? setEditing(false) : arrange()}>
                    {editing ? <Check size={15} /> : <Grip size={15} />}{t(editing ? 'hub.done' : 'hub.arrange')}
                </button>
            </div>
            <div ref={surface} className={'hub-surface ' + (list ? 'hub-list home-cards' : 'hub-grid') + (editing ? ' is-editing' : '') + (dragging ? ' is-dragging' : '')}>
                {ids.map(id => <HubTile key={id} page={NAV_PAGES_BY_ID[id]} badge={badges[id] || 0} list={list} editing={editing}
                    pinned={pins.includes(id)} hidden={dragging?.id === id}
                    offset={offsetFor(id)} startDrag={startDrag} consumeDrag={consumeDrag} step={step}
                    onHold={() => setMenu(id)} onSelect={() => navigate(NAV_PAGES_BY_ID[id].path, { state: { fromPage: '/hub' } })} />)}
            </div>
        </section>
        <div className="hub-sr" aria-live="polite">{notice}</div>
        {ghost && createPortal(<div ref={ghostRef} aria-hidden="true" className={'hub-ghost hub-tile ' + (list ? 'home-card' : 'hub-grid-tile')}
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
            <button type="button" onClick={arrange}><Grip />{t('hub.rearrange')}</button>
        </ModerationSheet>}
    </div>;
}
