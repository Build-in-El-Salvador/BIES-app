// This document has its own entry point. App navigation never mounts during pairing.
import './polyfills.js';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { authApi } from './services/api';
import { membershipPairRequest } from './utils/membershipPair';
import NostrConnectQR from './components/NostrConnectQR';
import SignerToast from './components/SignerToast';
import './index.css';
import './membership-pair.css';

const Login = lazy(() => import('./pages/Login'));
const AmberCallback = lazy(() => import('./pages/AmberCallback'));
const request = membershipPairRequest();
const embedded = window.parent !== window;
const amberReturn = new URLSearchParams(location.search).has('op');

function Pair() {
    const { user, loading, loginWithNostr } = useAuth();
    const [selected, select] = useState(null);
    const [switching, setSwitching] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [retry, setRetry] = useState(0);
    const [handedOff, setHandedOff] = useState(false);
    const windowChannel = useRef(null);
    const [extension, setExtension] = useState(!!window.nostr);
    useEffect(() => {
        if (embedded) window.parent.postMessage({type:'bies-pair-ready',id:request.id}, request.site);
        const check = setInterval(() => setExtension(!!window.nostr), 250);
        const stop = setTimeout(() => clearInterval(check), 3000);
        return () => { clearTimeout(stop); clearInterval(check); };
    }, []);
    useEffect(() => {
        if (embedded || !('BroadcastChannel' in window)) return;
        const channel = new BroadcastChannel('bies-pair-window-' + request.id);
        windowChannel.current = channel;
        channel.onmessage = event => {
            if (event.data === 'returning') { setHandedOff(true); window.close(); }
        };
        return () => { windowChannel.current = null; channel.close(); };
    }, []);
    useEffect(() => {
        if (!selected || user?.nostrPubkey !== selected || user.termsAccepted !== true) return;
        let active = true;
        let resend;
        async function finish() {
            try {
                const { proof } = await authApi.membershipIdentity(request);
                if (!active) return;
                const claims = JSON.parse(atob(proof.split('.')[0].replace(/-/g,'+').replace(/_/g,'/')));
                if (claims.pubkey !== selected || claims.site !== request.site || claims.id !== request.id) throw Error();
                if (embedded) {
                    const send = () => window.parent.postMessage({type:'bies-pair-complete',id:request.id,proof}, request.site);
                    send();
                    resend = setInterval(send, 1000);
                } else {
                    windowChannel.current?.postMessage('returning');
                    location.replace(request.site + '/membership-connected#' + proof);
                }
            } catch {
                if (active) setError('Your account could not be linked. Please try again.');
            }
        }
        finish();
        return () => { active = false; clearInterval(resend); };
    }, [selected,user?.nostrPubkey,user?.termsAccepted,retry]);

    function paired(account) {
        setError('');
        if (account?.nostrPubkey) select(account.nostrPubkey);
    }
    async function signWithExtension() {
        setBusy(true); setError('');
        try {
            const result = await loginWithNostr();
            if (result.success) paired(result.user);
            else setError(result.error || 'The signer did not approve. You can try again.');
        } finally { setBusy(false); }
    }
    if (handedOff) return <p className="pair-body" role="status">Return to your open membership application.</p>;
    if (selected) return <main className="pair-body" role="status">
        <p>{error || (user?.termsAccepted === false ? 'Review the BIES app terms to finish linking.' : 'Linking your account…')}</p>
        {error && <button onClick={() => { setError(''); setRetry(n => n+1); }}>Try again</button>}
    </main>;
    if (loading) return <p className="pair-body" role="status">Checking your BIES sign-in…</p>;
    if (amberReturn) return <AmberCallback onPaired={paired} />;
    if (user && !switching) return <main className="pair-body">
        <p>Link this account to your membership application?</p>
        <strong>{user.profile?.name || user.email}</strong>
        <code>{user.nostrPubkey}</code>
        <button onClick={() => paired(user)}>Link this account</button>
        <button className="pair-secondary" onClick={() => setSwitching(true)}>Use another signer</button>
    </main>;
    if (!embedded) return <Login nostr onPaired={paired} />;
    return <main className="pair-body">
        {extension && <button disabled={busy} onClick={signWithExtension}>Use browser signer</button>}
        {error && <p role="status">{error}</p>}
        <NostrConnectQR membershipPair onSuccess={result => paired(result.user)} onError={setError} />
    </main>;
}

const root = createRoot(document.getElementById('root'));
root.render(request ? <MemoryRouter><AuthProvider membershipPair>
    <Suspense fallback={<p className="pair-body" role="status">Opening sign-in options…</p>}><Pair /></Suspense>
    <SignerToast />
</AuthProvider></MemoryRouter> : <p>Start account linking from your BIES membership application.</p>);
