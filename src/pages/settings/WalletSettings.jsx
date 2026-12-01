import { useEffect, useState } from 'react';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AtSign, Check, Copy, KeyRound, Users, Wallet as WalletIcon } from 'lucide-react';
import { useSatlantisWallet } from '../../context/SatlantisWalletContext';
import { useAuth } from '../../context/AuthContext';
import { satlantisWalletApi } from '../../services/api';
import { secureGet } from '../../services/secureStore';
import { SettingsGroup, SettingsPage, SettingsRow, Switch } from '../../components/settings/SettingsUI';

function WalletContactSharing({ owner, address, open, es }) {
    const [enabled, setEnabled] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const label = es ? 'Compartir con amigos' : 'Share with friends';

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
        <SettingsRow icon={Users} label={label} desc={es
            ? 'Tus amigos de BIES podrán elegir tu dirección Satlantis al enviar sats.'
            : 'BIES friends can select your Satlantis receiving address when sending sats.'}>
            <Switch checked={enabled === true} onChange={change} disabled={enabled === null || busy || (!address && !enabled)} label={label} />
        </SettingsRow>
        {error && <div role="alert" className="set-pad">
            {es ? 'No se pudo actualizar el ajuste.' : 'Could not update address sharing.'}
            {enabled === null && <button type="button" className="btn" onClick={() => setAttempt(attempt + 1)}>{es ? 'Reintentar' : 'Retry'}</button>}
        </div>}
    </>;
}

export default function WalletSettings() {
    const es = useTranslation().i18n.language.startsWith('es');
    const { user } = useAuth();
    const { state } = useLocation();
    const { flags } = useFeatureFlags();
    const enabled = flags.wallet !== false;
    const { wallet, status, open } = useSatlantisWallet(enabled);
    const [copied, setCopied] = useState('');
    const address = wallet.receiveCapabilities.lightningAddress;
    const back = state?.fromWallet || !user?.communityAccess ? '/wallet' : '/settings';
    const title = es ? 'Ajustes de billetera' : 'Wallet settings';
    const copy = async () => {
        try { await navigator.clipboard.writeText(address); setCopied(address); }
        catch { setCopied('error'); }
    };
    return <SettingsPage title={title} back={back}>
        {enabled && <SettingsGroup title={es ? 'Billetera Lightning' : 'Lightning wallet'}>
            <SettingsRow icon={WalletIcon} label={es ? 'Proveedor' : 'Provider'} value={es ? 'Satlantis · Desarrollo' : 'Satlantis · Development'} />
            {address ? <SettingsRow icon={AtSign} label={es ? 'Dirección para recibir' : 'Receiving address'} desc={address} onClick={copy}>
                {copied === address ? <Check size={17} /> : <Copy size={17} />}
            </SettingsRow> : <SettingsRow icon={AtSign} label={es ? 'Dirección para recibir' : 'Receiving address'}
                desc={status === 'loading' ? (es ? 'Cargando…' : 'Loading…') : (es ? 'Actualizar dirección' : 'Refresh address')} onClick={() => open(true).catch(() => {})} />}
            {copied === address && address && <div role="status" className="set-pad">{es ? 'Dirección copiada' : 'Address copied'}</div>}
            {user?.communityAccess && <WalletContactSharing key={user.nostrPubkey} owner={user.nostrPubkey} address={address} open={open} es={es} />}
            {copied === 'error' && <div className="set-pad"><input readOnly value={address} aria-label={es ? 'Dirección para copiar' : 'Address to copy'} onFocus={e => e.target.select()} /></div>}
        </SettingsGroup>}
        <SettingsGroup title={es ? 'Recuperación' : 'Recovery'} footer={es
            ? 'Satlantis custodia los fondos. Guarda una copia de la clave de tu cuenta Nostr para volver a acceder a tu billetera.'
            : 'Satlantis holds the wallet keys. Back up the Nostr account you use to access your wallet.'}>
            <SettingsRow icon={KeyRound} label={es ? 'Respaldo de la cuenta Nostr' : 'Nostr account backup'}
                to={user?.hostedKey ? '/settings/wallet/backup' : '/settings/wallet/recovery'} />
        </SettingsGroup>
        {secureGet('nwc') && <SettingsGroup title={es ? 'Otras billeteras' : 'Other wallets'}>
            <SettingsRow icon={WalletIcon} label={es ? 'Billetera NWC conectada' : 'Connected NWC wallet'} to="/settings/wallet/connected" />
        </SettingsGroup>}
    </SettingsPage>;
}
