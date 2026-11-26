import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import './Moderation.css';

// While any sheet is open the app behind it is inert: no Tab into it, no
// clicks, nothing for a screen reader. The sheets live outside #root.
let openSheets = 0;
const appRoot = () => document.getElementById('root');

/**
 * The sheet Report, Block and the terms of use open in: over the page, on
 * document.body so no menu's styles clip it. Escape and a tap outside close
 * it, unless `onClose` is left out. Give each step its own `key`, so the new
 * step takes focus and is announced.
 */
const ModerationSheet = ({ title, onClose, children, className = '', avoidKeyboard = false, closeLabel, closeIcon: CloseIcon = X }) => {
    const { t } = useTranslation();
    const sheetRef = useRef(null);
    const overlayRef = useRef(null);
    const titleId = useId();
    // Kept in a ref: a new onClose each render must not re-run the effect,
    // which would pull focus out of a field being typed in.
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useEffect(() => {
        const previous = document.activeElement;
        if (openSheets++ === 0) appRoot()?.setAttribute('inert', '');
        sheetRef.current?.focus();
        const onKey = (e) => { if (e.key === 'Escape') onCloseRef.current?.(); };
        document.addEventListener('keydown', onKey);
        const overflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.removeEventListener('keydown', onKey);
            document.body.style.overflow = overflow;
            if (--openSheets === 0) appRoot()?.removeAttribute('inert');
            // Back where the member was, if that is still on the page.
            if (previous && previous !== document.body && previous.isConnected) previous.focus({ preventScroll: true });
        };
    }, []);

    useEffect(() => {
        const viewport = window.visualViewport;
        const overlay = overlayRef.current;
        if (!avoidKeyboard || !viewport || !overlay) return;
        const fitViewport = () => {
            overlay.style.top = viewport.offsetTop + 'px';
            overlay.style.height = viewport.height + 'px';
            overlay.style.bottom = 'auto';
        };
        fitViewport();
        viewport.addEventListener('resize', fitViewport);
        viewport.addEventListener('scroll', fitViewport);
        return () => {
            viewport.removeEventListener('resize', fitViewport);
            viewport.removeEventListener('scroll', fitViewport);
            overlay.style.removeProperty('top');
            overlay.style.removeProperty('height');
            overlay.style.removeProperty('bottom');
        };
    }, [avoidKeyboard]);

    return createPortal(
        <div ref={overlayRef} className="mod-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) onCloseRef.current?.(); }}>
            <div
                className={`mod-sheet ${className}`}
                style={avoidKeyboard ? { maxHeight: '100%' } : undefined}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                ref={sheetRef}
            >
                <div className="mod-head">
                    <h2 className="mod-title" id={titleId}>{title}</h2>
                    {onClose && (
                        <button type="button" data-swipe-back="" className="mod-close" onClick={onClose} aria-label={closeLabel || t('common.close')}>
                            <CloseIcon size={20} />
                        </button>
                    )}
                </div>
                {children}
            </div>
        </div>,
        document.body,
    );
};

export default ModerationSheet;
