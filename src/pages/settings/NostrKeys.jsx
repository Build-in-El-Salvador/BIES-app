import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nip19 } from 'nostr-tools';
import { Check, CheckCircle, Copy, Eye, EyeOff, Fingerprint, Lock } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { nostrSigner } from '../../services/nostrSigner';
import { keytrService, isLikelyExtensionInterference, isPrfUnsupportedError, isUserCancellation } from '../../services/keytrService';
import { PASSKEY_ENABLED } from '../../config/featureFlags';
import { isNativePlatform } from '../../utils/platform';
import { confirmDeviceOwner } from '../../services/deviceAuth';
import { copyText } from '../../utils/clipboard';
import BackButton from '../../components/BackButton';
import { Btn, PageTitle, SectionHead, STROKE } from '../../design/kit';
import { ErrorLine, Note, Notice } from './SettingsKit';
import { takeKeyOffered } from './keyPath';

const MASK = '••••  ••••  ••••  ••••';

/**
 * Settings → Nostr settings → Your Nostr key (the design study's yourKey,
 * for a key on this device): the secret key, masked until Reveal (Face ID
 * or the passcode in the phone app), or where it's held (an extension, a
 * signer, Amber, or BIES for email accounts, with Take your key); and the
 * passkey backup on the web. The public key is on Nostr identity.
 *
 * `title` and `intro`: the page as Wallet recovery (WalletRecovery.jsx).
 */
const NostrKeys = ({ back = "/settings/nostr", title, intro }) => {
    const { t } = useTranslation();
    const { user } = useAuth();
    const npub = user?.nostrPubkey ? nip19.npubEncode(user.nostrPubkey) : null;
    const loginMethod = nostrSigner.storedMethod; // 'extension' | 'nsec' | 'bunker' | 'amber' | 'hosted' | null

    const [nsecRevealed, setNsecRevealed] = useState(false);
    const [nsecValue, setNsecValue] = useState(null);
    const [nsecLoading, setNsecLoading] = useState(false);
    const [nsecError, setNsecError] = useState('');
    const [copiedKey, setCopiedKey] = useState(null);

    const [passkeySupported, setPasskeySupported] = useState(false);
    const [prfSupport, setPrfSupport] = useState({ supported: true });
    const [hasPasskey, setHasPasskey] = useState(() => keytrService.hasCredential(user?.nostrPubkey));
    const [savingPasskey, setSavingPasskey] = useState(false);
    const [savingBackup, setSavingBackup] = useState(false);
    const [removingPasskey, setRemovingPasskey] = useState(false);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [passkeyError, setPasskeyError] = useState('');
    const [passkeySuccess, setPasskeySuccess] = useState('');

    useEffect(() => {
        // WebAuthn does not exist in WKWebView (Capacitor native shell)
        if (typeof PublicKeyCredential === 'undefined' || isNativePlatform()) return;
        keytrService.checkSupport().then(setPasskeySupported);
        // PRF gates registration only (keytr 0.8.0 is PRF-only for new passkeys);
        // login/remove of existing credentials stays available regardless.
        keytrService.checkPrfSupport().then(setPrfSupport);
    }, []);

    const copyToClipboard = useCallback(async (text, label) => {
        if (!(await copyText(text))) return;
        setCopiedKey(label);
        setTimeout(() => setCopiedKey(null), 2000);
    }, []);

    const handleRevealNsec = useCallback(async () => {
        setNsecError('');
        // In the phone app, only for the phone's owner: Face ID or the passcode.
        const owner = await confirmDeviceOwner({ reason: t('account.key.deviceReason'), cancelTitle: t('common.cancel') });
        if (owner === 'no-lock') { setNsecError(t('account.key.deviceNoLock')); return; }
        if (owner !== 'ok') return;
        // Key already in memory
        const inMemory = nostrSigner.getNsec();
        if (inMemory) {
            setNsecValue(inMemory);
            setNsecRevealed(true);
            return;
        }
        // Try re-acquiring via passkey (unavailable in the native WKWebView shell)
        if (PASSKEY_ENABLED && typeof PublicKeyCredential !== 'undefined' && !isNativePlatform() && user?.nostrPubkey && keytrService.hasCredential(user.nostrPubkey)) {
            setNsecLoading(true);
            try {
                // Only this account's key — never another account's passkey.
                const nsec = await keytrService.loginWithPasskey({ expectedPubkey: user.nostrPubkey });
                nostrSigner.setNsec(nsec);
                setNsecValue(nsec);
                setNsecRevealed(true);
            } catch (err) {
                if (isUserCancellation(err)) return;
                setNsecError(t(err.pubkeyMismatch ? 'st.keys.passkeyMismatch' : 'st.keys.passkeyFailed'));
            } finally {
                setNsecLoading(false);
            }
            return;
        }
        setNsecError(t('st.keys.notInSession'));
    }, [t, user?.nostrPubkey]);

    const handleHideNsec = useCallback(() => {
        setNsecRevealed(false);
        setNsecValue(null);
    }, []);

    const getNsecForPasskey = useCallback(() => {
        const nsec = nsecValue || nostrSigner.getNsec();
        if (!nsec) {
            setPasskeyError(t('st.keys.revealFirst'));
            return null;
        }
        return nsec;
    }, [nsecValue, t]);

    const handleSavePasskey = useCallback(async () => {
        setPasskeyError('');
        setPasskeySuccess('');
        const nsec = getNsecForPasskey();
        if (!nsec) return;
        setSavingPasskey(true);
        try {
            await keytrService.saveWithPasskey(nsec, user.nostrPubkey);
            setHasPasskey(true);
            setPasskeySuccess(t('st.keys.passkeySaved'));
        } catch (err) {
            if (isPrfUnsupportedError(err)) setPasskeyError(t('st.keys.noPrf'));
            else if (!isUserCancellation(err)) setPasskeyError(err.message || t('st.keys.saveFailed'));
        } finally {
            setSavingPasskey(false);
        }
    }, [getNsecForPasskey, t, user?.nostrPubkey]);

    const handleAddBackupGateway = useCallback(async () => {
        setPasskeyError('');
        setPasskeySuccess('');
        const nsec = getNsecForPasskey();
        if (!nsec) return;
        setSavingBackup(true);
        try {
            const added = await keytrService.addBackupGateway(nsec, user.nostrPubkey);
            setPasskeySuccess(t('st.keys.gatewaysAdded', { gateways: added.map(a => a.gateway).join(', ') }));
        } catch (err) {
            if (isPrfUnsupportedError(err)) setPasskeyError(t('st.keys.noPrf'));
            else if (!isUserCancellation(err)) setPasskeyError(err.message || t('st.keys.gatewayFailed'));
        } finally {
            setSavingBackup(false);
        }
    }, [getNsecForPasskey, t, user?.nostrPubkey]);

    // Two clicks: the first arms the button, the second retracts the backup.
    const handleRemovePasskey = useCallback(async () => {
        setPasskeyError('');
        setPasskeySuccess('');
        if (!confirmRemove) { setConfirmRemove(true); return; }
        setConfirmRemove(false);
        setRemovingPasskey(true);
        try {
            const { deleted } = await keytrService.removePasskey(user.nostrPubkey);
            setHasPasskey(false);
            setPasskeySuccess(t(deleted > 0 ? 'st.keys.removedEverywhere' : 'st.keys.removedHere'));
        } catch (err) {
            if (!isUserCancellation(err)) setPasskeyError(err.message || t('st.keys.removeFailed'));
        } finally {
            setRemovingPasskey(false);
        }
    }, [confirmRemove, t, user?.nostrPubkey]);

    // An armed "Confirm" goes back to "Remove Passkey" if it isn't clicked.
    useEffect(() => {
        if (!confirmRemove) return undefined;
        const timer = setTimeout(() => setConfirmRemove(false), 8000);
        return () => clearTimeout(timer);
    }, [confirmRemove]);

    const keyHeldElsewhere = { extension: t('st.keys.heldExtension'), bunker: t('st.keys.heldBunker'), amber: t('st.keys.heldAmber') }[loginMethod];

    const passkeyErrorBlock = passkeyError && <>
        <ErrorLine>{passkeyError}</ErrorLine>
        {isLikelyExtensionInterference(passkeyError) && <Notice>{t('st.keys.extensionHint')}</Notice>}
    </>;
    const revealed = nsecRevealed && nsecValue;

    // The study's yourKey: the key masked in a box, Reveal under it. Where
    // it's held elsewhere, or by BIES, the page says so instead.
    return (
        <div className="lk-page st-page">
            <BackButton fallback={back} />
            <PageTitle title={title || t('st.key.title')} lede={title ? undefined : t('st.key.lede')} />
            {intro}
            {!npub ? <div className="lk-box"><p>{t('settings.noNostrKey')}</p></div> : keyHeldElsewhere ? <Notice>{keyHeldElsewhere}</Notice>
                : loginMethod === 'hosted' ? <Notice action={takeKeyOffered(user) && <Btn variant="secondary" to="/settings/your-key">{t('account.takeKeyButton')}</Btn>}>
                    {t('account.hostedBanner')}</Notice>
                : <>
                    {revealed && <Notice>{t('st.keys.neverShare')}</Notice>}
                    <div className="lk-box st-key-box">
                        <span className="lk-meta"><Lock strokeWidth={STROKE} aria-hidden="true" />
                            {revealed ? <code className="st-key-value">{nsecValue}</code> : <span aria-label={t('st.keys.hidden')}>{MASK}</span>}</span>
                    </div>
                    {nsecError && <ErrorLine>{nsecError}</ErrorLine>}
                    {revealed ? <>
                        <Btn block variant="secondary" icon={copiedKey === 'nsec' ? Check : Copy} onClick={() => copyToClipboard(nsecValue, 'nsec')}>
                            {copiedKey === 'nsec' ? t('nostrSettings.copied') : t('st.keys.copy')}</Btn>
                        <Btn block variant="secondary" icon={EyeOff} onClick={handleHideNsec}>{t('st.keys.hide')}</Btn>
                    </> : <Btn block variant="secondary" icon={nsecLoading ? Fingerprint : Eye} onClick={handleRevealNsec} disabled={nsecLoading}>
                        {nsecLoading ? t('st.keys.checking') : t('st.keys.reveal')}</Btn>}
                </>}

            {/* Passkey quick sign-in (keytr): not in the phone apps (no WebAuthn
                in WKWebView), nor for keys held elsewhere or by BIES. */}
            {npub && PASSKEY_ENABLED && !isNativePlatform() && !keyHeldElsewhere && loginMethod !== 'hosted' && <>
                <SectionHead title={t('st.keys.passkeyTitle')} />
                <div className="lk-box st-passkey">
                    {!passkeySupported ? <p>{t('st.keys.noPasskeys')}</p>
                        : !prfSupport.supported && !hasPasskey ? <p>{t('st.keys.noPrf')}</p>
                        : hasPasskey ? <>
                            <p className="st-hint st-good"><CheckCircle strokeWidth={STROKE} aria-hidden="true" /> {t('st.keys.passkeyActive')}</p>
                            {passkeySuccess && <p className="st-hint st-good" role="status">{passkeySuccess}</p>}
                            {passkeyErrorBlock}
                            {!prfSupport.supported && <p className="st-muted">{t('st.keys.noPrfExisting')}</p>}
                            <div className="lk-actions">
                                <Btn variant="secondary" icon={Fingerprint} onClick={handleAddBackupGateway} disabled={savingBackup || !prfSupport.supported}>
                                    {savingBackup ? t('st.keys.saving') : t('st.keys.addGateway')}</Btn>
                                <Btn variant={confirmRemove ? 'danger' : 'secondary'} onClick={handleRemovePasskey} disabled={removingPasskey}>
                                    {removingPasskey ? t('st.keys.removing') : confirmRemove ? t('st.keys.removeConfirm') : t('st.keys.remove')}</Btn>
                            </div>
                            {confirmRemove && <p className="st-muted">{t('st.keys.removeNote')}</p>}
                        </> : <>
                            <p>{t('st.keys.passkeyPrompt')}</p>
                            {passkeySuccess && <p className="st-hint st-good" role="status">{passkeySuccess}</p>}
                            {passkeyErrorBlock}
                            <Btn variant="secondary" icon={Fingerprint} onClick={handleSavePasskey} disabled={savingPasskey}>
                                {savingPasskey ? t('st.keys.saving') : t('st.keys.savePasskey')}</Btn>
                        </>}
                </div>
                <Note>{t('st.keys.passkeyFooter')}</Note>
            </>}
        </div>
    );
};

export default NostrKeys;
