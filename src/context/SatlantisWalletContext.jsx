import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { satlantisWalletApi as api } from '../services/api';
import { nostrSigner } from '../services/nostrSigner';
import { useFeatureFlags } from './FeatureFlagsContext';
import { ticketsOnly } from '../utils/storeBuild';

const WalletContext = createContext(null);
export function useSatlantisWallet(restore = false) {
    const context = useContext(WalletContext);
    const open = context?.open;
    useEffect(() => {
        if (!restore || !open) return;
        let active = true;
        const refresh = () => { if (active) open().catch(() => {}); };
        // Let the provider mount before a child that opened on a deep link.
        queueMicrotask(refresh);
        window.addEventListener('focus', refresh);
        return () => { active = false; window.removeEventListener('focus', refresh); };
    }, [restore, open]);
    return context;
}

export function SatlantisWalletProvider({ children }) {
    const { user, loading } = useAuth();
    const { flags } = useFeatureFlags();
    // The store apps have no Bitcoin wallet (Tickets only), so none opens there.
    const owner = !loading && flags.wallet !== false && !ticketsOnly() && user?.termsAccepted !== false ? user?.nostrPubkey : null;
    return <AccountWallet key={owner || 'visitor'} owner={owner}>{children}</AccountWallet>;
}

function AccountWallet({ owner, children }) {
    const [wallet, setWallet] = useState(null);
    const [status, setStatus] = useState('loading');
    const mounted = useRef(false);
    const opening = useRef(null);

    const open = useCallback((interactive = false) => {
        if (!owner || !mounted.current) return Promise.reject(new Error('Sign in to open Wallet.'));
        if (opening.current) return opening.current;
        const task = async () => {
            try {
                let data;
                try { data = await api.open(owner); }
                catch (err) {
                    if (err.status !== 428 || !mounted.current) throw err;
                    if (!interactive && (!nostrSigner.canSignSilently || nostrSigner.mode !== 'nsec')) {
                        setStatus('authorize');
                        throw err;
                    }
                    const proof = await nostrSigner.signEvent({ kind: 27236, created_at: Math.floor(Date.now() / 1000),
                        tags: [['auth', 'satlantis']], content: '{}' });
                    if (!mounted.current || proof.pubkey !== owner) throw new Error('Wallet account changed.');
                    data = await api.open(owner, proof);
                }
                if (!mounted.current) throw new Error('Wallet account changed.');
                setWallet(data);
                setStatus('ready');
                return data;
            } catch (err) {
                if (mounted.current) {
                    if (err.status !== 428 || interactive) setStatus('error');
                }
                throw err;
            } finally { opening.current = null; }
        };
        opening.current = task();
        return opening.current;
    }, [owner]);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    const listTransactions = useCallback(async () => {
        try { return await api.history(owner); }
        catch (err) {
            if (err.status !== 428) throw err;
            await open();
            return api.history(owner);
        }
    }, [owner, open]);

    const refreshBalance = useCallback(() => open().catch(() => {}), [open]);
    const makeInvoice = useCallback(async (amount, memo) => {
        await open(true);
        return api.receive(owner, amount, memo);
    }, [open, owner]);
    const payInvoice = useCallback(async invoice => {
        await open(true);
        try { await api.pay(owner, invoice); }
        catch (err) {
            if (!err.status || err.status >= 500) err.code = 'TIMEOUT';
            throw err;
        }
        await refreshBalance();
    }, [open, owner, refreshBalance]);

    const value = useMemo(() => ({ status, open, wallet: {
        connected: !!wallet, walletType: 'satlantis', balance: wallet ? wallet.balance * 1000 : null,
        balanceUsd: wallet?.balanceUsd ?? null,
        refreshBalance, makeInvoice, payInvoice, listTransactions,
        receiveCapabilities: { lightningAddress: wallet?.lightningAddress, canMakeInvoice: true, canListTransactions: true },
    } }), [status, open, wallet, refreshBalance, makeInvoice, payInvoice, listTransactions]);
    return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}
