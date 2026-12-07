import { useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight, CheckCircle, HelpCircle, Key, Loader2, Lock, MessageSquare, Trash2, User } from 'lucide-react';
import BackButton from '../../components/BackButton';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { MEMBER_TEST, hasCommunityAccess } from '../../config/featureFlags';
import { accountApi } from '../../services/api';
import { nostrSigner } from '../../services/nostrSigner';
import { endSession, getAccessToken } from '../../services/session';
import { confirmationTemplate } from '../../services/accountKey';
import { confirmWithApple, confirmsWithApple } from '../../services/appleSignIn';
import CodeField, { isCompleteCode, useCountdown } from '../../components/account/CodeField';
import { accountErrorMessage } from '../../components/account/accountErrors';
import { Btn, GroupBox, PageTitle, Row, TileIcon } from '../../design/kit';
import { ErrorLine, Notice } from './SettingsKit';
import { takeKeyOffered } from './keyPath';

/**
 * Settings → Delete account (the design study's deleteAccount): what goes,
 * as the study's rows, then a review (the checkbox), then it confirms it is the owner
 * (an emailed code for email accounts, a signature for Nostr accounts, Sign
 * in with Apple for Apple accounts in the iOS app), then
 * deletes the account for good (server/src/services/account.service.ts).
 *
 * Not behind ProtectedRoute: the session ends while the deletion runs, and
 * the page must stay to show the result.
 */
const DeleteAccount = () => {
    const { t, i18n } = useTranslation();
    const { user, loading, holdGates } = useAuth();
    const location = useLocation();
    // The terms and name sheets stay away here: anyone can delete.
    useEffect(() => {
        holdGates?.(true);
        return () => holdGates?.(false);
    }, [holdGates]);
    const navigate = useNavigate();
    const lang = i18n.language?.startsWith('es') ? 'es' : 'en';

    const { flags } = useFeatureFlags();
    const [step, setStep] = useState('intro'); // intro | review | confirm | deleting | done | unknown
    const [understood, setUnderstood] = useState(false);
    const [method, setMethod] = useState(null); // 'email' | 'nostr' | 'apple'
    const [email, setEmail] = useState('');
    const [challenge, setChallenge] = useState('');
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [resendIn, setResendIn] = useCountdown();
    const [emailedTo, setEmailedTo] = useState(null);
    const busyRef = useRef(false);
    const stepRef = useRef(null);

    // Each step starts where a screen reader or keyboard can find it.
    useEffect(() => { stepRef.current?.focus(); }, [step]);
    // While it deletes, and after, nothing else in the app can be opened.
    const settled = ['deleting', 'done', 'unknown'].includes(step);
    useEffect(() => {
        document.documentElement.classList.toggle('st-chrome-off', settled);
        return () => document.documentElement.classList.remove('st-chrome-off');
    }, [settled]);

    if (loading) return <div className="p-10 text-center">{t('common.loading')}</div>;
    if (!user && !['deleting', 'done', 'unknown'].includes(step)) {
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    const returnPage = MEMBER_TEST && !hasCommunityAccess(user) ? '/events' : '/settings';
    const hosted = !!user?.hostedKey;
    // Its email may be Apple's private relay, which may never deliver a code.
    const byApple = confirmsWithApple(user);

    const fail = (err) => {
        setError(accountErrorMessage(t, err));
        if (err?.data?.reason === 'rate_limited' && err.data.retryAfterSeconds) setResendIn(err.data.retryAfterSeconds);
    };

    // Ask for a code (email accounts) or a challenge (Nostr accounts).
    const start = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        setError('');
        try {
            const res = await accountApi.startDeletion(lang, byApple);
            setMethod(res.method);
            if (res.method === 'email') {
                setEmail(res.email);
                setCode('');
                setResendIn(res.resendAfterSeconds || 60);
            } else {
                setChallenge(res.method === 'apple' ? res.nonce : res.challenge);
            }
            setStep('confirm');
        } catch (err) {
            fail(err);
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    const confirm = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        setError('');

        let proof;
        if (method === 'email') {
            proof = { code };
        } else if (method === 'apple') {
            let apple = null;
            try {
                apple = await confirmWithApple(challenge);
            } catch (err) {
                fail(err);
            }
            // Closed Apple's sheet, or it failed: still on this step.
            if (!apple) {
                busyRef.current = false;
                setBusy(false);
                return;
            }
            proof = { apple };
        } else {
            let signedEvent = null;
            try {
                signedEvent = await nostrSigner.signEvent(
                    confirmationTemplate('delete_account', challenge, t('account.delete.signContent')),
                );
            } catch {
                setError(t('account.errors.signerFailed'));
            }
            // A signer holding another key (an extension, when this tab has
            // no key in memory) would only be refused by the server.
            if (signedEvent && signedEvent.pubkey !== user.nostrPubkey) {
                setError(t('account.errors.wrongSigner'));
                signedEvent = null;
            }
            if (!signedEvent) {
                busyRef.current = false;
                setBusy(false);
                return;
            }
            proof = { signedEvent };
        }

        const accountEmail = user?.email || null;
        setStep('deleting');
        try {
            const res = await accountApi.confirmDeletion(proof, lang);
            setEmailedTo(res.emailed ? accountEmail : null);
            setStep('done');
            // Signed out here too: forget the session and this device's secrets.
            endSession({ force: true });
            import('../../services/deviceAttachments').then(({eraseAccountAttachments}) =>
                eraseAccountAttachments(user?.nostrPubkey)).catch(() => console.warn('Could not erase local attachment storage.'));
        } catch (err) {
            if (!getAccessToken()) {
                // The session is gone, but no answer came: the account may or
                // may not be deleted. Say so rather than pretend either way.
                setStep('unknown');
            } else {
                setStep(err?.data?.reason === 'challenge_expired' ? 'review' : 'confirm');
                setCode('');
                fail(err);
            }
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    const errorBox = error && <ErrorLine>{error}</ErrorLine>;

    if (step === 'done' || step === 'unknown') {
        const done = step === 'done';
        return (
            <div className="lk-page st-page lk-state" ref={stepRef} tabIndex={-1}>
                <PageTitle title={done ? t('account.delete.doneTitle') : t('account.delete.unknownTitle')} />
                <div className="lk-over st-state-tile"><TileIcon icon={done ? CheckCircle : HelpCircle} tone={done ? 'leaf' : 'sand'} /></div>
                <div className="lk-box st-state-box">
                    {done && emailedTo && <p>{t('account.delete.doneEmailed', { email: emailedTo })}</p>}
                    <p>{done ? t('account.delete.doneBody') : t('account.delete.unknownBody')}</p>
                </div>
                <Btn block icon={ArrowRight} onClick={() => navigate('/login', { replace: true })}>{t('account.delete.doneButton')}</Btn>
            </div>
        );
    }

    const deleting = step === 'deleting';
    const on = (flag) => flags[flag] !== false;
    // What goes, in the study's rows. Nothing names a feature that's off.
    const shared = on('feed') || on('messages') || on('community') || on('marketplace');

    return (
        <div className="lk-page st-page" ref={stepRef} tabIndex={-1}>
            {!deleting && <BackButton to={step === 'intro' ? returnPage : undefined} onClick={step === 'intro' ? undefined : () => { setError(''); setStep('intro'); }}
                label={t('common.back')} />}
            <PageTitle title={t('st.delete.title')} lede={step === 'intro' ? t('st.delete.lede') : undefined} />

            {step === 'intro' && <>
                <GroupBox>
                    <Row icon={User} tone="rose" title={t('st.delete.profile')}
                        meta={t(on('directory') ? 'st.delete.profileMetaListings' : 'st.delete.profileMeta')} />
                    {shared && <Row icon={MessageSquare} tone="fig" title={t('st.delete.shared')} meta={t('st.delete.sharedMeta')} />}
                    <Row icon={Lock} tone="fig" title={t('st.delete.access')} meta={t('st.delete.accessMeta')} />
                    {hosted && <Row icon={Key} tone="gold" title={t('st.key.title')} meta={t('st.delete.keyMeta')} />}
                </GroupBox>
                {errorBox}
                <Btn block variant="danger" icon={Trash2} onClick={() => { setError(''); setStep('review'); }} data-testid="delete-review">{t('st.delete.review')}</Btn>
                <Btn block variant="secondary" to={returnPage}>{t('account.delete.cancel')}</Btn>
            </>}

            {step === 'review' && <>
                <div className="lk-box st-state-box">
                    <p><strong>{t('account.delete.intro')}</strong></p>
                    {hosted ? <p>{t('account.delete.goesKeyHosted')}</p> : <p>{t('account.delete.keepIdentityNostr')}</p>}
                    <p className="st-muted">{t('account.delete.backups')}</p>
                </div>
                {hosted && takeKeyOffered(user) && <Notice action={<Btn variant="secondary" to="/settings/your-key">{t('account.delete.takeKeyFirstLink')}</Btn>}>
                    {t('account.delete.takeKeyFirst')}</Notice>}
                <label className="lk-check-field st-check">
                    <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} data-testid="delete-understand" />
                    <span>{t('account.delete.understand')}</span>
                </label>
                {errorBox}
                <Btn block variant="danger" icon={busy ? Loader2 : Trash2} disabled={!understood || busy} onClick={start}>
                    {busy && hosted && !byApple ? t('account.code.sending') : t('account.delete.continue')}</Btn>
                <Btn block variant="secondary" to={returnPage}>{t('account.delete.cancel')}</Btn>
            </>}

            {(step === 'confirm' || deleting) && <>
                {method === 'email'
                    ? <>
                        <p className="st-step">{t('account.delete.emailStep')}</p>
                        <CodeField id="delete-account-code" email={email} value={code} onChange={setCode} onResend={start} resendIn={resendIn} busy={busy} />
                    </>
                    : <p className="st-step">{t(method === 'apple' ? 'account.delete.appleStep' : 'account.delete.nostrStep')}</p>}
                {errorBox}
                <Btn block variant="danger" icon={busy ? Loader2 : Trash2} disabled={busy || (method === 'email' && !isCompleteCode(code))} onClick={confirm}>
                    {deleting ? t('account.delete.deleting') : method === 'email' ? t('account.delete.confirmButton')
                        : method === 'apple' ? t('account.delete.appleButton') : t('account.delete.signButton')}</Btn>
                {!deleting && <Btn block variant="secondary" to={returnPage}>{t('account.delete.cancel')}</Btn>}
            </>}
        </div>
    );
};

export default DeleteAccount;
