import { useTranslation } from 'react-i18next';
import { Key } from 'lucide-react';
import NostrKeys from './NostrKeys';
import { TileIcon } from '../../design/kit';

/**
 * Wallet recovery (the design study's recovery): the Satlantis wallet opens
 * with the member's Nostr key, so recovering it means holding that key. The
 * study's title, gold tile and box, over the key itself (NostrKeys).
 */
export default function WalletRecovery() {
    const { t } = useTranslation();
    return <NostrKeys back="/settings/wallet" title={t('wa.recovery.title')} intro={<>
        <div className="lk-over wa-state-tile"><TileIcon icon={Key} tone="gold" /></div>
        <div className="lk-box wa-state-box"><p>{t('wa.recovery.body')}</p></div>
    </>} />;
}
