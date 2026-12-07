import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Mail, Loader2, AlertCircle } from 'lucide-react';
import { AccessEmblem, Btn, Field, PageTitle, STROKE } from '../design/kit';
import { useAuth } from '../context/AuthContext';
import { openExternal } from '../utils/openExternal';
import { LEGAL_PAGES } from '../config/legal';
import { formatAsTyped, normalizeInviteCode } from '../utils/inviteCode';

const CODE_LENGTH = 6;

/**
 * Email sign-in: a 6-digit code by email, then a session. The first sign-in
 * creates the account, with a Nostr key BIES holds for the member. Used by
 * both Login and Signup.
 *
 * While sign-up is invite-only, a new address gets one more step after the
 * code: an invite code (no second email code; the server's signup ticket
 * stands for it). Nothing is made until a code that works is entered.
 *
 * @param {(result: { user, isNewUser }) => void} onSuccess
 * @param {import('react').ReactNode} [newHere] - in place of the "New to BIES?" line
 */
const EmailSignIn = ({ onSuccess, newHere, design = false, onStep }) => {
    const { t, i18n } = useTranslation();
    const { requestEmailCode, loginWithEmailCode, signUpWithInvite } = useAuth();
    const [step, setStep] = useState('email'); // 'email' | 'code' | 'invite'
    const [ticket, setTicket] = useState(null);
    const [invite, setInvite] = useState('');
    const [email, setEmail] = useState('');
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [resendIn, setResendIn] = useState(0);
    const [sentAt, setSentAt] = useState(0);
    // Two minutes after a code is sent: email may be busy (shown to everyone,
    // so it tells nothing about who has an account).
    const [waited, setWaited] = useState(false);

    const lang = i18n.language?.startsWith('es') ? 'es' : 'en';

    useEffect(() => {
        if (resendIn <= 0) return undefined;
        const timer = setTimeout(() => setResendIn((s) => s - 1), 1000);
        return () => clearTimeout(timer);
    }, [resendIn]);

    // The page around it (the member app's sign-in) follows the step.
    useEffect(() => { onStep?.(step); }, [step, onStep]);

    useEffect(() => {
        setWaited(false);
        if (step !== 'code') return undefined;
        const timer = setTimeout(() => setWaited(true), 2 * 60 * 1000);
        return () => clearTimeout(timer);
    }, [step, sentAt]);

    const explain = (result) => {
        switch (result.reason) {
            case 'rate_limited':
                return t('emailSignIn.errors.rateLimited', { count: Math.max(1, Math.ceil((result.retryAfterSeconds || 60) / 60)) });
            case 'busy':
                return t('emailSignIn.errors.busy');
            case 'send_failed':
                return t('emailSignIn.errors.sendFailed');
            case 'invalid_code':
                return result.attemptsLeft > 0
                    ? t('emailSignIn.errors.wrongCode', { count: result.attemptsLeft })
                    : t('emailSignIn.errors.codeUsedUp');
            case 'code_expired':
                return t('emailSignIn.errors.codeExpired');
            case 'suspended':
                return t('emailSignIn.errors.suspended');
            case 'deleted':
                return t('emailSignIn.errors.deleted');
            case 'nostr_account':
                return t('emailSignIn.errors.nostrAccount');
            case 'invite_invalid':
                return t('invite.errors.invalid');
            case 'invite_rate_limited':
                return t('invite.errors.tooMany');
            case 'ticket_expired':
                return t('invite.errors.ticketExpired');
            default:
                return result.error || t('emailSignIn.errors.generic');
        }
    };

    const sendCode = async (e) => {
        e?.preventDefault();
        const address = email.trim();
        if (!address || busy) return;
        setBusy(true);
        setError('');
        const result = await requestEmailCode(address, lang);
        setBusy(false);
        if (result.success) {
            setStep('code');
            setCode('');
            setSentAt(Date.now());
            setResendIn(result.resendAfterSeconds || 60);
        } else {
            setError(explain(result));
            if (result.reason === 'rate_limited' && result.retryAfterSeconds) setResendIn(result.retryAfterSeconds);
        }
    };

    const verify = async (value = code) => {
        if (value.length !== CODE_LENGTH || busy) return;
        setBusy(true);
        setError('');
        const result = await loginWithEmailCode(email.trim(), value);
        setBusy(false);
        if (result.success) {
            onSuccess(result);
        } else if (result.signupTicket) {
            // A new address, and sign-up is invite-only.
            setTicket(result.signupTicket);
            setStep('invite');
            setError(result.reason === 'invite_required' ? '' : explain(result));
        } else {
            setError(explain(result));
            setCode('');
        }
    };

    const backToEmail = () => {
        setStep('email');
        setError('');
        setCode('');
        setTicket(null);
        setInvite('');
    };

    const submitInvite = async (e) => {
        e.preventDefault();
        if (busy || !normalizeInviteCode(invite)) return;
        setBusy(true);
        setError('');
        const result = await signUpWithInvite(email.trim(), ticket, invite);
        setBusy(false);
        if (result.success) {
            onSuccess(result);
        } else if (result.reason === 'ticket_expired') {
            backToEmail();
            setError(explain(result));
        } else {
            if (result.signupTicket) setTicket(result.signupTicket);
            setError(explain(result));
        }
    };

    const onCodeChange = (e) => {
        const digits = e.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH);
        setCode(digits);
        // Typed or pasted the whole code: sign in without another tap.
        if (digits.length === CODE_LENGTH) verify(digits);
    };

    const openLegal = (e, page) => {
        e.preventDefault();
        openExternal(LEGAL_PAGES[lang][page]);
    };

    // The member app: the design study's sign-in (login, loginCode). The
    // consent line is the page's own (pages/Login.jsx), at its foot.
    if (design) {
        const alert = error && <p className="wa-alert" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{error}</p>;
        if (step === 'email') return <form onSubmit={sendCode} className="wa-auth-form">
            {alert}
            <Field label={t('emailSignIn.emailLabel')} id="email-signin-address" type="email" inputMode="email" autoComplete="email"
                autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={254}
                placeholder={t('emailSignIn.emailPlaceholder')} value={email} onChange={(e) => setEmail(e.target.value)} />
            <Btn block type="submit" icon={busy ? Loader2 : Mail} disabled={busy}>{busy ? t('emailSignIn.sending') : t('emailSignIn.sendCode')}</Btn>
        </form>;
        if (step === 'invite') return <form onSubmit={submitInvite} className="wa-auth-form">
            <p className="lk-lede">{t('invite.noAccountYet', { email: email.trim() })}</p>
            {alert}
            <Field label={t('invite.codeLabel')} id="email-signin-invite" autoComplete="off" autoCapitalize="characters" autoCorrect="off"
                spellCheck={false} maxLength={20} placeholder="BIES-XXXX-XXXX" value={invite} onChange={(e) => setInvite(formatAsTyped(e.target.value))} autoFocus />
            <Btn block type="submit" icon={busy ? Loader2 : undefined} disabled={busy || !normalizeInviteCode(invite)}>{t('invite.createAccount')}</Btn>
            <button type="button" className="wa-auth-link" onClick={backToEmail} disabled={busy}>{t('emailSignIn.changeEmail')}</button>
        </form>;
        return <>
            <AccessEmblem icon={Mail} tone="sky" />
            <PageTitle title={t('wa.login.checkEmail')} lede={t('wa.login.codeFor', { email: email.trim() })} />
            <form onSubmit={(e) => { e.preventDefault(); verify(); }} className="wa-auth-form">
                {alert}
                <Field label={t('wa.login.codeLabel')} id="email-signin-code" className="wa-code" type="text" inputMode="numeric"
                    autoComplete="one-time-code" pattern="[0-9]*" maxLength={CODE_LENGTH} placeholder="000000" aria-describedby="email-signin-hint"
                    value={code} onChange={onCodeChange} autoFocus />
                <p id="email-signin-hint" className="wa-access-hint">{waited ? t('emailSignIn.stillNothing') : t('wa.login.codeHint')}</p>
                <Btn block type="submit" icon={busy ? Loader2 : undefined} disabled={busy}>{busy ? t('emailSignIn.signingIn') : t('emailSignIn.signIn')}</Btn>
            </form>
            <button type="button" className="wa-auth-link" onClick={sendCode} disabled={busy || resendIn > 0}>
                <Mail strokeWidth={STROKE} aria-hidden="true" />{resendIn > 0 ? t('emailSignIn.resendIn', { count: resendIn }) : t('emailSignIn.resend')}</button>
            <button type="button" className="wa-auth-link" onClick={() => { setStep('email'); setError(''); setCode(''); }} disabled={busy}>
                {t('emailSignIn.changeEmail')}</button>
        </>;
    }

    return (
        <div className="email-signin">
            {error && (
                <div className="email-signin-error" role="alert">
                    <AlertCircle size={16} />
                    <span>{error}</span>
                </div>
            )}

            {step === 'email' ? (
                <form onSubmit={sendCode} className="email-signin-form">
                    <label htmlFor="email-signin-address" className="email-signin-label">
                        {t('emailSignIn.emailLabel')}
                    </label>
                    <div className="email-signin-field">
                        <Mail size={16} aria-hidden="true" />
                        <input
                            id="email-signin-address"
                            type="email"
                            inputMode="email"
                            autoComplete="email"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            placeholder={t('emailSignIn.emailPlaceholder')}
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            required
                        />
                    </div>
                    <button type="submit" className="email-signin-button" disabled={busy || !email.trim()}>
                        {busy ? <Loader2 size={18} className="email-signin-spin" /> : null}
                        <span>{busy ? t('emailSignIn.sending') : t('emailSignIn.sendCode')}</span>
                    </button>
                    {newHere ?? <p className="email-signin-hint">{t('emailSignIn.newHere')}</p>}
                    <p className="email-signin-legal">
                        {t('emailSignIn.consentBefore')}
                        <a href={LEGAL_PAGES[lang].terms} onClick={(e) => openLegal(e, 'terms')}>{t('emailSignIn.terms')}</a>
                        {t('emailSignIn.consentMiddle')}
                        <a href={LEGAL_PAGES[lang].privacy} onClick={(e) => openLegal(e, 'privacy')}>{t('emailSignIn.privacy')}</a>
                        {t('emailSignIn.consentAfter')}
                    </p>
                </form>
            ) : step === 'invite' ? (
                <form onSubmit={submitInvite} className="email-signin-form">
                    <p className="email-signin-sent">{t('invite.noAccountYet', { email: email.trim() })}</p>
                    <label htmlFor="email-signin-invite" className="email-signin-label">
                        {t('invite.codeLabel')}
                    </label>
                    <input
                        id="email-signin-invite"
                        className="email-signin-invite"
                        type="text"
                        autoComplete="off"
                        autoCapitalize="characters"
                        autoCorrect="off"
                        spellCheck={false}
                        maxLength={20}
                        placeholder="BIES-XXXX-XXXX"
                        value={invite}
                        onChange={(e) => setInvite(formatAsTyped(e.target.value))}
                        autoFocus
                    />
                    <button type="submit" className="email-signin-button" disabled={busy || !normalizeInviteCode(invite)}>
                        {busy ? <Loader2 size={18} className="email-signin-spin" /> : null}
                        <span>{t('invite.createAccount')}</span>
                    </button>
                    <div className="email-signin-actions">
                        <button type="button" onClick={backToEmail} disabled={busy}>
                            {t('emailSignIn.changeEmail')}
                        </button>
                    </div>
                </form>
            ) : (
                <form onSubmit={(e) => { e.preventDefault(); verify(); }} className="email-signin-form">
                    <p className="email-signin-sent">{t('emailSignIn.codeSent', { email: email.trim() })}</p>
                    <label htmlFor="email-signin-code" className="email-signin-label">
                        {t('emailSignIn.codeLabel')}
                    </label>
                    <input
                        id="email-signin-code"
                        className="email-signin-code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]*"
                        maxLength={CODE_LENGTH}
                        placeholder="000000"
                        value={code}
                        onChange={onCodeChange}
                        autoFocus
                    />
                    <button type="submit" className="email-signin-button" disabled={busy || code.length !== CODE_LENGTH}>
                        {busy ? <Loader2 size={18} className="email-signin-spin" /> : null}
                        <span>{busy ? t('emailSignIn.signingIn') : t('emailSignIn.signIn')}</span>
                    </button>
                    <div className="email-signin-actions">
                        <button type="button" onClick={sendCode} disabled={busy || resendIn > 0}>
                            {resendIn > 0 ? t('emailSignIn.resendIn', { count: resendIn }) : t('emailSignIn.resend')}
                        </button>
                        <button type="button" onClick={() => { setStep('email'); setError(''); setCode(''); }} disabled={busy}>
                            {t('emailSignIn.changeEmail')}
                        </button>
                    </div>
                    <p className="email-signin-hint">{waited ? t('emailSignIn.stillNothing') : t('emailSignIn.checkSpam')}</p>
                </form>
            )}

            <style>{`
                .email-signin { width: 100%; display: flex; flex-direction: column; gap: 0.75rem; }
                .email-signin-form { display: flex; flex-direction: column; gap: 0.75rem; width: 100%; }
                .email-signin-label { font-size: 0.97rem; font-weight: 600; color: var(--color-text, inherit); }
                .email-signin-field {
                    display: flex; align-items: center; gap: 0.5rem; box-sizing: border-box; width: 100%;
                    padding: 0.85rem 1.25rem; border: 1px solid var(--color-gray-200); border-radius: 9999px;
                    background: var(--color-surface); color: var(--color-gray-500);
                }
                .email-signin-field:focus-within { border-color: var(--color-primary); }
                .email-signin-field input {
                    flex: 1; min-width: 0; border: none; outline: none; background: transparent;
                    font-size: 1.06rem; color: var(--color-text, inherit);
                }
                .email-signin-code {
                    width: 100%; box-sizing: border-box; text-align: center; font-size: 1.75rem;
                    letter-spacing: 0.5em; padding: 0.75rem 0 0.75rem 0.5em; font-variant-numeric: tabular-nums;
                    border: 1px solid var(--color-gray-200); border-radius: 1rem; outline: none;
                    background: var(--color-surface); color: var(--color-text, inherit);
                }
                .email-signin-code:focus { border-color: var(--color-primary); }
                .email-signin-invite {
                    width: 100%; box-sizing: border-box; text-align: center; font-size: 1.15rem; font-weight: 700;
                    font-family: ui-monospace, 'SF Mono', Menlo, monospace; letter-spacing: 0.08em; padding: 0.85rem 1rem;
                    border: 1px solid var(--color-gray-200); border-radius: 1rem; outline: none;
                    background: var(--color-surface); color: var(--color-text, inherit);
                }
                .email-signin-invite:focus { border-color: var(--color-primary); }
                .email-signin-button {
                    display: flex; align-items: center; justify-content: center; gap: 0.5rem; width: 100%;
                    padding: 0.85rem 1.5rem; border: none; border-radius: 9999px; cursor: pointer;
                    background: var(--color-primary); color: #fff; font-size: 1.06rem; font-weight: 600;
                }
                .email-signin-button:disabled { opacity: 0.5; cursor: not-allowed; }
                .email-signin-actions {
                    display: flex; flex-direction: column; align-items: center; gap: 0.5rem;
                    font-size: 0.97rem; color: var(--color-gray-500);
                }
                .email-signin-actions button {
                    background: none; border: none; padding: 0; cursor: pointer;
                    color: var(--color-primary); font-size: inherit; font-weight: 500;
                }
                .email-signin-actions button:disabled { color: var(--color-gray-500); cursor: default; }
                .email-signin-sent { font-size: 0.99rem; color: var(--color-text, inherit); text-align: center; margin: 0; }
                .email-signin-hint, .email-signin-legal {
                    font-size: 0.84rem; line-height: 1.5; color: var(--color-gray-500); text-align: center; margin: 0;
                }
                .email-signin-legal a { color: var(--color-primary); }
                .email-signin-error {
                    display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box;
                    padding: 0.75rem 1rem; border-radius: 0.75rem; font-size: 0.97rem;
                    background: var(--color-red-tint); color: var(--color-error); border: 1px solid var(--badge-error-bg);
                }
                .email-signin-spin { animation: email-signin-spin 1s linear infinite; }
                @keyframes email-signin-spin { to { transform: rotate(360deg); } }
            `}</style>
        </div>
    );
};

export default EmailSignIn;
