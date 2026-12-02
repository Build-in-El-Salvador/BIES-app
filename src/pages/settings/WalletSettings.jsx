import { useEffect, useState } from 'react';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AtSign, Check, Copy, Key, Link as LinkIcon, Shield, Users, Wallet as WalletIcon } from 'lucide-react';
import { useSatlantisWallet } from '../../context/SatlantisWalletContext';
import { useAuth } from '../../context/AuthContext';
import { satlantisWalletApi } from '../../services/api';
import { secureGet } from '../../services/secureStore';
import BackButton from '../../components/BackButton';
import { GroupBox, PageTitle, Row, STROKE, Switch, TileIcon } from '../../design/kit';
import '../../design/areas/wallet.css';

function WalletContactSharing({ owner, address, open }) {
    const { t } = useTranslation();
    const [enabled, setEnabled] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const label = t('wa.walletSettings.share');

    useEffect(() => {
        let active = true;
        setError(false);
        satlantisWalletApi.contactSharing(owner).then(result => {
            if (active) setEnabled(result.enabled);
        }).catch(() => {
            if (active) setError(true);
        });
        return () => { active = false; };
    }, [attempt, owner]);

    async function change(value) {
        setBusy(true);
        setError(false);
        try {
            if (value) await open(true);
            const result = await satlantisWalletApi.setContactSharing(owner, value);
            setEnabled(result.enabled);
        } catch { setError(true); }
        finally { setBusy(false); }
    }

    return <>
        <div className="lk-row lk-setting-row">
            <TileIcon icon={Users} tone="gold" />
            <span className="lk-rowtext"><strong id="wa-share-label">{label}</strong><small>{t('wa.walletSettings.shareMeta')}</small></span>
            <Switch checked={enabled === true} onChange={change} aria-labelledby="wa-share-label"
                disabled={enabled === null || busy || (!address && !enabled)} />
        </div>
        {error && <p role="alert" className="wa-alert">{t('wa.walletSettings.shareFailed')}
            {enabled === null && <button type="button" className="lk-textlink" onClick={() => setAttempt(attempt + 1)}>{t('wa.events.retry')}</button>}</p>}
    </>;
}

/** Wallet settings (the design study's walletSettings): the Satlantis wallet, its address, sharing and backup. */
export default function WalletSettings() {
    const { t } = useTranslation();
    const { user } = useAuth();
    const { state } = useLocation();
    const { flags } = useFeatureFlags();
    const enabled = flags.wallet !== false;
    const { wallet, status, open } = useSatlantisWallet(enabled);
    const [copied, setCopied] = useState('');
    const address = wallet.receiveCapabilities.lightningAddress;
    const back = state?.fromWallet || !user?.communityAccess ? '/wallet' : '/settings';
    const copy = async () => {
        try { await navigator.clipboard.writeText(address); setCopied(address); }
        catch { setCopied('error'); }
    };
    const hosted = !!user?.hostedKey;
    return <div className="lk-page wa-page">
        <BackButton fallback={back} />
        <PageTitle title={t('wa.walletSettings.title')} lede={t('wa.walletSettings.lede')} />
        <GroupBox>
            {secureGet('nwc') && <Row icon={LinkIcon} tone="gold" title={t('wa.connected.title')} meta={t('wa.walletSettings.connectedMeta')} to="/settings/wallet/connected" />}
            <Row icon={hosted ? Shield : Key} tone="gold" title={t(hosted ? 'wa.backup.title' : 'wa.recovery.title')}
                meta={t('wa.walletSettings.backupMeta')} to={hosted ? '/settings/wallet/backup' : '/settings/wallet/recovery'} />
            {enabled && <>
                <Row icon={WalletIcon} tone="gold" title={t('nav.wallet')} meta={t('wa.walletSettings.provider')} to="/wallet" />
                {address
                    ? <Row icon={AtSign} tone="gold" title={t('wa.walletSettings.address')} meta={address} onClick={copy}
                        end={copied === address ? <Check className="lk-arrow" strokeWidth={STROKE} aria-hidden="true" /> : <Copy className="lk-arrow" strokeWidth={STROKE} aria-hidden="true" />} />
                    : <Row icon={AtSign} tone="gold" title={t('wa.walletSettings.address')}
                        meta={status === 'loading' ? t('common.loading') : t('wa.walletSettings.refreshAddress')} onClick={() => open(true).catch(() => {})} />}
                {user?.communityAccess && <WalletContactSharing key={user.nostrPubkey} owner={user.nostrPubkey} address={address} open={open} />}
            </>}
        </GroupBox>
        {copied === address && address && <p role="status" className="lk-meta">{t('wa.walletSettings.copied')}</p>}
        {copied === 'error' && <label className="lk-field">{t('wa.walletSettings.address')}
            <input readOnly value={address} onFocus={e => e.target.select()} /></label>}
        <p className="lk-meta wa-note">{t('wa.walletSettings.custody')}</p>
    </div>;
}
