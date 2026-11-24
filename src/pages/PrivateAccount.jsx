import { useRef, useState } from 'react';
import { generateSecretKey, nip19 } from 'nostr-tools';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import BackButton from '../components/BackButton';
import { useInviteOnly } from '../hooks/useInviteOnly';
import { inviteStorage, rememberedInvite } from '../utils/inviteCode';
import { savedKeyAvailable, getSavedKey, saveKey } from '../services/savedKey';
import { MEMBER_TEST } from '../config/featureFlags';
import './settings/AccountFlows.css';

export default function PrivateAccount() {
    const { t } = useTranslation();
    const { user, loginWithNsec } = useAuth();
    const navigate = useNavigate();
    const { state } = useLocation();
    const inviteOnly = useInviteOnly();
    const [generated, setGenerated] = useState('');
    const [typed, setTyped] = useState('');
    const [revealed, setRevealed] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState('');
    const [needsInvite, setNeedsInvite] = useState(false);
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const from = state?.from;
    const destination = from?.pathname?.startsWith('/') && !from.pathname.startsWith('/login')
        ? from.pathname + (from.search || '') : MEMBER_TEST ? '/events' : '/home';
    if (user) return <Navigate to={destination} replace />;

    const invite = () => navigate('/invite', { state: { privateAccount: true, from } });
    const create = () => {
        if (inviteOnly && !rememberedInvite(inviteStorage())) { invite(); return; }
        const secret = generateSecretKey();
        setGenerated(nip19.nsecEncode(secret));
        secret.fill(0);
        setError('');
        setTyped('');
    };
    const run = async (action) => {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        setError('');
        setNeedsInvite(false);
        try { await action(); }
        catch { setError(t('privateAccount.failure')); }
        finally { pending.current = false; setBusy(false); }
    };
    const signIn = async (key) => {
        const result = await loginWithNsec(key, { privateAccount: true });
        if (!result.success) {
            setNeedsInvite(['invite_required', 'invite_invalid'].includes(result.reason));
            setError(result.error || t('privateAccount.failure'));
        }
    };
    const restoreSaved = async () => {
        const result = await getSavedKey();
        if (result?.nsec) await signIn(result.nsec);
        else if (result) setError(t('privateAccount.noSaved'));
    };

    return <main className="acct-page">
        <div className="back-head acct-head"><BackButton fallback="/login" /><h1 className="acct-title">{t('privateAccount.title')}</h1></div>
        <section className="acct-card">
            {generated ? <>
                <h2>{t('privateAccount.backup')}</h2>
                <p className="acct-muted">{t('privateAccount.backupBody')}</p>
                {savedKeyAvailable() && <button type="button" className="acct-button secondary" disabled={busy || saved} onClick={() => run(async () => {
                    const result = await saveKey(generated);
                    if (result.saved) setSaved(true);
                    else if (!result.cancelled) setError(t('privateAccount.saveFailed'));
                })}>{t(saved ? 'privateAccount.saved' : 'savedKey.save')}</button>}
                <button type="button" className="acct-link" aria-expanded={revealed} onClick={() => setRevealed(!revealed)}>{t(revealed ? 'privateAccount.hide' : 'privateAccount.reveal')}</button>
                {revealed && <textarea className="acct-textarea" readOnly value={generated} aria-label={t('privateAccount.key')} onFocus={e => e.target.select()} />}
                <label className="acct-check"><input type="checkbox" checked={saved} onChange={e => setSaved(e.target.checked)} />{t('privateAccount.kept')}</label>
                <button type="button" className="acct-button" disabled={busy || !saved} onClick={() => run(() => signIn(generated))}>{t('privateAccount.create')}</button>
            </> : <>
                <p className="acct-muted">{t('privateAccount.body')}</p>
                <button type="button" className="acct-button" disabled={busy || inviteOnly === null} onClick={create}>{t('privateAccount.create')}</button>
                <h2>{t('privateAccount.returning')}</h2>
                {savedKeyAvailable() && <button type="button" className="acct-button secondary" disabled={busy} onClick={() => run(restoreSaved)}>{t('savedKey.useSaved')}</button>}
                <form className="private-account-form" onSubmit={e => { e.preventDefault(); run(() => signIn(typed.trim())); }}>
                    <label htmlFor="bies-private-key">{t('privateAccount.key')}</label>
                    <input className="acct-input" id="bies-private-key" type="password" autoComplete="current-password" autoCapitalize="none" spellCheck={false} value={typed} onChange={e => setTyped(e.target.value)} />
                    <button className="acct-button secondary" disabled={busy || !typed.trim()}>{t('common.logIn')}</button>
                </form>
            </>}
            {error && <p role="alert" className="acct-error">{error}</p>}
            {needsInvite && <Link to="/invite" state={{ privateAccount: true, from }} className="acct-link">{t('invite.enterCode')}</Link>}
        </section>
    </main>;
}
