import { afterSignInPath } from '../utils/appPaths';
import { useRef, useState } from 'react';
import { generateSecretKey, nip19 } from 'nostr-tools';
import { Navigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Key, Lock, LogIn, Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import BackButton from '../components/BackButton';
import { savedKeyAvailable, getSavedKey, saveKey } from '../services/savedKey';
import { AccessEmblem, Btn, Field, PageTitle, SectionHead, STROKE } from '../design/kit';
import '../design/areas/wallet.css';

/**
 * A private BIES account (the design study's privateLogin and
 * privateBackup): a key made on this device, saved by the member, no email.
 */
export default function PrivateAccount() {
    const { t } = useTranslation();
    const { user, loginWithNsec } = useAuth();
    const { state } = useLocation();
    const [generated, setGenerated] = useState('');
    const [typed, setTyped] = useState('');
    const [saved, setSaved] = useState(false);
    const [stored, setStored] = useState(false);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const from = state?.from;
    const destination = afterSignInPath(from);
    if (user) return <Navigate to={destination} replace />;

    const create = () => {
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
        try { await action(); }
        catch { setError(t('privateAccount.failure')); }
        finally { pending.current = false; setBusy(false); }
    };
    const signIn = async (key) => {
        const result = await loginWithNsec(key, { privateAccount: true });
        if (!result.success) setError(result.error || t('privateAccount.failure'));
    };
    const restoreSaved = async () => {
        const result = await getSavedKey();
        if (result?.nsec) await signIn(result.nsec);
        else if (result) setError(t('privateAccount.noSaved'));
    };
    const alert = error && <p role="alert" className="wa-alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{error}</p>;

    return <main className="lk-page wa-page wa-auth">
        <BackButton fallback="/login" />
        {generated ? <>
            <AccessEmblem icon={Key} tone="plum" />
            <PageTitle title={t('privateAccount.backup')} lede={t('wa.private.backupLede')} />
            <div className="wa-backup-card">
                <small>{t('wa.private.yourKey')}</small>
                <details><summary>{t('wa.private.showKey')}</summary><code>{generated}</code></details>
            </div>
            {savedKeyAvailable() && <Btn block variant="secondary" icon={Key} disabled={busy || stored} onClick={() => run(async () => {
                const result = await saveKey(generated);
                if (result.saved) { setStored(true); setSaved(true); }
                else if (!result.cancelled) setError(t('privateAccount.saveFailed'));
            })}>{t(stored ? 'privateAccount.saved' : 'wa.private.saveToPasswords')}</Btn>}
            <form className="wa-auth-form" onSubmit={e => { e.preventDefault(); if (saved) run(() => signIn(generated)); }}>
                <label className="wa-key-check"><input type="checkbox" required checked={saved} onChange={e => setSaved(e.target.checked)} />{t('wa.private.kept')}</label>
                {alert}
                <Btn block type="submit" disabled={busy}>{t('wa.private.continue')}</Btn>
            </form>
        </> : <>
            <AccessEmblem icon={Lock} tone="plum" />
            <PageTitle title={t('privateAccount.title')} lede={t('wa.private.lede')} />
            <Btn block icon={Plus} disabled={busy} onClick={create}>{t('privateAccount.create')}</Btn>
            <SectionHead title={t('wa.private.returning')} />
            {savedKeyAvailable() && <Btn block variant="secondary" icon={Key} disabled={busy} onClick={() => run(restoreSaved)}>{t('savedKey.useSaved')}</Btn>}
            <form className="wa-auth-form" onSubmit={e => { e.preventDefault(); if (typed.trim()) run(() => signIn(typed.trim())); }}>
                <Field label={t('privateAccount.key')} id="bies-private-key" type="password" autoComplete="current-password" autoCapitalize="none"
                    spellCheck={false} value={typed} onChange={e => setTyped(e.target.value)} />
                {alert}
                <Btn block variant="secondary" type="submit" icon={LogIn} disabled={busy}>{t('wa.signIn')}</Btn>
            </form>
        </>}
    </main>;
}
