import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { appleSignInAvailable } from '../services/appleSignIn';
import { STROKE } from '../design/kit';
import './AppleSignInButton.css';

/** Apple's logo, as on Apple's own Sign in with Apple button. */
const AppleLogo = () => (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
    </svg>
);

/**
 * "Sign in with Apple", in the iOS app only (nothing elsewhere): Apple's
 * black button, full width, as Apple's guidelines draw it. A success goes on
 * as email sign-in's does (`onSuccess`, with { user, isNewUser }): the terms,
 * the name and the membership screens follow from the account. Closing
 * Apple's sheet does nothing; a failure says so in a line under the button.
 */
export default function AppleSignInButton({ onSuccess }) {
    const { t } = useTranslation();
    const { loginWithApple } = useAuth();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const running = useRef(false);
    if (!appleSignInAvailable()) return null;

    const explain = (result) => {
        switch (result.reason) {
            case 'suspended': return t('emailSignIn.errors.suspended');
            case 'deleted': return t('emailSignIn.errors.deleted');
            case 'nostr_account': return t('emailSignIn.errors.nostrAccount');
            case 'apple_other_id': return t('appleSignIn.errors.otherId');
            case 'apple_unavailable': return t('appleSignIn.errors.unavailable');
            default: return t('appleSignIn.errors.failed');
        }
    };

    const signIn = async () => {
        if (running.current) return;
        running.current = true;
        setBusy(true);
        setError('');
        const result = await loginWithApple();
        running.current = false;
        setBusy(false);
        if (result.success) onSuccess(result);
        else if (!result.cancelled) setError(explain(result));
    };

    return <div className="apple-signin">
        <button type="button" className="apple-signin-button" onClick={signIn} disabled={busy} aria-busy={busy}>
            {busy ? <Loader2 className="apple-signin-spin" strokeWidth={STROKE} aria-hidden="true" /> : <AppleLogo />}
            <span>{t('appleSignIn.button')}</span>
        </button>
        {error && <p className="apple-signin-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{error}</p>}
    </div>;
}
