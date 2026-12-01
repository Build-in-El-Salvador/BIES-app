// The Settings area's own pieces on top of the design kit (design/kit.jsx).
// Styles: design/areas/settings.css.
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { STROKE, Switch } from '../../design/kit';
import '../../design/areas/settings.css';

/**
 * The study's bare setting line (its `.setting`): the label, then a switch,
 * with no icon. The whole line toggles it. `note` is a line under the
 * label, where the app has more to say than the study.
 */
export function Toggle({ label, note, checked, onChange, disabled, testId }) {
    return <label className={'lk-setting st-toggle' + (disabled ? ' st-dim' : '')}>
        <span>{label}{note && <small>{note}</small>}</span>
        <Switch checked={checked} onChange={onChange} disabled={disabled} data-testid={testId} />
    </label>;
}

/** A failed load or save, with an optional retry. */
export function ErrorLine({ children, action }) {
    return <p className="st-error" role="alert">
        <AlertCircle strokeWidth={STROKE} aria-hidden="true" /><span>{children}</span>{action}
    </p>;
}

/** A note under a group: what the settings above cover. */
export const Note = ({ children }) => <p className="st-note">{children}</p>;

/** Something to know before the settings above work here (a warm note). */
export function Notice({ icon: Icon = AlertTriangle, children, action }) {
    return <div className="st-notice" role="status">
        <Icon strokeWidth={STROKE} aria-hidden="true" /><span>{children}</span>{action}
    </div>;
}
