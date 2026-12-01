import { useTranslation } from 'react-i18next';
import { Bitcoin } from 'lucide-react';
import { useSatlantisWallet } from '../../context/SatlantisWalletContext';
import { WalletView } from '../../pages/Wallet';

export function SatlantisBitcoin() {
    const { i18n } = useTranslation();
    const es = i18n.language.startsWith('es');
    const { wallet, status, open } = useSatlantisWallet(true);
    if (wallet.connected) return <>
        {status !== 'ready' && <p role="status">{es ? 'No se pudo actualizar el saldo.' : 'The balance could not be refreshed.'}</p>}
        <WalletView nwcOnly wallet={wallet} />
    </>;
    const waiting = status === 'loading';
    const authorize = status === 'authorize';
    return <section className="pass-empty">
        <span className="pass-icon"><Bitcoin size={30} /></span>
        <h2>{es ? 'Tu billetera Bitcoin' : 'Your Bitcoin wallet'}</h2>
        <p role="status">{waiting ? (es ? 'Abriendo tu billetera Satlantis…' : 'Opening your Satlantis wallet…')
            : authorize ? (es ? 'Confirma con tu firmante Nostr para abrir tu billetera.' : 'Approve with your Nostr signer to open your wallet.')
            : (es ? 'No se pudo abrir tu billetera Satlantis.' : 'Your Satlantis wallet could not be opened.')}</p>
        {!waiting && <button className="btn btn-primary" onClick={() => open(true).catch(() => {})}>
            {authorize ? (es ? 'Autorizar' : 'Authorize wallet') : (es ? 'Reintentar' : 'Retry')}
        </button>}

    </section>;
}
