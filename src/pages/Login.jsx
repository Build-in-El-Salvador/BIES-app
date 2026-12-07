import { afterSignInPath } from '../utils/appPaths';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useNavigate, useLocation, useSearchParams, Link } from 'react-router-dom';
import { AlertCircle, Loader2, Key, KeyRound, Globe, FileText, FileKey, Smartphone, QrCode, ChevronRight, Radio,
    Lock, Compass, Plus, ShieldCheck } from 'lucide-react';
import { AccessEmblem, Btn, Field, GroupBox, PageTitle, Row, SectionHead, Seg, STROKE, TileIcon } from '../design/kit';
import { LEGAL_PAGES } from '../config/legal';
import { openExternal } from '../utils/openExternal';
import '../design/areas/wallet.css';
import { nip19, getPublicKey } from 'nostr-tools';
import { privateKeyFromSeedWords, validateWords } from 'nostr-tools/nip06';
import { MEMBER_TEST, PASSKEY_ENABLED, NIP46_ENABLED, AMBER_NIP55_ENABLED } from '../config/featureFlags';
import { isLikelyExtensionInterference } from '../services/keytrService';
import { isNativePlatform } from '../utils/platform';
import { membershipLinks } from '../utils/storeBuild';
import { authService } from '../services/authService';
import { isMobileUA, isAndroid } from '../utils/device';
import logoIcon from '../assets/logo-icon.svg';
import highlands from '../assets/guest-highlands.webp';
import NostrConnectQR from '../components/NostrConnectQR';
import EmailSignIn from '../components/EmailSignIn';
import AppleSignInButton from '../components/AppleSignInButton';
import { readKeyInput, unlockBackup } from '../services/accountKey';
import { declineSave, getSavedKey, rememberSaved, saveKey, savedKeyAvailable, shouldOfferToSave } from '../services/savedKey';
import BackButton from '../components/BackButton';

// A new Nostr key while sign-up is invite-only: the way on is an invite code.
const INVITE_REASONS = ['invite_required', 'invite_invalid'];

/**
 * Sign-in, on two screens: /login is email, and /login/nostr (`nostr`) holds
 * the Nostr methods, with a Back to the email screen.
 */
const Login = ({ nostr = false, onPaired, guest = false }) => {
    const { t, i18n } = useTranslation();
    const es = i18n.language.startsWith('es');
    const { user: authedUser, loading: authLoading, loginWithNostr, loginWithNsec, loginWithSeedPhrase, loginWithBunker, loginWithPasskey } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();
    const [error, setError] = useState('');
    // The error the "Enter your invite code" button goes with (a new key, invite-only sign-up).
    const [inviteError, setInviteError] = useState(null);
    const [loading, setLoading] = useState(false);
    const [nsecInput, setNsecInput] = useState('');
    const [seedInput, setSeedInput] = useState('');
    const [loginMode, setLoginMode] = useState('nsec'); // 'nsec', 'seed', 'file' or 'bunker'
    // A password-protected key backup (.nostrkey or ncryptsec), such as the
    // one "Take your key" makes.
    const [keyFileText, setKeyFileText] = useState('');
    const [keyFileName, setKeyFileName] = useState('');
    const [keyFilePassword, setKeyFilePassword] = useState('');
    const keyFileInput = useRef(null);
    const [bunkerInput, setBunkerInput] = useState('');
    // Remote-signer sub-view: QR pairing (default on mobile — tap opens the
    // signer app) vs bunker:// paste (default on desktop).
    const [bunkerView, setBunkerView] = useState(() => (isMobileUA() ? 'scan' : 'paste'));
    const [hasNostrExtension, setHasNostrExtension] = useState(
        typeof window !== 'undefined' && !!window.nostr
    );
    // An error belongs to the screen it happened on.
    useEffect(() => setError(''), [nostr]);

    // In the app, a key typed or pasted here can go to the phone's password
    // manager once it has signed in (services/savedKey.js). `offering` holds
    // the redirect below back while that offer is decided.
    const canSaveKeys = savedKeyAvailable();
    const offering = useRef(false);
    const [offer, setOffer] = useState(null); // { nsec, pubkey, result }
    const [offerBusy, setOfferBusy] = useState(false);
    const [offerNote, setOfferNote] = useState('');

    // Back to the page that asked for sign-in (a shared post), or Home.
    const from = location.state?.from;
    const afterSignIn = afterSignInPath(from);
    const openNostr = () => navigate('/login/nostr', { state: { fromEmail: true, from } });
    // Back through history when the email screen is behind this one, so the
    // device's own back button agrees; arriving by a link replaces instead.
    const backToEmail = () => {
        if (MEMBER_TEST) { navigate('/login', { replace: true }); return; }
        if (location.state?.fromEmail) navigate(-1);
        else navigate('/login', { replace: true });
    };

    // Passkey — shown when the feature flag is on AND WebAuthn actually exists.
    // WKWebView (Capacitor native shell) has no PublicKeyCredential, so the
    // passkey UI is hidden there to avoid an opaque hard failure.
    // discoverAndLogin handles both stored-credential and discoverable flows.
    const passkeyAvailable = PASSKEY_ENABLED &&
        typeof PublicKeyCredential !== 'undefined' &&
        !isNativePlatform();
    // Amber hands its answer back to a web page (/amber-callback), which can't
    // return into the native app, so it's offered in Android browsers only.
    const amberAvailable = AMBER_NIP55_ENABLED && isAndroid() && !isNativePlatform();
    // The buttons above the "or" divider: an extension, or Amber on Android.
    const hasQuickMethods = hasNostrExtension || amberAvailable;

    useEffect(() => {
        if (hasNostrExtension) return;

        const check = setInterval(() => {
            if (window.nostr) {
                setHasNostrExtension(true);
                clearInterval(check);
            }
        }, 100);

        const timeout = setTimeout(() => clearInterval(check), 3000);

        return () => {
            clearInterval(check);
            clearTimeout(timeout);
        };
    }, [hasNostrExtension]);

    // Redirect to dashboard if already logged in
    useEffect(() => {
        if (!onPaired && !authLoading && authedUser && !offering.current) {
            navigate(afterSignIn, { replace: true });
        }
    }, [authLoading, authedUser, navigate]);

    const handleResult = (result) => {
        offering.current = false;
        if (result.success) {
            if (onPaired) { onPaired(result.user); return; }
            // In place of the sign-in page, so back doesn't return to it.
            navigate(afterSignIn, { replace: true });
        } else {
            const message = result.error || t('login.errors.failed');
            setError(message);
            setInviteError(INVITE_REASONS.includes(result.reason) ? message : null);
        }
    };

    /** Sign in with a key held here, then offer to save it (native, once per key). */
    const signInWithKey = async (nsec) => {
        offering.current = canSaveKeys;
        try {
            const result = await loginWithNsec(nsec);
            const pubkey = result.user?.nostrPubkey;
            if (result.success && shouldOfferToSave(pubkey)) {
                setOffer({ nsec, pubkey, result });
                return;
            }
            handleResult(result);
        } catch (err) {
            offering.current = false;
            throw err;
        }
    };

    const saveOfferedKey = async () => {
        setOfferBusy(true);
        setOfferNote('');
        try {
            const { saved, cancelled } = await saveKey(offer.nsec);
            if (!saved && !cancelled) {
                setOfferNote(t('savedKey.saveFailed'));
                return;
            }
        } catch {
            setOfferNote(t('savedKey.saveFailed'));
            return;
        } finally {
            setOfferBusy(false);
        }
        handleResult(offer.result);
        setOffer(null);
    };

    const skipOffer = () => {
        declineSave(offer.pubkey);
        handleResult(offer.result);
        setOffer(null);
    };

    const handleSavedKeyLogin = async () => {
        setError('');
        let found;
        try {
            found = await getSavedKey();
        } catch {
            setError(t('savedKey.unavailable'));
            return;
        }
        if (!found) return; // closed the sheet
        if (found.none) { setError(t('savedKey.none')); return; }
        if (found.notAKey) { setError(t('savedKey.notAKey')); return; }
        setLoading(true);
        try {
            const result = await loginWithNsec(found.nsec);
            if (result.success) rememberSaved(result.user?.nostrPubkey);
            handleResult(result);
        } catch (err) {
            setError(err?.message || String(err));
        } finally {
            setLoading(false);
        }
    };

    const handleExtensionLogin = async () => {
        setError('');
        setLoading(true);
        try {
            const result = await loginWithNostr();
            handleResult(result);
        } catch (err) {
            setError(err.message || t('login.errors.unexpected'));
        } finally {
            setLoading(false);
        }
    };

    const friendlyPasskeyError = (msg = '') => {
        if (/rp\.?id.*origin|origin.*rp\.?id/i.test(msg)) {
            if (isLikelyExtensionInterference(msg)) {
                return t('login.errors.passkeyExtension');
            }
            return t('login.errors.passkeyOrigin');
        }
        if (/credential manager/i.test(msg)) {
            return t('login.errors.credentialManager');
        }
        if (/prf/i.test(msg)) {
            return t('passkeySave.prfUnsupported');
        }
        if (/no discoverable passkey found|no event matches credential/i.test(msg)) {
            return t('login.errors.noPasskey');
        }
        return msg || t('login.errors.passkeyFailed');
    };

    const handlePasskeyLogin = async () => {
        setError('');
        setLoading(true);
        try {
            // Login only: a passkey is never created from this screen (that's
            // an explicit choice in Settings → Nostr key).
            const result = await loginWithPasskey();
            if (result.cancelled) return;
            if (!result.success) {
                setError(friendlyPasskeyError(result.error));
                return;
            }
            handleResult(result);
        } catch (err) {
            setError(friendlyPasskeyError(err.message));
        } finally {
            setLoading(false);
        }
    };

    const handleKeyFileLogin = async (e) => {
        e.preventDefault();
        setError('');
        const read = readKeyInput(keyFileText);
        if (!read) {
            setError(t('login.keyFileInvalid'));
            return;
        }
        if (read.tooNew) {
            setError(t('account.key.tooNew'));
            return;
        }
        setLoading(true);
        // Let "Unlocking…" show before scrypt (NIP-49) blocks for a moment.
        await new Promise((resolve) => setTimeout(resolve, 0));
        let secretKey = read.secretKey;
        if (read.encrypted) {
            try {
                secretKey = unlockBackup(read.encrypted, keyFilePassword);
            } catch {
                setError(t('login.keyFileWrongPassword'));
                setLoading(false);
                return;
            }
        }
        try {
            await signInWithKey(nip19.nsecEncode(secretKey));
        } catch (err) {
            setError(err?.message || String(err));
        } finally {
            secretKey.fill(0);
            setLoading(false);
        }
    };

    const openKeyFile = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setKeyFileText((await file.text()).trim());
        setKeyFileName(file.name);
        setError('');
    };

    // The npub of a typed nsec: what a password manager files the key under.
    const nsecNpub = useMemo(() => {
        try {
            const decoded = nip19.decode(nsecInput.trim());
            return decoded.type === 'nsec' ? nip19.npubEncode(getPublicKey(decoded.data)) : '';
        } catch {
            return '';
        }
    }, [nsecInput]);

    const handleNsecLogin = async (e) => {
        e.preventDefault();
        if (!nsecInput.trim()) return;

        setError('');
        setLoading(true);
        try {
            await signInWithKey(nsecInput.trim());
        } catch (err) {
            console.error('nsec login error:', err);
            setError(err?.message || String(err) || t('login.errors.nsec'));
        } finally {
            setLoading(false);
        }
    };

    const handleSeedLogin = async (e) => {
        e.preventDefault();
        if (!seedInput.trim()) return;

        setError('');
        setLoading(true);
        try {
            // In the app, the key the phrase stands for is what gets saved.
            const words = seedInput.trim().toLowerCase();
            if (canSaveKeys && validateWords(words)) {
                await signInWithKey(nip19.nsecEncode(privateKeyFromSeedWords(words)));
            } else {
                handleResult(await loginWithSeedPhrase(seedInput));
            }
        } catch (err) {
            setError(err.message || t('login.errors.seed'));
        } finally {
            setLoading(false);
        }
    };

    const handleBunkerLogin = async (e) => {
        e.preventDefault();
        if (!bunkerInput.trim()) return;
        setError('');
        setLoading(true);
        try {
            const result = await loginWithBunker(bunkerInput);
            handleResult(result);
        } catch (err) {
            setError(err.message || t('login.errors.remoteSigner'));
        } finally {
            setLoading(false);
        }
    };

    /**
     * NIP-55 Amber login (Android). Navigates to the Amber app; the flow
     * resumes on /amber-callback. Only the not-installed watchdog (and
     * out-of-tab completions) settle the promise in THIS tab.
     */
    const handleAmberLogin = async () => {
        setError('');
        try {
            await authService.startAmberLogin();
        } catch (err) {
            if (/not found/i.test(err.message || '')) {
                setError(t('login.amberNotFound'));
                setLoginMode('bunker');
                setBunkerView('scan');
            } else if (!/timed out/i.test(err.message || '')) {
                setError(err.message || t('login.errors.amber'));
            }
        }
    };



    // ─── The member app: the design study's sign-in ─────────────────────────
    if (guest && !onPaired) return <GuestSignIn {...{
        t, i18n, nostr, offer, offerNote, offerBusy, saveOfferedKey, skipOffer, handleResult, from, navigate, error, setError, loading,
        canSaveKeys, hasNostrExtension, amberAvailable, passkeyAvailable, nsecInput, setNsecInput, nsecNpub, handleNsecLogin,
        seedInput, setSeedInput, handleSeedLogin, keyFileText, setKeyFileText, keyFileName, setKeyFileName, keyFilePassword,
        setKeyFilePassword, keyFileInput, openKeyFile, handleKeyFileLogin, bunkerInput, setBunkerInput, handleBunkerLogin,
        handleSavedKeyLogin, handleExtensionLogin, handleAmberLogin, handlePasskeyLogin, setLoading,
    }} />;

    // ─── Main login form ─────────────────────────────────────────────────────
    return (
        <div className="login-container">
            <div className="login-card">
                {nostr && !guest && !onPaired && !offer && (
                    <BackButton onClick={backToEmail} label={t('common.back')} className="login-back" />
                )}

                {guest && !nostr && !offer ? <div className="guest-login-art"><img src={highlands} alt=""/><span><img src={logoIcon} alt="BIES"/></span></div> : <div className={nostr ? "logo mb-6" : "welcome-logo"}>
                    <img src={logoIcon} alt="BIES" style={{ height: nostr ? '64px' : '48px', width: 'auto' }} />
                </div>}

                <h2 className="login-heading" style={{ fontSize: '1.5rem', textAlign: 'center' }}>
                    {offer ? t('savedKey.offerTitle') : nostr ? t('emailSignIn.useNostr') : guest ? (es ? 'Te damos la bienvenida a BIES' : 'Welcome to BIES') : t('login.welcomeBack')}
                </h2>
                {MEMBER_TEST && !nostr && !offer && <p className="membership-signin-note">{t('login.satlantisIdentity')}</p>}
                {(nostr || offer) && <p className="login-subtext" style={{ marginBottom: '1.5rem', textAlign: 'center' }}>
                    {offer ? t('savedKey.offerBody') : t('emailSignIn.nostrIntro')}
                </p>}

                {offer && (<>
                {offerNote && (
                    <div className="error-banner" role="alert">
                        <AlertCircle size={16} />
                        <span>{offerNote}</span>
                    </div>
                )}
                <div className="quick-login-buttons">
                    <button
                        type="button"
                        onClick={saveOfferedKey}
                        disabled={offerBusy}
                        className="w-full btn-login flex items-center justify-center gap-3 py-3 rounded-full"
                    >
                        {offerBusy ? <Loader2 size={20} className="spin" /> : <KeyRound size={20} />}
                        <span>{t('savedKey.save')}</span>
                    </button>
                    <button type="button" onClick={skipOffer} disabled={offerBusy} className="login-link-btn" style={{ padding: '0.5rem' }}>
                        {t('savedKey.notNow')}
                    </button>
                </div>
                </>)}

                {!nostr && (<>
                <EmailSignIn
                    onSuccess={handleResult}
                />

                <div className="divider"><span>{t('common.or')}</span></div>
                {/* The iOS app only: nothing elsewhere. */}
                <AppleSignInButton onSuccess={handleResult} />
                <div className="quick-login-buttons">
                <button type="button" onClick={() => navigate('/login/private', { state: { from } })}
                    className="w-full btn-nostr flex items-center justify-center gap-3 py-3 rounded-full">
                    <KeyRound size={20} /><span>{t('privateAccount.continue')}{guest && <small>{es ? 'Cuenta privada sin correo electrónico' : 'Private account · No email needed'}</small>}</span>{guest && <ChevronRight size={17}/>}
                </button>

                <button
                    type="button"
                    onClick={openNostr}
                    className="w-full btn-nostr flex items-center justify-center gap-3 py-3 rounded-full"
                >
                    <Radio size={20} />
                    <span>{t('emailSignIn.useNostr')}{guest && <small>{es ? 'Conecta un firmante o usa tu clave' : 'Connect a signer or use an existing key'}</small>}</span>{guest && <ChevronRight size={17}/>}
                </button>
                </div>
                </>)}

                {guest && !nostr && !offer && <Link className="guest-browse" to="/events">{es ? 'Explorar como invitado' : 'Browse as a guest'}</Link>}

                {nostr && !offer && (<>
                {error && (
                    <div className="error-banner">
                        <AlertCircle size={16} />
                        <span>{error}</span>
                    </div>
                )}

                {/* In the app: a key kept in the phone's password manager */}
                {canSaveKeys && (<>
                    <button
                        type="button"
                        onClick={handleSavedKeyLogin}
                        disabled={loading}
                        className="w-full btn-login flex items-center justify-center gap-3 py-3 rounded-full"
                    >
                        <KeyRound size={20} />
                        <span>{t('savedKey.useSaved')}</span>
                    </button>
                    <div className="divider"><span>{t('common.or')}</span></div>
                </>)}

                {/* Quick login methods */}
                {hasQuickMethods && (
                    <div className="quick-login-buttons">
                        {hasNostrExtension && (
                            <button
                                onClick={handleExtensionLogin}
                                disabled={loading}
                                className="w-full btn-login flex items-center justify-center gap-3 py-3 rounded-full"
                            >
                                {loading && !nsecInput.trim() ? (
                                    <Loader2 size={20} className="spin" />
                                ) : (
                                    <Globe size={20} />
                                )}
                                <span>{loading && !nsecInput.trim() ? t('common.connecting') : t('login.loginWithExtension')}</span>
                            </button>
                        )}
                        {amberAvailable && (
                            <>
                                <button
                                    onClick={handleAmberLogin}
                                    disabled={loading}
                                    className="w-full btn-login flex items-center justify-center gap-3 py-3 rounded-full"
                                >
                                    <Smartphone size={20} />
                                    <span>{t('login.signInWithAmberApp')}</span>
                                </button>
                                <p className="login-hint" style={{ textAlign: 'center', margin: 0 }}>
                                    {t('login.amberHint')}{' '}
                                    <button
                                        type="button"
                                        className="login-link-btn"
                                        onClick={() => { setLoginMode('bunker'); setBunkerView('scan'); setError(''); }}
                                    >
                                        {t('login.remoteSignerScan')}
                                    </button>
                                </p>
                            </>
                        )}
                    </div>
                )}

                {/* Divider between quick methods and manual methods */}
                {hasQuickMethods && (
                    <div className="divider"><span>{t('common.or')}</span></div>
                )}

                {/* Login mode tabs */}
                <div className="mode-tabs">
                    <button
                        className={`mode-tab ${loginMode === 'nsec' ? 'active' : ''}`}
                        onClick={() => { setLoginMode('nsec'); setError(''); }}
                    >
                        <Key size={14} /> {t('login.nsecKey')}
                    </button>
                    <button
                        className={`mode-tab ${loginMode === 'seed' ? 'active' : ''}`}
                        onClick={() => { setLoginMode('seed'); setError(''); }}
                    >
                        <FileText size={14} /> {t('login.seedPhrase')}
                    </button>
                    <button
                        className={`mode-tab ${loginMode === 'file' ? 'active' : ''}`}
                        onClick={() => { setLoginMode('file'); setError(''); }}
                    >
                        <FileKey size={14} /> {t('login.keyFile')}
                    </button>
                    {NIP46_ENABLED && (
                        <button
                            className={`mode-tab ${loginMode === 'bunker' ? 'active' : ''}`}
                            onClick={() => { setLoginMode('bunker'); setError(''); }}
                        >
                            <Smartphone size={14} /> {t('login.remote')}
                        </button>
                    )}
                </div>

                {/* Login with a password-protected key backup */}
                {loginMode === 'file' && (
                    <form onSubmit={handleKeyFileLogin} className="w-full" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                        <p className="login-subtext" style={{ margin: 0 }}>{t('login.keyFileOrPaste')}</p>
                        <button
                            type="button"
                            onClick={() => keyFileInput.current?.click()}
                            className="w-full btn-nostr flex items-center justify-center gap-3 py-3 rounded-full"
                        >
                            <FileKey size={18} />
                            <span>{keyFileName || t('login.keyFileChoose')}</span>
                        </button>
                        {/* Android drops extensions it has no type for, so the types are listed too. */}
                        <input
                            ref={keyFileInput}
                            type="file"
                            accept=".nostrkey,.txt,.json,application/json,text/plain,application/octet-stream"
                            onChange={openKeyFile}
                            hidden
                        />
                        <textarea
                            value={keyFileName ? '' : keyFileText}
                            onChange={(e) => { setKeyFileText(e.target.value); setKeyFileName(''); }}
                            placeholder="ncryptsec1…"
                            aria-label={t('login.keyFileBackupLabel')}
                            className="key-input"
                            rows={3}
                            autoComplete="off"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            style={{ fontFamily: 'Menlo, Consolas, monospace', fontSize: '0.89rem', padding: '0.75rem 1rem', borderRadius: '1rem', resize: 'vertical' }}
                        />
                        <div className="key-input-wrapper">
                            <Key size={16} className="key-input-icon" />
                            <input
                                type="password"
                                placeholder={t('login.keyFilePasswordLabel')}
                                aria-label={t('login.keyFilePasswordLabel')}
                                value={keyFilePassword}
                                onChange={(e) => setKeyFilePassword(e.target.value)}
                                className="key-input"
                                autoComplete="current-password"
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={loading || !keyFileText.trim()}
                            className="w-full btn-login flex items-center justify-center gap-3 py-3 rounded-full"
                        >
                            {loading ? <Loader2 size={20} className="spin" /> : <Radio size={20} />}
                            <span>{loading ? t('login.keyFileUnlocking') : t('login.keyFileSignIn')}</span>
                        </button>
                    </form>
                )}

                {/* Login with nsec */}
                {loginMode === 'nsec' && (
                    <form onSubmit={handleNsecLogin} className="w-full" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        {/* For password managers: the key is the password, its npub the username. */}
                        <input
                            type="text"
                            name="username"
                            autoComplete="username"
                            value={nsecNpub}
                            onChange={() => {}}
                            tabIndex={-1}
                            aria-hidden="true"
                            className="pm-username"
                        />
                        <div className="key-input-wrapper">
                            <Key size={16} className="key-input-icon" />
                            <input
                                type="password"
                                name="password"
                                placeholder={t('login.pasteNsec')}
                                value={nsecInput}
                                onChange={(e) => setNsecInput(e.target.value)}
                                className="key-input"
                                autoComplete="current-password"
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={loading || !nsecInput.trim()}
                            className="w-full btn-login flex items-center justify-center gap-3 py-3 rounded-full"
                        >
                            {loading && nsecInput.trim() ? (
                                <Loader2 size={20} className="spin" />
                            ) : (
                                <Radio size={20} />
                            )}
                            <span>{loading && nsecInput.trim() ? t('login.connecting') : t('login.loginWithNsec')}</span>
                        </button>
                    </form>
                )}

                {/* Login with seed phrase */}
                {loginMode === 'seed' && (
                    <form onSubmit={handleSeedLogin} className="w-full" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        <textarea
                            placeholder={t('login.seedPlaceholder')}
                            value={seedInput}
                            onChange={(e) => setSeedInput(e.target.value)}
                            className="seed-input"
                            autoComplete="off"
                            rows={3}
                        />
                        <button
                            type="submit"
                            disabled={loading || !seedInput.trim()}
                            className="w-full btn-login flex items-center justify-center gap-3 py-3 rounded-full"
                        >
                            {loading && seedInput.trim() ? (
                                <Loader2 size={20} className="spin" />
                            ) : (
                                <Radio size={20} />
                            )}
                            <span>{loading && seedInput.trim() ? t('login.connecting') : t('login.loginWithSeed')}</span>
                        </button>
                    </form>
                )}

                {/* Login with remote signer (NIP-46) */}
                {loginMode === 'bunker' && (
                    <div className="w-full" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        {/* Sub-toggle: QR pairing vs bunker:// paste */}
                        <div className="mode-tabs">
                            <button
                                type="button"
                                className={`mode-tab ${bunkerView === 'scan' ? 'active' : ''}`}
                                onClick={() => { setBunkerView('scan'); setError(''); }}
                            >
                                <QrCode size={14} /> {t('login.remoteSignerScan')}
                            </button>
                            <button
                                type="button"
                                className={`mode-tab ${bunkerView === 'paste' ? 'active' : ''}`}
                                onClick={() => { setBunkerView('paste'); setError(''); }}
                            >
                                <Key size={14} /> {t('login.remoteSignerPaste')}
                            </button>
                        </div>

                        {bunkerView === 'scan' ? (
                            <NostrConnectQR
                                onSuccess={handleResult}
                                membershipPair={!!onPaired}
                                onError={(msg) => setError(msg)}
                            />
                        ) : (
                            <form onSubmit={handleBunkerLogin} className="w-full" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                <div className="key-input-wrapper">
                                    <Smartphone size={16} className="key-input-icon" />
                                    <input
                                        type="text"
                                        placeholder={t('login.bunkerPlaceholder')}
                                        value={bunkerInput}
                                        onChange={(e) => setBunkerInput(e.target.value)}
                                        className="key-input"
                                        autoComplete="off"
                                    />
                                </div>
                                <button
                                    type="submit"
                                    disabled={loading || !bunkerInput.trim()}
                                    className="w-full btn-login flex items-center justify-center gap-3 py-3 rounded-full"
                                >
                                    {loading && bunkerInput.trim() ? (
                                        <Loader2 size={20} className="spin" />
                                    ) : (
                                        <Radio size={20} />
                                    )}
                                    <span>{loading && bunkerInput.trim() ? t('login.connectingToSigner') : t('login.loginWithRemoteSigner')}</span>
                                </button>
                            </form>
                        )}
                        <p className="login-hint" style={{ textAlign: 'center' }}>
                            {t('login.worksWithSigners')}
                        </p>
                    </div>
                )}

                {/* Passkey (NIP-K1): kept for members who already saved one, but
                    not promoted — new passkeys need PRF, which many browsers
                    and password managers lack. Always shown on the web: a new
                    device has no local index and finds the passkey by discovery. */}
                {passkeyAvailable && (
                    <p className="login-hint" style={{ textAlign: 'center' }}>
                        <button
                            type="button"
                            onClick={handlePasskeyLogin}
                            disabled={loading}
                            className="login-link-btn"
                        >
                            {t('login.loginWithPasskey')}
                        </button>
                    </p>
                )}

                {/* Create a Nostr key */}
                <div className="login-footer">
                    <p className="login-subtext" style={{ marginBottom: '0.5rem' }}>{t('emailSignIn.ownKeyPrompt')}</p>
                    <Link to="/signup" className="btn-create-account">
                        {t('emailSignIn.createKey')}
                    </Link>
                </div>

                {/* Extension hint — on the web, when no extension was detected */}
                {!hasNostrExtension && !isNativePlatform() && (
                    <>
                        <div className="divider mt-4"><span>or</span></div>
                        <p className="login-subtext" style={{ textAlign: 'center' }}>
                            Have a Nostr browser extension?{' '}
                            <button
                                onClick={handleExtensionLogin}
                                disabled={loading}
                                className="login-link-btn"
                            >
                                {t('login.loginWithExtension')}
                            </button>
                        </p>
                        <div className="extension-links">
                            <p className="login-hint">{t('login.installExtension')}</p>
                            <div className="flex gap-3 mt-1 justify-center">
                                <a href="https://chromewebstore.google.com/detail/nos2x/kpgefcfmnafjgpblomihpgcdlhiodkdc" target="_blank" rel="noopener noreferrer" className="extension-link">
                                    Chrome (nos2x)
                                </a>
                                <span className="text-xs text-gray-300">|</span>
                                <a href="https://addons.mozilla.org/en-US/firefox/addon/nos2x-fox/" target="_blank" rel="noopener noreferrer" className="extension-link">
                                    Firefox (nos2x-fox)
                                </a>
                            </div>
                        </div>
                    </>
                )}
                </>)}
            </div>

            <style jsx>{`
                .login-container {
                    min-height: calc(100vh - 150px);
                    min-height: calc(100dvh - 150px);
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    background: var(--color-gray-50);
                    padding: clamp(1rem, 3vh, 2rem) clamp(0.5rem, 2vh, 1rem);
                }
                @media (max-width: 768px) {
                    .login-container {
                        box-sizing: border-box;
                        min-height: calc(100dvh - 145px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
                        padding-block: 0.75rem;
                    }
                }
                .login-card {
                    background: var(--color-surface);
                    color: var(--color-text, inherit);
                    padding: clamp(1rem, 2.5vh, 2rem);
                    border-radius: 1.5rem;
                    box-shadow: 0 4px 24px rgba(0,0,0,0.08);
                    border: 1px solid var(--color-gray-200);
                    width: 100%;
                    max-width: 440px;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                }
                .welcome-logo { margin: 0 0 0.5rem; }
                .welcome-logo + .login-heading { margin: 0 0 0.65rem; }
                .membership-signin-note { margin: 0 0 0.85rem; text-align: center; color: var(--color-gray-500); font-size: 0.97rem; line-height: 1.4; }
                .quick-login-buttons .btn-nostr { display: flex; align-items: center; justify-content: center; gap: 0.5rem; }
                .login-heading {
                    font-size: clamp(1.25rem, 3vh, 1.5rem);
                    font-weight: 700;
                    margin-bottom: clamp(0.25rem, 1vh, 0.5rem);
                    color: var(--color-text, inherit);
                }
                .login-subtext {
                    font-size: 0.97rem;
                    color: var(--color-gray-500);
                }
                .login-hint {
                    font-size: 0.84rem;
                    color: var(--color-gray-500);
                }
                .login-label {
                    display: block;
                    margin-bottom: 4px;
                    font-size: 0.97rem;
                    color: var(--color-gray-500);
                }
                /* The back button (BackButton) at the card's top left. */
                .login-card :global(.login-back) {
                    align-self: flex-start;
                    margin: -0.5rem 0 0.25rem -10px;
                }
                .login-footer {
                    margin-top: clamp(1rem, 3vh, 1.5rem);
                    padding-top: clamp(0.5rem, 1.5vh, 0.75rem);
                    border-top: 1px solid var(--color-gray-200);
                    width: 100%;
                    text-align: center;
                }
                .quick-login-buttons {
                    display: flex;
                    flex-direction: column;
                    gap: 0.75rem;
                    width: 100%;
                }
                .btn-login {
                    background: var(--color-primary);
                    color: white;
                    font-size: 1.06rem;
                    font-weight: 600;
                    transition: all 0.2s;
                    border: none;
                    cursor: pointer;
                    border-radius: 9999px;
                    padding: clamp(0.75rem, 2vh, 1rem) 1.5rem;
                }
                .btn-login:hover { opacity: 0.9; }
                .btn-login:disabled { opacity: 0.5; cursor: not-allowed; }
                .btn-nostr {
                    background: transparent;
                    color: var(--color-text, inherit);
                    font-size: 1.06rem;
                    font-weight: 600;
                    border: 1px solid var(--color-gray-200);
                    cursor: pointer;
                    border-radius: 9999px;
                    padding: clamp(0.75rem, 2vh, 1rem) 1.5rem;
                    transition: border-color 0.2s;
                }
                .btn-nostr:hover { border-color: var(--color-primary); }
                /* :global() for components (Link, icons): styled-jsx only scopes plain elements */
                .login-footer :global(.btn-create-account) {
                    display: block;
                    width: 100%;
                    padding: clamp(0.75rem, 2vh, 1rem) 1.5rem;
                    background: var(--color-primary);
                    color: white;
                    font-size: 1.06rem;
                    font-weight: 600;
                    text-decoration: none;
                    text-align: center;
                    border-radius: 9999px;
                    transition: opacity 0.2s;
                }
                .login-footer :global(.btn-create-account:hover) { opacity: 0.9; }
                .login-link-btn {
                    background: none;
                    border: none;
                    color: var(--color-primary);
                    font-weight: 500;
                    cursor: pointer;
                    padding: 0;
                    font-size: inherit;
                }
                .login-link-btn:hover { text-decoration: underline; }
                .divider {
                    width: 100%;
                    display: flex;
                    align-items: center;
                    gap: 1rem;
                    margin: 0.75rem 0;
                    color: var(--color-gray-500);
                    font-size: 0.97rem;
                }
                .divider::before,
                .divider::after {
                    content: '';
                    flex: 1;
                    height: 1px;
                    background: var(--color-gray-200);
                }
                .mode-tabs {
                    display: grid;
                    grid-template-columns: 1fr 1fr;
                    width: 100%;
                    gap: 0.75rem;
                    margin-bottom: clamp(0.75rem, 2vh, 1.5rem);
                }
                .mode-tab {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    gap: 6px;
                    padding: 0.75rem 0.5rem;
                    border: 1px solid var(--color-gray-200);
                    border-radius: 9999px;
                    background: transparent;
                    color: var(--color-gray-500);
                    font-size: 0.89rem;
                    font-weight: 500;
                    cursor: pointer;
                    transition: all 0.2s;
                }
                .mode-tab:hover {
                    border-color: var(--color-gray-400);
                    color: var(--color-text, inherit);
                }
                .mode-tab.active {
                    border-color: var(--color-primary);
                    color: var(--color-primary);
                    background: var(--color-blue-tint);
                    font-weight: 600;
                }
                .pm-username {
                    position: absolute;
                    width: 1px;
                    height: 1px;
                    opacity: 0;
                    pointer-events: none;
                }
                .key-input-wrapper {
                    width: 100%;
                    box-sizing: border-box;
                    display: flex;
                    align-items: center;
                    gap: 0.5rem;
                    padding: clamp(0.75rem, 2vh, 1rem) 1.5rem;
                    border: 1px solid var(--color-gray-200);
                    border-radius: 9999px;
                    background: var(--color-surface);
                    transition: border-color 0.2s;
                }
                .key-input-wrapper:focus-within {
                    border-color: var(--color-primary);
                }
                .key-input-wrapper :global(.key-input-icon) {
                    flex-shrink: 0;
                    color: var(--color-gray-500);
                }
                .key-input {
                    flex: 1;
                    min-width: 0;
                    border: none;
                    outline: none;
                    font-size: 1.01rem;
                    background: transparent;
                    color: var(--color-text, inherit);
                }
                .key-input::placeholder,
                .seed-input::placeholder {
                    color: var(--color-gray-500);
                }
                .seed-input {
                    width: 100%;
                    padding: 0.75rem;
                    border: 1px solid var(--color-gray-200);
                    border-radius: 1rem;
                    font-size: 1.01rem;
                    font-family: monospace;
                    outline: none;
                    resize: none;
                    transition: border-color 0.2s;
                    background: var(--color-surface);
                    color: var(--color-text, inherit);
                }
                .seed-input:focus {
                    border-color: var(--color-primary);
                }
                .extension-links {
                    margin-top: 0.75rem;
                    text-align: center;
                }
                .extension-link {
                    font-size: 0.84rem;
                    color: var(--color-primary);
                    text-decoration: none;
                    font-weight: 500;
                }
                .extension-link:hover {
                    text-decoration: underline;
                }
                .error-banner {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    background: var(--color-red-tint);
                    color: var(--color-error);
                    padding: 0.75rem 1rem;
                    border-radius: 0.75rem;
                    font-size: 0.97rem;
                    width: 100%;
                    margin-bottom: 1rem;
                    border: 1px solid var(--badge-error-bg);
                }
                .login-card :global(.spin) {
                    animation: spin 1s linear infinite;
                }
                @keyframes spin {
                    from { transform: rotate(0deg); }
                    to { transform: rotate(360deg); }
                }
            `}</style>
        </div>
    );
};

// The Nostr ways in: [name, note, icon, tile tone] (the study's nostrMethods).
const NOSTR_METHODS = {
    saved: ['savedKey', Key, 'fig'], remote: ['remote', QrCode, 'sky'], nsec: ['nsec', Key, 'gold'],
    seed: ['seed', FileText, 'leaf'], file: ['file', Lock, 'fig'], extension: ['extension', Globe, 'sky'],
    amber: ['amber', Smartphone, 'gold'], passkey: ['passkey', ShieldCheck, 'leaf'],
};
// The access emblem has four tones; the study maps fig to plum.
const emblemTone = (tone) => ({ fig: 'plum', sky: undefined }[tone] ?? tone);

/** The Terms and Privacy consent, in the app's own words (Decreto 144). */
function Consent({ t, lang }) {
    const open = (e, page) => { e.preventDefault(); openExternal(LEGAL_PAGES[lang][page]); };
    return <p className="wa-legal">
        {t('emailSignIn.consentBefore')}
        <a href={LEGAL_PAGES[lang].terms} onClick={(e) => open(e, 'terms')}>{t('emailSignIn.terms')}</a>
        {t('emailSignIn.consentMiddle')}
        <a href={LEGAL_PAGES[lang].privacy} onClick={(e) => open(e, 'privacy')}>{t('emailSignIn.privacy')}</a>
        {t('emailSignIn.consentAfter')}
    </p>;
}

/** "Approve sign-in" (the study's amber): while a signer or extension is asked. */
function ApproveSignIn({ t, provider, onCancel }) {
    return <>
        <AccessEmblem icon={ShieldCheck} />
        <PageTitle title={t('wa.login.approveTitle')} lede={t('wa.login.approveLede', { provider: t('wa.login.provider_' + provider) })} />
        <div className="wa-auth-request">
            <img src={logoIcon} alt="" />
            <div><strong>Build in El Salvador</strong><small>{t('emailSignIn.useNostr')}</small></div>
        </div>
        <p className="lk-meta wa-pair-status" role="status"><Loader2 className="wa-spin" strokeWidth={STROKE} aria-hidden="true" />{t('wa.login.waitingApproval')}</p>
        <Btn block variant="secondary" onClick={onCancel}>{t('common.cancel')}</Btn>
    </>;
}

/**
 * Sign-in in the member app (the design study's login, loginCode, nostrLogin,
 * nostrMethod and amber): the same handlers as Login, drawn with the kit.
 * Each Nostr method is a page of its own (/login/nostr?method=…).
 */
function GuestSignIn(p) {
    const { t, i18n, nostr, offer, error, loading } = p;
    const lang = i18n.language?.startsWith('es') ? 'es' : 'en';
    const [params, setParams] = useSearchParams();
    const [emailStep, setEmailStep] = useState('email');
    const [qrStatus, setQrStatus] = useState('');
    const [pairView, setPairView] = useState('scan');
    const [fileView, setFileView] = useState('file');
    const method = nostr ? params.get('method') || '' : '';
    const alert = error && <p className="wa-alert" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{error}</p>;
    const page = (children) => <main className="lk-page wa-page wa-auth">{children}</main>;
    const openMethod = (id) => { p.setError(''); setParams({ method: id }); };
    const toMethods = () => { p.setError(''); setParams({}, { replace: true }); };
    const methods = {
        saved: p.canSaveKeys, remote: NIP46_ENABLED, nsec: true, seed: true, file: true,
        extension: p.hasNostrExtension || !isNativePlatform(), amber: p.amberAvailable, passkey: p.passkeyAvailable,
    };
    const nostrRow = (id) => {
        const [key, icon, tone] = NOSTR_METHODS[id];
        return methods[id] && <Row key={id} icon={icon} tone={tone} title={t('wa.login.m_' + key)} meta={t('wa.login.m_' + key + 'Note')} onClick={() => openMethod(id)} />;
    };

    // In the app, after a key signed in: keep it in the phone's password manager?
    if (offer) return page(<>
        <AccessEmblem icon={KeyRound} tone="plum" />
        <PageTitle title={t('savedKey.offerTitle')} lede={t('savedKey.offerBody')} />
        {p.offerNote && <p className="wa-alert" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{p.offerNote}</p>}
        <Btn block icon={p.offerBusy ? Loader2 : KeyRound} disabled={p.offerBusy} onClick={p.saveOfferedKey}>{t('savedKey.save')}</Btn>
        <Btn block variant="secondary" disabled={p.offerBusy} onClick={p.skipOffer}>{t('savedKey.notNow')}</Btn>
    </>);

    if (!nostr) return page(<>
        {emailStep === 'email' && <>
            <div className="wa-login-art"><img src={highlands} alt={t('wa.login.artAlt')} /><div className="wa-login-brand"><img src={logoIcon} alt="BIES" /></div></div>
            {/* The store apps don't name the seller (utils/storeBuild.js). */}
            <PageTitle title={t('wa.login.welcome')} lede={t(membershipLinks() ? 'wa.login.welcomeLede' : 'wa.login.welcomeLedeApp')} />
        </>}
        <EmailSignIn design onSuccess={p.handleResult} onStep={setEmailStep} />
        {emailStep === 'email' && <>
            <div className="wa-auth-divider"><span>{t('common.or')}</span></div>
            {/* The iOS app only: nothing elsewhere. */}
            <AppleSignInButton onSuccess={p.handleResult} />
            <div className="wa-auth-options">
                <button type="button" className="wa-login-choice" onClick={() => p.navigate('/login/private', { state: { from: p.from } })}>
                    <Lock strokeWidth={STROKE} aria-hidden="true" /><span><strong>{t('privateAccount.continue')}</strong><small>{t('wa.login.privateNote')}</small></span>
                    <ChevronRight className="wa-choice-arrow" strokeWidth={STROKE} aria-hidden="true" /></button>
                <button type="button" className="wa-login-choice" onClick={() => p.navigate('/login/nostr', { state: { fromEmail: true, from: p.from } })}>
                    <Radio strokeWidth={STROKE} aria-hidden="true" /><span><strong>{t('emailSignIn.useNostr')}</strong><small>{t('wa.login.nostrNote')}</small></span>
                    <ChevronRight className="wa-choice-arrow" strokeWidth={STROKE} aria-hidden="true" /></button>
            </div>
            <Link className="wa-auth-link" to="/events"><Compass strokeWidth={STROKE} aria-hidden="true" />{t('wa.login.browse')}</Link>
            <Consent t={t} lang={lang} />
        </>}
    </>);

    // A Nostr method's own page.
    if (method && NOSTR_METHODS[method] && methods[method]) {
        const [key, icon, tone] = NOSTR_METHODS[method];
        const approving = (method === 'remote' && qrStatus === 'connecting') || (loading && ['extension', 'amber'].includes(method)) ||
            (loading && method === 'remote' && pairView === 'bunker');
        const others = <button type="button" className="wa-auth-link" onClick={toMethods}>{t('wa.login.otherOptions')}</button>;
        const action = (label, onClick, disabled, type = 'button') => <Btn block type={type} icon={loading ? Loader2 : icon} disabled={loading || disabled} onClick={onClick}>
            {loading ? t('login.connecting') : label}</Btn>;
        let content = null;
        if (method === 'nsec') content = <form onSubmit={p.handleNsecLogin} className="wa-auth-form">
            <input type="text" name="username" autoComplete="username" value={p.nsecNpub} onChange={() => {}} tabIndex={-1} aria-hidden="true" className="pm-username" />
            <Field label={t('wa.login.m_nsec')} type="password" name="password" placeholder="nsec1…" value={p.nsecInput}
                onChange={(e) => p.setNsecInput(e.target.value)} autoComplete="current-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            {action(t('wa.login.signInKey'), undefined, !p.nsecInput.trim(), 'submit')}
        </form>;
        else if (method === 'seed') content = <form onSubmit={p.handleSeedLogin} className="wa-auth-form">
            <Field as="textarea" label={t('wa.login.m_seed')} placeholder={t('login.seedPlaceholder')} value={p.seedInput}
                onChange={(e) => p.setSeedInput(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} rows={3} />
            {action(t('wa.login.signInSeed'), undefined, !p.seedInput.trim(), 'submit')}
        </form>;
        else if (method === 'file') content = <form onSubmit={p.handleKeyFileLogin} className="wa-auth-form">
            <Seg label={t('wa.login.m_file')} value={fileView} onChange={setFileView} items={[['file', t('wa.login.keyFile')], ['text', t('wa.login.encryptedText')]]} />
            {fileView === 'file' ? <>
                <Btn block variant="secondary" icon={FileKey} onClick={() => p.keyFileInput.current?.click()}>{p.keyFileName || t('login.keyFileChoose')}</Btn>
                <input ref={p.keyFileInput} type="file" accept=".nostrkey,.txt,.json,application/json,text/plain,application/octet-stream" onChange={p.openKeyFile} hidden />
            </> : <Field as="textarea" label={t('login.keyFileBackupLabel')} placeholder="ncryptsec1…" rows={3} value={p.keyFileName ? '' : p.keyFileText}
                onChange={(e) => { p.setKeyFileText(e.target.value); p.setKeyFileName(''); }} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />}
            <Field label={t('wa.login.backupPassword')} type="password" value={p.keyFilePassword} onChange={(e) => p.setKeyFilePassword(e.target.value)} autoComplete="current-password" />
            <Btn block type="submit" icon={loading ? Loader2 : Lock} disabled={loading || !p.keyFileText.trim()}>{loading ? t('login.keyFileUnlocking') : t('login.keyFileSignIn')}</Btn>
        </form>;
        else if (method === 'remote') content = <>
            <Seg label={t('wa.login.m_remote')} value={pairView} onChange={(v) => { p.setError(''); setPairView(v); }}
                items={[['scan', t('wa.login.scanQr')], ['bunker', t('wa.login.bunker')]]} />
            {pairView === 'scan' ? <NostrConnectQR design onSuccess={p.handleResult} onError={(msg) => p.setError(msg)} onStatus={setQrStatus} />
                : <form onSubmit={p.handleBunkerLogin} className="wa-auth-form">
                    <Field label={t('wa.login.bunker')} placeholder={t('login.bunkerPlaceholder')} value={p.bunkerInput}
                        onChange={(e) => p.setBunkerInput(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
                    {action(t('wa.login.connect'), undefined, !p.bunkerInput.trim(), 'submit')}
                </form>}
        </>;
        else if (method === 'saved') content = action(t('savedKey.useSaved'), p.handleSavedKeyLogin);
        else if (method === 'extension') content = action(t('wa.login.useExtension'), p.handleExtensionLogin);
        else if (method === 'amber') content = <>{action(t('wa.login.openAmber'), p.handleAmberLogin)}<p className="wa-access-hint">{t('login.amberHint')}</p></>;
        else if (method === 'passkey') content = action(t('wa.login.usePasskey'), p.handlePasskeyLogin);
        return page(<>
            {approving && <ApproveSignIn t={t} provider={method} onCancel={() => { p.setLoading(false); toMethods(); }} />}
            {/* Hidden, not gone, while approving: a QR pairing stays alive under it. */}
            <div hidden={approving}>
                <AccessEmblem icon={icon} tone={emblemTone(tone)} />
                <PageTitle title={t('wa.login.m_' + key)} lede={t('wa.login.m_' + key + 'Note')} />
                {alert}
                {content}
                {others}
            </div>
        </>);
    }

    // The Nostr methods (nostrLogin).
    const more = ['extension', 'amber', 'passkey'].filter((id) => methods[id]);
    return page(<>
        <PageTitle title={t('emailSignIn.useNostr')} lede={t('wa.login.nostrLede')} />
        <div className="lk-over"><TileIcon icon={Radio} tone="fig" /></div>
        {alert}
        {(methods.saved || methods.remote) && <GroupBox>{nostrRow('saved')}{nostrRow('remote')}</GroupBox>}
        <SectionHead title={t('wa.login.importKey')} />
        <GroupBox>{nostrRow('nsec')}{nostrRow('seed')}{nostrRow('file')}</GroupBox>
        {more.length > 0 && <details className="wa-auth-more"><summary>{t('wa.login.moreOptions')}</summary><GroupBox>{more.map(nostrRow)}</GroupBox></details>}
        {/* In the member app /signup is Join BIES, which makes no key. The store apps
            sell no membership, so there it is a private account: a key made on the phone. */}
        <Link className="wa-auth-link" to={membershipLinks() ? '/signup' : '/login/private'} state={{ from: p.from }}>
            <Plus strokeWidth={STROKE} aria-hidden="true" />{t('wa.login.createKey')}</Link>
    </>);
}

export default Login;
