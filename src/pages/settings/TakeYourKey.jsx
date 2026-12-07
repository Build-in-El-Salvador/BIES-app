import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { nip19 } from 'nostr-tools';
import { QRCodeSVG } from 'qrcode.react';
import { AlertTriangle, ArrowRight, Check, CheckCircle, Copy, Download, Eye, EyeOff, KeyRound, Loader2, Lock, Mail, QrCode, Shield } from 'lucide-react';
import BackButton from '../../components/BackButton';
import { Btn, Field, PageTitle, SectionHead, STROKE, TileIcon } from '../../design/kit';
import '../../design/areas/wallet.css';
import { ErrorLine, Note, Notice } from './SettingsKit';
import { useAuth } from '../../context/AuthContext';
import { accountApi } from '../../services/api';
import { nostrSigner } from '../../services/nostrSigner';
import { keyfileService } from '../../services/keyfileService';
import { getAccessToken } from '../../services/session';
import {
    buildBackup,
    confirmationTemplate,
    hexToBytes,
    keyMatches,
    readKeyInput,
    signConfirmation,
    unlockBackup,
} from '../../services/accountKey';
import { isNativePlatform } from '../../utils/platform';
import { confirmDeviceOwner } from '../../services/deviceAuth';
import { getSavedKey, saveKey, savedKeyAvailable } from '../../services/savedKey';
import { confirmWithApple, confirmsWithApple } from '../../services/appleSignIn';
import CodeField, { isCompleteCode, useCountdown } from '../../components/account/CodeField';
import { accountErrorMessage } from '../../components/account/accountErrors';

const MIN_PASSWORD = 8;
const KEY_FILE_TYPES = '.nostrkey,.txt,.json,application/json,text/plain,application/octet-stream';

// Lets the page show "Encrypting…" before scrypt (NIP-49) blocks for a moment.
const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

const MASK = '••••  ••••  ••••  ••••';

/**
 * Settings → Your Nostr key (the design study's yourKey), for email
 * accounts: the key masked in a box, and Reveal, which emails a code first. BIES shows the key once,
 * after an emailed code (or, for an Apple account in the iOS app, a Sign in
 * with Apple in its place). The member saves it, proves it by bringing it back
 * (pasted, or from the backup file, or through a browser extension that now
 * holds it), and BIES deletes its copy. This device then signs with the
 * member's own key; the account's other sessions end
 * (server/src/services/account.service.ts).
 */
const TakeYourKey = ({ back = "/settings" }) => {
    const { t, i18n } = useTranslation();
    const { user, refreshUser } = useAuth();
    const navigate = useNavigate();
    const lang = i18n.language?.startsWith('es') ? 'es' : 'en';
    const native = isNativePlatform();
    // Its email may be Apple's private relay, which may never deliver a code.
    const byApple = confirmsWithApple(user);

    const [step, setStep] = useState('intro'); // intro | code | key | verify | finishing | done
    const [email, setEmail] = useState('');
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [resendIn, setResendIn] = useCountdown();

    // The key, while this page is open. Wiped when it closes.
    const secretRef = useRef(null);
    const [nsec, setNsec] = useState('');
    const [challenge, setChallenge] = useState('');
    const [revealed, setRevealed] = useState(false);
    const [showQr, setShowQr] = useState(false);
    const [copied, setCopied] = useState('');
    const [copyNote, setCopyNote] = useState('');
    const [password, setPassword] = useState('');
    const [password2, setPassword2] = useState('');
    const [saving, setSaving] = useState(false);
    const [backupNote, setBackupNote] = useState('');
    const [manualCopy, setManualCopy] = useState('');
    // In the app: the key into the phone's password manager, and back again
    // to confirm it was saved.
    const canSaveKeys = savedKeyAvailable();
    const [keySave, setKeySave] = useState(''); // '' | 'saving' | 'saved' | 'failed'

    const [proofText, setProofText] = useState('');
    const [proofPassword, setProofPassword] = useState('');
    const proof = useMemo(() => readKeyInput(proofText), [proofText]);

    // Answers that arrive after the page closed, or after the member signed
    // out, must not touch this device's signer.
    const aliveRef = useRef(true);
    const userIdRef = useRef(user?.id);
    const busyRef = useRef(false);
    const stepRef = useRef(null);
    const fileRef = useRef(null);

    useEffect(() => { userIdRef.current = user?.id; }, [user?.id]);
    useEffect(() => {
        // Set on every mount: StrictMode mounts twice in development.
        aliveRef.current = true;
        return () => {
            aliveRef.current = false;
            secretRef.current?.fill(0);
            secretRef.current = null;
        };
    }, []);
    // Each step starts where a screen reader or keyboard can find it.
    useEffect(() => { stepRef.current?.focus(); }, [step]);

    const begin = () => {
        if (busyRef.current) return false;
        busyRef.current = true;
        setBusy(true);
        setError('');
        return true;
    };
    const end = () => {
        busyRef.current = false;
        if (aliveRef.current) setBusy(false);
    };

    const fail = (err) => {
        if (!aliveRef.current) return;
        setError(accountErrorMessage(t, err));
        if (err?.data?.reason === 'rate_limited' && err.data.retryAfterSeconds) setResendIn(err.data.retryAfterSeconds);
        if (err?.data?.reason === 'challenge_expired') setStep('intro');
    };

    const copy = async (text, label) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(label);
            setTimeout(() => { if (aliveRef.current) setCopied(''); }, 2000);
            return true;
        } catch {
            return false;
        }
    };

    // ─── Steps ───────────────────────────────────────────────────────────────

    const sendCode = async () => {
        if (!begin()) return;
        let appleNonce = null;
        try {
            const res = await accountApi.startKeyExport(lang, byApple);
            if (!aliveRef.current) return;
            if (res.method === 'apple') {
                appleNonce = res.nonce;
            } else {
                setEmail(res.email);
                setCode('');
                setResendIn(res.resendAfterSeconds || 60);
                setStep('code');
            }
        } catch (err) {
            fail(err);
        } finally {
            end();
        }
        // Sign in with Apple stands for the code: no code step.
        if (appleNonce) await showKey(appleNonce);
    };

    const showKey = async (appleNonce) => {
        // In the phone app, only for the phone's owner: Face ID or the passcode.
        const owner = await confirmDeviceOwner({ reason: t('account.key.deviceReason'), cancelTitle: t('common.cancel') });
        if (owner === 'no-lock') { setError(t('account.key.deviceNoLock')); return; }
        if (owner !== 'ok') return;
        if (!begin()) return;
        try {
            let proof = { code };
            if (appleNonce) {
                const apple = await confirmWithApple(appleNonce);
                // Closed Apple's sheet: nothing changes.
                if (!apple || !aliveRef.current) return;
                proof = { apple };
            }
            const res = await accountApi.exportKey(proof);
            if (!aliveRef.current) return;
            const secretKey = hexToBytes(res.secretKey);
            if (!keyMatches(secretKey, user.nostrPubkey)) {
                secretKey.fill(0);
                throw new Error('key mismatch');
            }
            secretRef.current?.fill(0); // from an earlier export
            secretRef.current = secretKey;
            setNsec(nip19.nsecEncode(secretKey));
            setChallenge(res.challenge);
            setStep('key');
        } catch (err) {
            setCode('');
            fail(err);
        } finally {
            end();
        }
    };

    const copyKey = async () => {
        setCopyNote('');
        if (!(await copy(nsec, 'nsec'))) {
            setRevealed(true);
            setCopyNote(t('account.key.copyFailed'));
        }
    };

    const backupProblem = password.length < MIN_PASSWORD
        ? t('account.key.passwordShort')
        : password !== password2 ? t('account.key.passwordMismatch') : '';

    const saveBackup = async () => {
        if (backupProblem || saving || !secretRef.current) return;
        setSaving(true);
        setBackupNote('');
        setManualCopy('');
        await nextTick();
        try {
            if (!secretRef.current) return;
            const { json, filename } = buildBackup(secretRef.current, password);
            if (native) {
                // No downloads in the app: the encrypted key, for a password manager.
                const { ncryptsec } = JSON.parse(json);
                if (await copy(ncryptsec, 'backup')) {
                    setBackupNote(t('account.key.copiedBackup'));
                } else {
                    setManualCopy(ncryptsec);
                    setBackupNote(t('account.key.copyFailed'));
                }
            } else {
                keyfileService.triggerDownload(json, filename);
                setBackupNote(t('account.key.backupSaved', { filename }));
            }
        } finally {
            if (aliveRef.current) setSaving(false);
        }
    };

    const openFile = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) setProofText((await file.text()).trim());
    };

    const saveToPasswords = async () => {
        setKeySave('saving');
        try {
            const { saved, cancelled } = await saveKey(nsec);
            setKeySave(saved ? 'saved' : cancelled ? '' : 'failed');
        } catch {
            setKeySave('failed');
        }
    };

    const fillFromSaved = async () => {
        setError('');
        try {
            const found = await getSavedKey();
            if (found?.nsec) setProofText(found.nsec);
            else if (found?.none) setError(t('savedKey.none'));
            else if (found?.notAKey) setError(t('savedKey.notAKey'));
        } catch {
            setError(t('savedKey.unavailable'));
        }
    };

    // Prove the key was saved: sign the challenge with the key brought back.
    const confirmSaved = async () => {
        if (busyRef.current) return;
        if (!proof) { setError(t('account.key.notAKey')); return; }
        if (proof.tooNew) { setError(t('account.key.tooNew')); return; }
        if (!begin()) return;
        await nextTick();

        let secretKey;
        try {
            secretKey = proof.encrypted ? unlockBackup(proof.encrypted, proofPassword) : new Uint8Array(proof.secretKey);
        } catch {
            setError(t('account.key.wrongPassword'));
            end();
            return;
        }
        if (!keyMatches(secretKey, user.nostrPubkey)) {
            secretKey.fill(0);
            setError(t('account.key.wrongKey'));
            end();
            return;
        }
        const signed = signConfirmation(secretKey, 'take_key', challenge, t('account.key.signContent'));
        await finish(signed, () => nostrSigner.setNsec(new Uint8Array(secretKey)));
        secretKey.fill(0);
    };

    // Or through a browser extension the member imported the key into.
    const confirmWithExtension = async () => {
        if (!begin()) return;
        let signed = null;
        try {
            if ((await window.nostr.getPublicKey()) === user.nostrPubkey) {
                signed = await window.nostr.signEvent(confirmationTemplate('take_key', challenge, t('account.key.signContent')));
            } else {
                setError(t('account.key.wrongKey'));
            }
        } catch {
            setError(t('account.errors.signerFailed'));
        }
        if (!signed) { end(); return; }
        await finish(signed, () => nostrSigner.setExtensionMode());
    };

    // BIES deletes its copy; `switchSigner` makes this device sign with the
    // member's key from now on.
    const finish = async (signedEvent, switchSigner) => {
        busyRef.current = true;
        setBusy(true);
        setStep('finishing');
        const forUser = userIdRef.current;
        let released = false;
        try {
            await accountApi.releaseKey(signedEvent, lang);
            released = true;
        } catch (err) {
            // BIES already holds no key: an earlier release went through and
            // its answer was lost. The member has just shown they hold it.
            if (err?.data?.reason === 'not_hosted') {
                released = true;
            } else if (aliveRef.current) {
                setStep('verify');
                fail(err);
            }
        }
        // Only on the page, and for the member, that asked: if the session
        // ended meanwhile, the key must not be left on this device.
        if (released && aliveRef.current && userIdRef.current === forUser && getAccessToken()) {
            switchSigner();
            secretRef.current?.fill(0);
            secretRef.current = null;
            setNsec('');
            setStep('done');
            // The account no longer has a hosted key; Settings should know.
            refreshUser().catch(() => {});
        }
        end();
    };

    // ─── Render ──────────────────────────────────────────────────────────────

    const errorBox = error && <ErrorLine>{error}</ErrorLine>;

    if (step === 'done') {
        return (
            <div className="lk-page st-page lk-state" ref={stepRef} tabIndex={-1}>
                <PageTitle title={t('account.key.doneTitle')} />
                <div className="lk-over st-state-tile"><TileIcon icon={CheckCircle} tone="leaf" /></div>
                <div className="lk-box st-state-box">
                    <p>{t('account.key.doneBody')}</p>
                    <p>{native ? t('account.key.doneHowNative') : t('account.key.doneHow')}</p>
                </div>
                <Btn block icon={ArrowRight} onClick={() => navigate('/settings')}>{t('account.key.doneButton')}</Btn>
            </div>
        );
    }

    // Opened from wallet settings, it's the design study's Wallet backup.
    const walletMode = back === '/settings/wallet';
    const head = <>
        {step !== 'finishing' && <BackButton to={back} label={t('account.backToSettings')} />}
        <PageTitle title={walletMode ? t('wa.backup.title') : t('st.key.title')} lede={walletMode ? undefined : t('st.key.lede')} />
    </>;
    // The study's masked key, in its box.
    const masked = <div className="lk-box st-key-box">
        <span className="lk-meta"><Lock strokeWidth={STROKE} aria-hidden="true" /><span aria-label={t('st.keys.hidden')}>{MASK}</span></span>
    </div>;

    if (walletMode && step === 'intro' && user?.hostedKey) {
        return (
            <div className="lk-page wa-page" ref={stepRef} tabIndex={-1}>
                <BackButton to={back} label={t('account.backToSettings')} />
                <PageTitle title={t('wa.backup.title')} />
                <div className="lk-over wa-state-tile"><TileIcon icon={Shield} tone="gold" /></div>
                <div className="lk-box wa-state-box"><p>{t('account.key.backupIntro')}</p></div>
                <div className="lk-box wa-state-box">
                    <h2 className="wa-box-title">{t('account.key.transferHeading')}</h2>
                    <ul className="wa-list">
                        <li>{t('account.key.same')}</li>
                        <li>{t('account.key.signIn')}</li>
                        <li>{t('account.key.deleted')}</li>
                    </ul>
                </div>
                <p className="wa-warm"><AlertTriangle strokeWidth={STROKE} aria-hidden="true" /><span>{t('account.key.noRecovery')}</span></p>
                <p className="lk-meta">{t('account.key.backups')}</p>
                {errorBox}
                <Btn block icon={busy ? Loader2 : byApple ? Lock : Mail} disabled={busy} onClick={sendCode}>
                    {byApple ? t('account.key.appleStart') : busy ? t('account.code.sending') : t('account.key.start')}</Btn>
            </div>
        );
    }

    if (!user?.hostedKey && step !== 'finishing') {
        return (
            <div className="lk-page st-page">
                {head}
                <div className="lk-box"><p>{t('account.key.notHosted')}</p></div>
            </div>
        );
    }

    return (
        <div className="lk-page st-page" ref={step === 'key' ? undefined : stepRef} tabIndex={-1}>
            {head}

            {step === 'intro' && <>
                {masked}
                {errorBox}
                <Btn block variant="secondary" icon={busy ? Loader2 : Eye} disabled={busy} onClick={sendCode}>
                    {busy && !byApple ? t('account.code.sending') : t('st.keys.reveal')}</Btn>
                <Note>{t(byApple ? 'st.key.revealNoteApple' : 'st.key.revealNote')}</Note>
                <SectionHead title={t('account.key.transferHeading')} />
                <div className="lk-box">
                    <p>{t('account.key.backupIntro')}</p>
                    <ul className="st-list">
                        <li>{t('account.key.same')}</li>
                        <li>{t('account.key.signIn')}</li>
                        <li>{t('account.key.deleted')}</li>
                    </ul>
                </div>
                <Notice>{t('account.key.noRecovery')}</Notice>
                <Note>{t('account.key.backups')}</Note>
            </>}

            {step === 'code' && <>
                {masked}
                <p className="st-step">{t('account.key.codeStep')}</p>
                <CodeField id="take-key-code" email={email} value={code} onChange={setCode} onResend={sendCode} resendIn={resendIn} busy={busy} />
                {errorBox}
                <Btn block icon={busy ? Loader2 : Eye} disabled={busy || !isCompleteCode(code)} onClick={() => showKey()}>{t('account.key.showKey')}</Btn>
            </>}

            {step === 'key' && <>
                <div ref={stepRef} tabIndex={-1} className="st-focus">
                    <SectionHead title={t('account.key.keyTitle')} />
                    <Notice>{t('account.key.keyWarning')}</Notice>
                    <div className="lk-box st-key-box">
                        <span className="lk-meta"><Lock strokeWidth={STROKE} aria-hidden="true" />
                            {revealed ? <code className="st-key-value">{nsec}</code> : <span aria-label={t('st.keys.hidden')}>{MASK}</span>}</span>
                    </div>
                </div>
                <Btn block variant="secondary" icon={revealed ? EyeOff : Eye} onClick={() => setRevealed((r) => !r)}>
                    {revealed ? t('account.key.hide') : t('account.key.reveal')}</Btn>
                <Btn block variant="secondary" icon={copied === 'nsec' ? Check : Copy} onClick={copyKey}>
                    {copied === 'nsec' ? t('account.key.copied') : t('account.key.copy')}</Btn>
                {copyNote && <p className="st-muted" role="status">{copyNote}</p>}
                <Btn block variant="secondary" icon={QrCode} onClick={() => setShowQr((v) => !v)} aria-expanded={showQr}>
                    {showQr ? t('account.key.hideQr') : t('account.key.showQr')}</Btn>
                {showQr && <div className="st-qr"><QRCodeSVG value={nsec} size={200} /></div>}
                {canSaveKeys && <Btn block variant="secondary" onClick={saveToPasswords} disabled={keySave === 'saving' || keySave === 'saved'}
                    icon={keySave === 'saving' ? Loader2 : keySave === 'saved' ? CheckCircle : KeyRound}>
                    {keySave === 'saved' ? t('savedKey.saved') : t('savedKey.saveButton')}</Btn>}
                {keySave === 'failed' && <p className="st-muted" role="alert">{t('savedKey.saveFailed')}</p>}

                <SectionHead title={t('account.key.backupTitle')} />
                <Note>{t('account.key.backupDesc')}</Note>
                <Field label={t('account.key.password')} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                <Field label={t('account.key.passwordRepeat')} type="password" autoComplete="new-password" value={password2} onChange={(e) => setPassword2(e.target.value)} />
                {password && backupProblem && <p className="st-muted">{backupProblem}</p>}
                <Btn block variant="secondary" disabled={!!backupProblem || saving} onClick={saveBackup}
                    icon={saving ? Loader2 : native ? Copy : Download}>
                    {saving ? t('account.key.saving') : native ? t('account.key.copyBackup') : t('account.key.downloadBackup')}</Btn>
                {backupNote && <p className="st-muted" role="status">{backupNote}</p>}
                {manualCopy && <Field as="textarea" className="st-mono" label={t('account.key.backupTitle')} readOnly value={manualCopy} onFocus={(e) => e.target.select()} />}

                <SectionHead title={t('st.key.next')} />
                <Btn block onClick={() => navigate(back, { replace: true })}>{t('account.key.keepEmail')}</Btn>
                <Btn block variant="secondary" onClick={() => { setError(''); setStep('verify'); }}>{t('account.key.switchToKey')}</Btn>
            </>}

            {(step === 'verify' || step === 'finishing') && <>
                <SectionHead title={t('account.key.verifyTitle')} />
                <p className="st-step">{native ? t('account.key.verifyIntroNative') : t('account.key.verifyIntro')}</p>
                <Field as="textarea" className="st-mono" label={t('account.key.verifyLabel')} autoComplete="off" autoCapitalize="none" autoCorrect="off"
                    spellCheck={false} placeholder={t('account.key.verifyPlaceholder')} value={proofText} onChange={(e) => setProofText(e.target.value)} disabled={busy} />
                <div className="lk-actions">
                    {!native && <button type="button" className="lk-textlink" disabled={busy} onClick={() => fileRef.current?.click()}>{t('account.key.openFile')}</button>}
                    {canSaveKeys && <button type="button" className="lk-textlink" disabled={busy} onClick={fillFromSaved}>{t('savedKey.useSaved')}</button>}
                </div>
                {!native && <input ref={fileRef} type="file" accept={KEY_FILE_TYPES} onChange={openFile} hidden />}
                {proof?.encrypted && <Field label={t('account.key.backupPassword')} type="password" autoComplete="current-password"
                    value={proofPassword} onChange={(e) => setProofPassword(e.target.value)} disabled={busy} />}
                {errorBox}
                <Btn block icon={busy ? Loader2 : Check} disabled={busy || !proofText.trim() || (proof?.encrypted && !proofPassword)} onClick={confirmSaved}>
                    {step === 'finishing' ? t('account.key.finishing') : t('account.key.confirm')}</Btn>
                {!native && typeof window !== 'undefined' && window.nostr && <Btn block variant="secondary" disabled={busy} onClick={confirmWithExtension}>
                    {t('account.key.useExtension')}</Btn>}
                {step === 'verify' && <Btn block variant="secondary" disabled={busy} onClick={() => { setError(''); setStep('key'); }}>{t('account.key.back')}</Btn>}
            </>}
        </div>
    );
};

export default TakeYourKey;
