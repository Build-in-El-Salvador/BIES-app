import { useState, useRef, useLayoutEffect, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, Minus, Plus, RotateCcw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import AppGlyph from '../components/AppGlyph';
import { useBottomNav } from '../context/BottomNavContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import usePointerDrag from '../hooks/usePointerDrag';
import useFlipLayout from '../hooks/useFlipLayout';
import { NAV_PAGES, NAV_PAGES_BY_ID, pageEnabled, visibleTabs, MAX_TABS, MIN_TABS } from '../config/navPages';
import BackButton from '../components/BackButton';
import { Btn, PageTitle, STROKE } from '../design/kit';
import { tileTone } from '../design/sections';
import { ErrorLine } from './settings/SettingsKit';

const clamp = (n, min, max) => Math.min(Math.max(n, min), max);
const sameOrder = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// The palette's order: the design study's `mains`, then anything else.
const STUDY_ORDER = ['directory', 'events', 'community', 'messages', 'members', 'profile', 'wallet', 'feed', 'farms', 'trusted', 'dining', 'health',
    'talent', 'opportunities', 'notifications', 'marketplace', 'courses', 'leaderboard', 'dashboard', 'settings', 'hub', 'feedback'];
const studyRank = (id) => { const i = STUDY_ORDER.indexOf(id); return i === -1 ? STUDY_ORDER.length : i; };

/**
 * Settings → Customize navigation (the design study's navbar): the bottom
 * bar's five positions in a tray, the pages that can go there below it.
 * Drag an icon onto a position (dragging one out of the tray removes it), or
 * tap an icon, then a position: tapping two positions swaps them. Every
 * change is saved at once (BottomNavContext), so the footer's key is Done.
 *
 * The tray shows the bar as the dock shows it (navPages visibleTabs): a page
 * whose feature is off gives its place to the next one there, and a change
 * saves what's shown. All movement is animated by one FLIP pass
 * (useFlipLayout).
 */
const CustomizeNavbar = ({ backTo = '/settings' }) => {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { tabs, updateTabs, resetTabs, isCustomized, saveError } = useBottomNav();

    const dockRef = useRef(null);
    const gridRef = useRef(null);
    const hoverIndexRef = useRef(null); // mirrors hoverIndex for synchronous reads on drop
    const slotWidthRef = useRef(0); // a position's width, refreshed on every drag move
    const [hoverIndex, setHoverIndex] = useState(null);
    const [flybackId, setFlybackId] = useState(null); // icon kept hidden while its ghost flies home
    const [outOver, setOutOver] = useState(false); // a tray icon dragged over the palette (to remove it)
    // A tap's pick: { id } from the palette, or { slot, id } in the tray.
    const [choice, setChoice] = useState(null);

    const { capture, play } = useFlipLayout([gridRef, dockRef]);

    // Play the FLIP captured just before the commit, right after both sections re-lay-out.
    useLayoutEffect(() => {
        play();
    }, [tabs, play]);

    const { flags } = useFeatureFlags();
    const { user } = useAuth();
    const { state } = useLocation();
    const hubPage = NAV_PAGES_BY_ID[state?.hubPage]?.id;
    const featureOn = (p) => pageEnabled(p, flags, user);
    useEffect(() => {
        if (!hubPage) return;
        const tile = document.querySelector('.st-navbar [data-page-id="' + hubPage + '"]');
        tile?.scrollIntoView({ block: 'nearest' });
        tile?.focus({ preventScroll: true });
    }, [hubPage]);

    // What the dock shows (F-21): switched-off pages give way, as in the dock.
    const dockPages = visibleTabs(tabs, featureOn);
    const shown = dockPages.map((p) => p.id);
    const gridPages = NAV_PAGES.filter((p) => !shown.includes(p.id)).filter(featureOn)
        .sort((a, b) => studyRank(a.id) - studyRank(b.id));
    const label = (id) => t(NAV_PAGES_BY_ID[id].labelKey);

    const commit = (next, rects) => {
        setChoice(null);
        if (sameOrder(next, shown)) return false;
        capture(rects);
        updateTabs(next);
        return true;
    };

    const setHover = (idx) => {
        if (idx !== hoverIndexRef.current) {
            hoverIndexRef.current = idx;
            setHoverIndex(idx);
        }
    };

    const handleDragMove = ({ id, source, x, y }) => {
        const dock = dockRef.current;
        if (!dock) return;
        const r = dock.getBoundingClientRect();
        slotWidthRef.current = r.width / MAX_TABS;
        const over = y >= r.top - 16 && y <= r.bottom + 8 && x >= r.left && x <= r.right;
        setOutOver(source === 'dock' && !over);
        if (!over) {
            setHover(null);
            return;
        }
        // The tray always has MAX_TABS equal positions, so the hovered one
        // comes from that geometry; clamping to the visible count makes every
        // empty position mean "append".
        const visible = source === 'dock' ? shown.filter((tid) => tid !== id) : shown;
        const slot = Math.floor(((x - r.left) / r.width) * MAX_TABS);
        setHover(clamp(slot, 0, visible.length));
    };

    /** Fly the drag ghost back onto its source icon (cancelled / no-op drop). */
    const flyGhostBack = (id, source) => {
        const ghost = ghostRef.current;
        const container = source === 'dock' ? dockRef.current : gridRef.current;
        const target = container ? container.querySelector('[data-page-id="' + id + '"]') : null;
        if (!ghost || !target) return;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const to = target.getBoundingClientRect();
        const naturalWidth = ghost.offsetWidth;
        const scale = naturalWidth > 0 ? to.width / naturalWidth : 1;
        // The clone keeps the ghost's classes and its current inline
        // transform, so it starts exactly under the finger and survives the
        // real ghost unmounting on the next commit.
        const clone = ghost.cloneNode(true);
        document.body.appendChild(clone);
        setFlybackId(id); // hide the source icon while its clone flies home
        clone.getBoundingClientRect(); // commit the start position before transitioning
        clone.style.transition = 'transform 0.25s cubic-bezier(0.2, 0, 0, 1)';
        clone.style.transform = 'translate3d(' + to.left + 'px, ' + to.top + 'px, 0) scale(' + scale + ')';
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            target.style.opacity = ''; // restore before the clone vanishes — no blank frame
            clone.remove();
            setFlybackId((cur) => (cur === id ? null : cur));
        };
        clone.addEventListener('transitionend', finish);
        clone.addEventListener('transitioncancel', finish);
        setTimeout(finish, 400); // safety net if the transition never fires
    };

    const handleDragEnd = ({ id, source }) => {
        const idx = hoverIndexRef.current;
        let next = null;
        if (idx !== null) {
            // Dropped onto the tray: insert at idx, the rightmost icon giving way if full.
            const base = source === 'dock' ? shown.filter((tid) => tid !== id) : [...shown];
            if (base.length >= MAX_TABS) base.pop();
            base.splice(Math.min(idx, base.length), 0, id);
            next = base;
        } else if (source === 'dock' && shown.length > MIN_TABS) {
            // Dragged out of the tray: remove.
            next = shown.filter((tid) => tid !== id);
        }
        // The dropped icon FLIPs from under the finger (the ghost's rect)
        // into its destination; every other icon from its pre-commit rect.
        const ghostRect = ghostRef.current ? ghostRef.current.getBoundingClientRect() : null;
        if (!next || !commit(next, ghostRect ? { [id]: ghostRect } : undefined)) flyGhostBack(id, source);
        setHover(null);
        setOutOver(false);
    };

    const handleDragCancel = ({ id, source } = {}) => {
        if (id) flyGhostBack(id, source);
        setHover(null);
        setOutOver(false);
    };

    const { dragging, ghostRef, startDrag, consumeDrag } = usePointerDrag({
        onDragStart: () => setChoice(null),
        onDragMove: handleDragMove,
        onDragEnd: handleDragEnd,
        onDragCancel: handleDragCancel,
    });

    // A page from the palette goes into position `slot`: it takes the place
    // of the page there, or fills the first empty one.
    const placeAt = (slot, id) => {
        const next = [...shown];
        if (slot < next.length) next[slot] = id;
        else next.push(id);
        commit(next);
    };

    const tapPalette = (id) => {
        if (choice?.slot != null) placeAt(choice.slot, id);
        else setChoice(choice?.id === id ? null : { id });
    };

    const tapSlot = (slot) => {
        const id = shown[slot];
        if (choice && choice.slot == null) return placeAt(slot, choice.id);
        if (choice?.slot === slot) return setChoice(null);
        if (choice?.slot != null && choice.id) {
            // Two positions: swap them (to an empty one: move to the end).
            const next = [...shown];
            if (id) [next[choice.slot], next[slot]] = [id, choice.id];
            else next.push(next.splice(choice.slot, 1)[0]);
            return commit(next);
        }
        setChoice({ slot, id });
    };

    const removePicked = () => {
        if (!choice?.id || shown.length <= MIN_TABS) return;
        commit(shown.filter((tid) => tid !== choice.id));
    };

    const handleReset = () => {
        setChoice(null);
        if (!isCustomized) return;
        capture();
        resetTabs();
    };

    const done = () => {
        if ((window.history.state?.idx ?? 0) > 0) navigate(-1);
        else navigate(hubPage ? '/hub' : backTo, { replace: true });
    };

    const draggedDockId = dragging && dragging.source === 'dock' ? dragging.id : null;
    const visibleDockIds = draggedDockId ? shown.filter((tid) => tid !== draggedDockId) : shown;
    const slotWidth = slotWidthRef.current;
    const ghostPage = dragging ? NAV_PAGES_BY_ID[dragging.id] : null;
    const picked = choice?.id;
    const hint = picked ? t('st.navbar.pickedHint', { page: label(picked) })
        : choice ? t('st.navbar.slotHint') : t('st.navbar.hint');

    const tile = (page) => <span className={'lk-app-tile lk-tone-' + tileTone(page.id)}><AppGlyph page={page} /></span>;

    return (
        <div className="lk-page st-page st-navbar">
            <BackButton to={hubPage ? '/hub' : backTo} />
            <PageTitle title={t('st.navbar.title')} />
            <p className="lk-lede st-edit-hint" aria-live="polite">{hint}</p>
            {saveError && <ErrorLine>{t('customNav.saveError', { defaultValue: 'Could not sync to your account — changes are saved on this device only.' })}</ErrorLine>}
            <p className="st-note st-desktop-note">{t('customNav.desktopNote')}</p>

            <div className="st-edit-tray">
                <div className="st-tray-head">
                    <strong>{t('st.navbar.trayTitle')}</strong>
                    <span>{t('st.navbar.count', { count: shown.length, max: MAX_TABS })}</span>
                </div>
                <div className={'st-edit-slots' + (dragging ? ' st-dragging' : '')} ref={dockRef} data-testid="nav-dock" aria-label={t('st.navbar.positions')}>
                    {Array.from({ length: MAX_TABS }, (_, i) => {
                        const page = dockPages[i];
                        const isPicked = choice?.slot === i;
                        if (!page) {
                            return <button key={'empty-' + i} type="button" className={'st-edit-tile st-in-slot' + (isPicked ? ' st-picked' : '') + (hoverIndex === i && dragging ? ' st-over-slot' : '')}
                                aria-pressed={isPicked} aria-label={t('st.navbar.emptyAria', { position: i + 1 })} onClick={() => tapSlot(i)}>
                                <span className="st-empty-tile"><Plus strokeWidth={STROKE} aria-hidden="true" /></span>
                                <span className="st-tile-label">{t('st.navbar.empty')}</span>
                            </button>;
                        }
                        const isDragged = page.id === draggedDockId;
                        // While hovering, every other icon shifts to the position it
                        // will take after the drop, so the drop causes no jump.
                        let transform = 'none';
                        if (hoverIndex !== null && !isDragged && slotWidth) {
                            const vIdx = visibleDockIds.indexOf(page.id);
                            const finalIdx = vIdx < hoverIndex ? vIdx : vIdx + 1;
                            const shift = (finalIdx - i) * slotWidth;
                            if (shift) transform = 'translateX(' + shift + 'px)';
                        }
                        return <button key={page.id} type="button"
                            className={'st-edit-tile st-in-slot' + (isPicked ? ' st-picked' : '') + (hubPage === page.id ? ' st-origin' : '')}
                            data-testid={'dock-icon-' + page.id} data-page-id={page.id} aria-pressed={isPicked}
                            aria-label={t('st.navbar.slotAria', { position: i + 1, page: label(page.id) })}
                            onPointerDown={(e) => startDrag(e, page.id, 'dock')}
                            onClick={() => { if (!consumeDrag()) tapSlot(i); }}
                            // Opacity, not visibility: the drag hook keeps pointer capture
                            // on this element, and a hidden one would end the drag.
                            style={{ transform, opacity: isDragged || flybackId === page.id ? 0 : 1 }}>
                            {tile(page)}
                            <span className="st-tile-label">{label(page.id)}</span>
                        </button>;
                    })}
                </div>
            </div>

            <div className="st-editor-section">
                <h2>{t('st.navbar.available')}</h2>
                <button type="button" className="lk-textlink" data-testid="nav-reset" onClick={handleReset}>
                    <RotateCcw strokeWidth={STROKE} aria-hidden="true" />{t('st.navbar.reset')}
                </button>
            </div>
            <div className={'st-edit-palette' + (outOver ? ' st-drop-out' : '')} ref={gridRef} aria-label={t('st.navbar.available')}>
                {gridPages.map((p) => {
                    const isPicked = choice?.slot == null && choice?.id === p.id;
                    const style = dragging?.id === p.id ? { opacity: 0.35 } : flybackId === p.id ? { opacity: 0 } : undefined;
                    return <button key={p.id} type="button"
                        className={'st-edit-tile' + (isPicked ? ' st-picked' : '') + (hubPage === p.id ? ' st-origin' : '')}
                        data-testid={'grid-icon-' + p.id} data-page-id={p.id} aria-pressed={isPicked}
                        aria-label={t('st.navbar.pickAria', { page: label(p.id) })}
                        onPointerDown={(e) => startDrag(e, p.id, 'grid')}
                        onClick={() => { if (!consumeDrag()) tapPalette(p.id); }}
                        style={style}>
                        {tile(p)}
                        <span className="st-tile-label">{label(p.id)}</span>
                    </button>;
                })}
            </div>

            <div className="st-edit-footer">
                {choice?.slot != null && picked && shown.length > MIN_TABS && <Btn variant="secondary" icon={Minus} onClick={removePicked}>
                    {t('st.navbar.remove', { page: label(picked) })}</Btn>}
                <Btn icon={Check} onClick={done}>{t('customNav.done')}</Btn>
            </div>

            {ghostPage && (
                <div ref={ghostRef} className="st-drag-ghost" data-testid="drag-ghost">
                    {tile(ghostPage)}
                </div>
            )}
        </div>
    );
};

export default CustomizeNavbar;
