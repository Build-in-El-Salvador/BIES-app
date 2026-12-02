import { useTranslation } from 'react-i18next';
import { RotateCcw, ShieldCheck, Wallet } from 'lucide-react';
import { useSatlantisWallet } from '../../context/SatlantisWalletContext';
import { WalletView } from '../../pages/Wallet';
import { Btn, PageTitle, TileIcon } from '../../design/kit';

/**
 * The Bitcoin tab: the member's Satlantis wallet. Until it's open, the design
 * study's state page (walletAuth): the title with a gold tile, a box saying
 * what's happening, and the one action.
 */
export function SatlantisBitcoin({ title, nav }) {
    const { t } = useTranslation();
    const { wallet, status, open } = useSatlantisWallet(true);
    if (wallet.connected) return <>
        <WalletView nwcOnly wallet={wallet} title={title}
            nav={<>{nav}{status !== 'ready' && <p className="lk-meta" role="status">{t('wa.wallet.notRefreshed')}</p>}</>} />
    </>;
    const waiting = status === 'loading';
    const authorize = status === 'authorize';
    return <>
        <PageTitle title={authorize ? t('wa.auth.title') : title} />
        <div className="lk-over"><TileIcon icon={authorize ? ShieldCheck : Wallet} tone="gold" /></div>
        {nav}
        <div className="lk-box"><p role="status">{t(waiting ? 'wa.auth.opening' : authorize ? 'wa.auth.body' : 'wa.auth.failed')}</p></div>
        {!waiting && <Btn block icon={authorize ? ShieldCheck : RotateCcw} onClick={() => open(true).catch(() => {})}>
            {t(authorize ? 'wa.auth.action' : 'wa.events.retry')}</Btn>}
    </>;
}
