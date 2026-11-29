import { useState, useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { authApi } from '../services/api';
import { useTranslation } from 'react-i18next';

export default function MembershipConnect() {
    const { t } = useTranslation();
    const { user, setLinkingMembership } = useAuth();
    const location = useLocation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const query = new URLSearchParams(location.search);
    const id = query.get('id');
    const site = query.get('site');
    const allowedSite = ['https://buildinelsalvador.com', 'https://www.buildinelsalvador.com'].includes(site)
        || (import.meta.env.DEV && site === 'http://localhost:8788');
    // Account consent needs the app terms. The member can set up their public profile on their next app visit.
    useEffect(() => {
        if (!allowedSite) return;
        setLinkingMembership(true);
        return () => setLinkingMembership(false);
    }, [allowedSite, setLinkingMembership]);
    const valid = allowedSite && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    const nostrPair = valid && query.get('method') === 'nostr';
    // Old website tabs may still open this route. Finish on the pairing document.
    useEffect(() => {
        if (nostrPair) window.location.replace('/membership-pair.html?' + new URLSearchParams({ id, site }));
    }, [id,site,nostrPair]);
    if (nostrPair) return <p role="status">Opening Nostr sign-in…</p>;
    if (!valid) {
        return <p className="p-10">{t('membershipConnect.openFromSite')}</p>;
    }
    if (!user) {
        return <Navigate to={query.get('method') === 'nostr' ? '/login/nostr?membership=1' : '/login'} state={{ from: location }} replace />;
    }
    async function connect() {
        setBusy(true);
        setError('');
        try {
            const { proof } = await authApi.membershipIdentity({ id, site });
            // The fragment stays in the browser. The destination is a fixed BIES callback.
            window.location.replace(site + '/membership-connected#' + proof);
        } catch {
            setError(t('membershipConnect.retry'));
            setBusy(false);
        }
    }
    return <main className="p-10">
        <h1>{t('membershipConnect.title')}</h1>
        <p>{t('membershipConnect.description')}</p>
        <p>{user.profile?.name || user.email}</p>
        <code style={{ overflowWrap: 'anywhere' }}>{user.nostrPubkey}</code>
        <p><button className="btn-login" type="button" disabled={busy} onClick={connect}>{t('membershipConnect.confirm')}</button></p>
        <p role="status">{error}</p>
    </main>;
}
