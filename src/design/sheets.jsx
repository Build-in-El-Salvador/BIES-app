// The study's two kinds of sheet, plus its left drawer:
// - TopSheet hangs from the top edge (menus, filters, the "…" actions, add choosers);
// - BottomSheet rises from the bottom (pickers, details, confirmations);
// - SideSheet is the shortcut menu.
// Not <dialog>: showModal needs iOS 15.4 and the app supports 15.0. Each one
// is a portal with a scrim, takes the focus and gives it back, keeps Tab
// inside, closes on Escape, the scrim and Android's Back, and makes the page
// behind it inert while it's open.
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { addBackHandler } from '../utils/backHandlers';
import { STROKE } from './kit';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function useModal(panel, onClose) {
    const close = useRef(onClose);
    close.current = onClose;
    useEffect(() => {
        const trigger = document.activeElement;
        const root = document.getElementById('root');
        const wasInert = root?.inert;
        const wasHidden = root?.getAttribute('aria-hidden');
        if (root) {
            root.inert = true;
            root.setAttribute('aria-hidden', 'true');
        }
        const frame = requestAnimationFrame(() => {
            const node = panel.current;
            if (node && !node.contains(document.activeElement)) (node.querySelector(FOCUSABLE) || node).focus({ preventScroll: true });
        });
        function onKey(e) {
            if (e.key === 'Escape') {
                e.preventDefault();
                close.current();
            } else if (e.key === 'Tab' && panel.current) {
                const items = [...panel.current.querySelectorAll(FOCUSABLE)].filter((el) => el.getClientRects().length);
                if (!items.length) return;
                const first = items[0], last = items[items.length - 1];
                if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            }
        }
        document.addEventListener('keydown', onKey);
        const removeBack = addBackHandler(() => close.current());
        return () => {
            cancelAnimationFrame(frame);
            document.removeEventListener('keydown', onKey);
            removeBack();
            if (root) {
                root.inert = Boolean(wasInert);
                if (wasHidden == null) root.removeAttribute('aria-hidden');
                else root.setAttribute('aria-hidden', wasHidden);
            }
            if (trigger?.isConnected) trigger.focus?.({ preventScroll: true });
        };
    }, []);
}

function Sheet({ edge, title, onClose, closeLabel, children, className = '', labelledBy, headExtra }) {
    const { t } = useTranslation();
    const panel = useRef(null);
    const titleId = useId();
    useModal(panel, onClose);
    return createPortal(<>
        <button type="button" className="lk-scrim" tabIndex={-1} aria-hidden="true" onClick={onClose} />
        <section ref={panel} className={'lk-sheet lk-' + edge + (className ? ' ' + className : '')} role="dialog" aria-modal="true"
            aria-labelledby={labelledBy || titleId} tabIndex={-1}>
            {edge === 'bottom' && <div className="lk-sheet-bar" aria-hidden="true" />}
            <div className="lk-sheet-head">
                <h2 id={titleId}>{title}</h2>
                {headExtra}
                <button type="button" className="lk-sheet-close" onClick={onClose} aria-label={closeLabel || t('lk.close')}>
                    <span><X strokeWidth={STROKE} aria-hidden="true" /></span>
                </button>
            </div>
            {edge === 'top' ? <div className="lk-sheet-body">{children}</div> : children}
        </section>
    </>, document.body);
}

/** Render it while it's open: `{open && <TopSheet …/>}`. */
export const TopSheet = (props) => <Sheet edge="top" {...props} />;
export const BottomSheet = (props) => <Sheet edge="bottom" {...props} />;
export const SideSheet = (props) => <Sheet edge="side" {...props} />;
