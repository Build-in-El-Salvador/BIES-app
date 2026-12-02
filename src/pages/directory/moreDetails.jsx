// "More details": the listing forms' optional fields that the design
// study's short form leaves out (a listing's hours and logo, a talent's rate
// and proof of work, an opportunity's pay and closing day, a market
// listing's other categories). The form keeps the study's layout and gains
// one row in the style of its Listing actions rows; the row opens a page of
// its own with these fields. The app bar's back key, Android's Back and the
// edge swipe bring the form back, and nothing is lost: the fields live in
// the form's state and are saved with it.
// Styles: design/areas/directory.css (.lkd-md-*).
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, ListPlus } from 'lucide-react';
import { Btn, STROKE, Switch } from '../../design/kit';
import { useRegisterBack } from '../../design/chrome';
import { addBackHandler } from '../../utils/backHandlers';

/** "a, b, c" → ['a', 'b', 'c']: trimmed, each at most `maxLength`, no repeats, at most `max`. */
export const listOf = (text, max, maxLength) =>
    [...new Set(String(text || '').split(',').map((s) => s.trim().slice(0, maxLength)).filter(Boolean))].slice(0, max);

/** A saved list, as the field shows it. */
export const listText = (list) => (Array.isArray(list) ? list.filter(Boolean).join(', ') : '');

/**
 * Whether the More details page is open, and where the view goes each way:
 * to the top of the page (or to a field to fix) when it opens, back to the
 * row when it closes.
 */
export function useMoreDetails() {
    const [state, setState] = useState({ open: false, focus: null, n: 0 });
    const row = useRef(null);
    useEffect(() => {
        if (!state.n) return;
        if (state.open) {
            const el = state.focus && document.getElementById(state.focus);
            if (el) {
                el.scrollIntoView({ block: 'center' });
                el.focus({ preventScroll: true });
            } else window.scrollTo(0, 0);
        } else {
            row.current?.scrollIntoView({ block: 'center' });
            row.current?.focus({ preventScroll: true });
        }
    }, [state.n]);
    return {
        open: state.open,
        row,
        /** Opens the page; `focus` is the id of a field to fix there. */
        show: (focus = null) => setState((s) => ({ open: true, focus, n: s.n + 1 })),
        hide: () => setState((s) => ({ open: false, focus: null, n: s.n + 1 })),
    };
}

/** The form's row that opens the page: as a Listing actions row, with how many details are added. */
export function MoreDetailsRow({ more, count = 0 }) {
    const { t } = useTranslation();
    return <button type="button" ref={more.row} className="lkd-md-row" onClick={() => more.show()}>
        <ListPlus strokeWidth={STROKE} aria-hidden="true" />
        <strong>{t('lkf.more.title')}</strong>
        <small>{count ? t('lkd.form.added', { count }) : t('lkd.form.optional')}</small>
        <ChevronRight className="lkd-md-chevron" strokeWidth={STROKE} aria-hidden="true" />
    </button>;
}

/** The page: its title and note, the groups of fields, then Done (back to the form). */
export function MoreDetailsPage({ more, lede, children }) {
    const { t } = useTranslation();
    const hide = useRef(more.hide);
    hide.current = more.hide;
    useRegisterBack(() => hide.current());
    useEffect(() => addBackHandler(() => hide.current()), []);
    return <div className="lk-page lkd-form lkd-md-page">
        <h1 className="lk-title">{t('lkf.more.title')}</h1>
        <p className="lk-lede">{lede || t('lkf.more.lede')}</p>
        <div className="lkd-editor">
            {children}
            <Btn block onClick={() => hide.current()}>{t('lkd.form.done')}</Btn>
        </div>
    </div>;
}

/** A group of fields on the page, with its heading and an optional note. */
export function DetailsGroup({ title, hint, children }) {
    return <section className="lk-form-group lkd-md-group">
        <h2>{title}</h2>
        {hint && <p>{hint}</p>}
        {children}
    </section>;
}

/** A yes-or-no detail: the label (and a note), then a switch. The whole line toggles it. */
export function SwitchLine({ label, note, checked, onChange, id }) {
    const auto = useId();
    const fieldId = id || auto;
    return <label className="lk-setting lkd-md-switch" htmlFor={fieldId}>
        <span>{label}{note && <small>{note}</small>}</span>
        <Switch id={fieldId} checked={checked} onChange={onChange} />
    </label>;
}

/** Several choices: `options` are [value, label] pairs, `value` the chosen ones. */
export function CheckList({ legend, options, value, onChange, id, columns = false }) {
    const toggle = (key) => onChange(value.includes(key) ? value.filter((x) => x !== key) : [...value, key]);
    return <fieldset className={'lkd-choices lkd-md-checks' + (columns ? ' lkd-md-columns' : '')} id={id} tabIndex={-1}>
        {legend && <legend>{legend}</legend>}
        {options.map(([key, label]) => <label key={key} className="lkd-filter-check">
            <input type="checkbox" checked={value.includes(key)} onChange={() => toggle(key)} />{label}
        </label>)}
    </fieldset>;
}
