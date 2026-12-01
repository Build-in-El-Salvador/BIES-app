import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

const CODE_LENGTH = 6;

/** Seconds left before another code may be sent; `start(n)` restarts it. */
export function useCountdown() {
    const [left, setLeft] = useState(0);
    useEffect(() => {
        if (left <= 0) return undefined;
        const timer = setTimeout(() => setLeft((s) => s - 1), 1000);
        return () => clearTimeout(timer);
    }, [left]);
    return [left, setLeft];
}

/**
 * The 6-digit code we emailed, for confirming account deletion or taking the
 * key. The parent owns the submit button: these steps never submit on their
 * own, since they can't be undone.
 */
const CodeField = ({ id, email, value, onChange, onResend, resendIn, busy }) => {
    const { t } = useTranslation();
    // In the design kit's field style (design/areas/settings.css).
    return (
        <div className="st-code">
            <p className="st-step">{t('account.code.sent', { email })}</p>
            <label htmlFor={id} className="lk-field">{t('account.code.label')}
                <input
                    id={id}
                    className="st-code-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]*"
                    maxLength={CODE_LENGTH}
                    placeholder="000000"
                    value={value}
                    onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH))}
                    autoFocus
                />
            </label>
            <button type="button" className="lk-textlink" onClick={onResend} disabled={busy || resendIn > 0}>
                {resendIn > 0 ? t('account.code.resendIn', { count: resendIn }) : t('account.code.resend')}
            </button>
            <p className="st-muted">{t('account.code.checkSpam')}</p>
        </div>
    );
};

export const isCompleteCode = (value) => value.length === CODE_LENGTH;

export default CodeField;
