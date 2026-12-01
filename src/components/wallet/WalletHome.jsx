import { useCallback, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    AlertCircle, ArrowDownLeft, ArrowUpRight, Link as LinkIcon, Loader2, Receipt, RotateCcw, ScanLine, Settings, Unplug,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import BackButton from '../BackButton';
import { Btn, Empty, PageTitle, Row, SectionHead, STROKE, Tag, TileIcon } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import WalletConnect from '../WalletConnect';
import ReceiveModal from './ReceiveModal';
import ScanPayment from './ScanPayment';
import SendModal from './SendModal';
import '../../design/areas/wallet.css';

const sats = (value, lang) => Number(value || 0).toLocaleString(lang?.startsWith('es') ? 'es-SV' : 'en-US');

/**
 * The member app's wallet, as the design study draws it: the balance card,
 * Send / Receive / Scan, the activity, and wallet settings. Send, Receive and
 * Scan open as pages of their own (?pay=send|receive|scan), so back works.
 * On /settings/wallet/connected it's the connected NWC wallet.
 *
 * Presentation only: every payment goes through the wallet object and the
 * modals' own logic, as before.
 */
export default function WalletHome(props) {
    // On its own route (connected wallet), the page is this; in /wallet, AttendeeWallet's.
    const connection = useLocation().pathname.startsWith('/settings/wallet/connected');
    return connection ? <div className="lk-page wa-page"><BackButton fallback="/settings/wallet" /><Home {...props} connection /></div> : <Home {...props} />;
}

function Home({ wallet, title, nav, restoring, usdLabel, caps, showReceive, personalOnly,
    tx, sessionExpired, onPaid, onDisconnect, connection = false }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const { user } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();
    const [params] = useSearchParams();
    const pay = params.get('pay');
    const { connected, balance, walletType } = wallet;
    const [receipt, setReceipt] = useState(null);
    const [confirmDisconnect, setConfirmDisconnect] = useState(false);

    const open = (step, state) => {
        const next = new URLSearchParams(params);
        next.set('pay', step);
        navigate({ search: '?' + next }, state ? { state } : undefined);
    };
    const leave = useCallback(() => {
        const next = new URLSearchParams(params);
        next.delete('pay');
        if (window.history.state?.idx > 0) navigate(-1);
        else navigate({ search: next.toString() ? '?' + next : '' }, { replace: true });
    }, [navigate, params]);
    const read = useCallback((destination) => {
        const next = new URLSearchParams(params);
        next.set('pay', 'send');
        navigate({ search: '?' + next }, { replace: true, state: { scanned: destination } });
    }, [navigate, params]);
    const enter = useCallback(() => read(''), [read]);
    const contactsOwner = walletType === 'satlantis' && user?.communityAccess ? user.nostrPubkey : undefined;
    const pageTitle = connection ? t('wa.connected.title') : title;

    if (restoring) return <><PageTitle title={pageTitle} />{nav}
        <p className="lk-meta" role="status"><Loader2 className="wa-spin" strokeWidth={STROKE} aria-hidden="true" />{t('common.loading')}</p></>;

    // Connected wallet, before a link is stored: the connect form.
    if (!connected) return <>
        <PageTitle title={pageTitle} />
        <div className="lk-over"><TileIcon icon={LinkIcon} tone="gold" /></div>
        <div className="lk-box"><p>{t('wa.connected.connectBody')}</p></div>
        <div className="wa-connect"><WalletConnect nwcOnly personalOnly={personalOnly} /></div>
    </>;

    if (pay === 'send') return <SendModal page open wallet={wallet} initialInput={location.state?.scanned || ''}
        contactsOwner={contactsOwner} onClose={leave} onPaid={onPaid} />;
    if (pay === 'receive' && showReceive) return <ReceiveModal page open wallet={wallet} onClose={leave} onPaid={onPaid} />;
    if (pay === 'scan') return <ScanPayment page onClose={leave} onRead={read} onEnter={enter} />;

    const figure = balance != null ? sats(Math.floor(balance / 1000), lang) : '—';
    const source = walletType === 'satlantis' ? t('wa.wallet.satlantis') : walletType === 'coinos' ? t('wa.wallet.coinos') : t('wa.wallet.nwc');
    const when = (iso) => {
        const d = new Date(iso);
        return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat(lang?.startsWith('es') ? 'es-SV' : 'en-US', { month: 'short', day: 'numeric' }).format(d);
    };
    const status = (item) => ['pending', 'failed', 'cancelled'].includes(item.status) ? t('wa.wallet.status_' + item.status) : '';
    const label = (item) => item.memo || t(item.type === 'incoming' ? 'wa.wallet.received' : 'wa.wallet.sent');

    return <>
        <PageTitle title={pageTitle} />
        {connection && <>
            <div className="lk-over"><TileIcon icon={LinkIcon} tone="gold" /></div>
            <div className="lk-box"><p>{t('wa.connected.body')}</p><Tag tone="good">{t('wa.connected.active')}</Tag></div>
        </>}
        {nav}
        {sessionExpired && <p className="wa-alert" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{t('wa.wallet.expired')}</p>}
        <div className="wa-balance">
            <span className="lk-over">{t('wa.wallet.balance')}</span>
            <p data-testid="wallet-balance"><strong>{figure}</strong> sats</p>
            <small>{walletType === 'satlantis' ? [source, usdLabel].join(' · ') : source}</small>
        </div>
        <div className="lk-actions">
            <Btn icon={ArrowUpRight} onClick={() => open('send')} data-testid="wallet-send-btn">{t('wa.wallet.send')}</Btn>
            {showReceive && <Btn variant="secondary" icon={ArrowDownLeft} onClick={() => open('receive')} data-testid="wallet-receive-btn">{t('wa.wallet.receive')}</Btn>}
            <Btn variant="secondary" icon={ScanLine} onClick={() => open('scan')} data-testid="wallet-scan-btn">{t('wa.wallet.scan')}</Btn>
        </div>
        {tx.visible && <>
            <SectionHead title={t('wa.wallet.activity')} />
            {tx.status === 'error' && <p className="wa-alert" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{t('wa.wallet.txFailed')}
                <button type="button" className="lk-textlink" onClick={tx.retry}><RotateCcw strokeWidth={STROKE} aria-hidden="true" />{t('wa.events.retry')}</button></p>}
            {tx.status === 'loading' && <p className="lk-meta" role="status">{t('common.loading')}</p>}
            {tx.status === 'ready' && !tx.items.length && <Empty icon={Receipt} title={t('wa.wallet.noPayments')}>{t('wa.wallet.noPaymentsBody')}</Empty>}
            {tx.status === 'ready' && tx.items.length > 0 && <div className="lk-list" data-testid="wallet-tx-list">
                {tx.items.map((item, i) => {
                    const incoming = item.type === 'incoming';
                    return <Row key={item.hash || `${item.createdAt}-${i}`} icon={incoming ? ArrowDownLeft : ArrowUpRight} tone={incoming ? 'leaf' : 'rose'}
                        title={label(item)} meta={[status(item) || t(incoming ? 'wa.wallet.received' : 'wa.wallet.sent'), when(item.createdAt)].filter(Boolean).join(' · ')}
                        end={<Tag tone={incoming ? 'good' : undefined}>{(incoming ? '+' : '−') + sats(item.amountSats, lang)} sats</Tag>}
                        onClick={() => setReceipt(item)} data-testid="wallet-tx-item" />;
                })}
            </div>}
        </>}
        <div className="lk-list">
            {connection
                ? onDisconnect && <Row icon={Unplug} tone="rose" title={t('wa.connected.disconnect')} onClick={() => setConfirmDisconnect(true)} />
                : <Row icon={Settings} tone="gold" title={t('wa.walletSettings.title')} to="/settings/wallet" state={{ fromWallet: true }} />}
        </div>
        {receipt && <BottomSheet title={label(receipt)} onClose={() => setReceipt(null)}>
            <div className="wa-balance wa-receipt">
                <span className="lk-over">{t(receipt.type === 'incoming' ? 'wa.wallet.received' : 'wa.wallet.sent')}</span>
                <p><strong>{(receipt.type === 'incoming' ? '+' : '−') + sats(receipt.amountSats, lang)}</strong> sats</p>
                <small>{[status(receipt), receipt.createdAt && new Date(receipt.createdAt).toLocaleString(lang)].filter(Boolean).join(' · ')}</small>
            </div>
            <Btn block variant="secondary" onClick={() => setReceipt(null)}>{t('lk.close')}</Btn>
        </BottomSheet>}
        {confirmDisconnect && <BottomSheet title={t('wa.connected.disconnectTitle')} onClose={() => setConfirmDisconnect(false)}>
            <p className="wa-sheet-text">{t('wa.connected.disconnectBody')}</p>
            <Btn block variant="danger" icon={Unplug} onClick={() => { setConfirmDisconnect(false); onDisconnect(); }}>{t('wa.connected.disconnect')}</Btn>
            <Btn block variant="secondary" onClick={() => setConfirmDisconnect(false)}>{t('common.cancel')}</Btn>
        </BottomSheet>}
    </>;
}
