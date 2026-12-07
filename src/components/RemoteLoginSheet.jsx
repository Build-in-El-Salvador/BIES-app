import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getEventHash } from 'nostr-tools/pure';
import { Loader2 } from 'lucide-react';
import QrScanner from './QrScanner';
import ModerationSheet from './moderation/ModerationSheet';
import { parseRemoteLogin, createRemoteLogin } from '../services/remoteLogin';
import { nostrSigner } from '../services/nostrSigner';
import { signerApi } from '../services/api';
import { confirmWithApple, confirmsWithApple } from '../services/appleSignIn';

export default function RemoteLoginSheet({ user, onClose }) {
    const { t, i18n } = useTranslation();
    const label = key => t('remoteLogin.' + key);
    const [step,setStep] = useState('scan');
    const [link,setLink] = useState('');
    const [pair,setPair] = useState(null);
    const [request,setRequest] = useState(null);
    const [code,setCode] = useState('');
    const [busy,setBusy] = useState(false);
    const [error,setError] = useState('');
    const active = useRef(null);
    const locked = useRef(false);
    const [codeSent,setCodeSent] = useState(false);
    const method = nostrSigner.storedMethod;
    const hosted = !!user.hostedKey && (!method || method === 'hosted');
    // An Apple account in the iOS app confirms with Apple, not an emailed code
    // (its email may be Apple's private relay). Off if the server emails one anyway.
    const [byApple,setByApple] = useState(() => hosted && confirmsWithApple(user));
    const owner = user.nostrPubkey;

    useEffect(() => () => { active.current?.close(); active.current = null; }, []);
    const read = useCallback(value => {
        setPair(value); setLink(''); setError(''); setStep('pair');
    }, []);
    function manual(event) {
        event.preventDefault();
        const value = parseRemoteLogin(link);
        if (value) read(value); else setError(label('invalid'));
    }
    async function connect() {
        if (locked.current) return;
        locked.current = true; setBusy(true); setError('');
        let session;
        try {
            session = createRemoteLogin(pair,owner,{
                onRequest(value) { setError(''); setRequest(value); setStep('review'); },
                onIdentity() { setStep(current => current === 'waiting' ? 'identified' : current); },
                onUnsupported() { setError(label('unsupported')); },
                onEnded(reason) {
                    if (active.current !== session) return;
                    active.current = null; setRequest(null); setCode('');
                    setStep(current => current === 'done' ? 'done' : reason);
                },
            });
            active.current = session;
            if (active.current !== session) return;
            setStep('waiting');
            await session.start();
        } catch (err) {
            if (session && active.current !== session) return;
            session?.close(); active.current = null;
            setError(err?.status ? err.message : label('connectError')); setStep('pair');
        } finally { locked.current = false; setBusy(false); }
    }
    async function sendCode() {
        if (!request || locked.current) return;
        const session = active.current;
        locked.current = true; setBusy(true); setError('');
        try {
            await signerApi.startRemoteLogin(getEventHash(request.template),i18n.language.startsWith('es') ? 'es' : 'en');
            if (active.current === session) setCodeSent(true);
        } catch (err) {
            if (active.current === session) setError(err.message || label('signError'));
        } finally { locked.current = false; setBusy(false); }
    }
    async function approve(event) {
        event.preventDefault();
        const session = active.current;
        if (!session || locked.current) return;
        locked.current = true; setBusy(true); setError('');
        try {
            let proof = { code };
            if (hosted && byApple) {
                const lang = i18n.language.startsWith('es') ? 'es' : 'en';
                const start = await signerApi.startRemoteLogin(getEventHash(request.template), lang, true);
                if (start.method !== 'apple') { setByApple(false); setCodeSent(true); return; }
                const apple = await confirmWithApple(start.nonce);
                // Closed Apple's sheet: still reviewing.
                if (!apple || active.current !== session) return;
                proof = { apple };
            }
            await session.approve(template => hosted ? signerApi.signRemoteLogin(template,proof) : nostrSigner.signEvent(template));
            if (active.current === session) { setRequest(null); setCode(''); setStep('done'); }
        } catch (err) {
            if (active.current === session) setError(err?.message || label('signError'));
        } finally { locked.current = false; setBusy(false); }
    }
    function close() {
        const session = active.current;
        active.current = null;
        if (request && session) session.decline().catch(() => {});
        else session?.close();
        onClose();
    }

    if (step === 'scan') return <QrScanner title={label('scan')} parse={parseRemoteLogin} onRead={read} onClose={onClose}
        scanningHint={label('aim')} unsupportedHint={label('invalid')} onEnter={() => setStep('manual')}/>;

    return <ModerationSheet avoidKeyboard title={label(step === 'review' ? 'signTitle' : 'title')} onClose={close}>
        <div className="remote-login">
            {step === 'manual' && <form onSubmit={manual}>
                <label>{label('link')}<input type="text" inputMode="url" enterKeyHint="go" autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    value={link} onChange={e=>setLink(e.target.value)} placeholder="nostrconnect://…" maxLength={8192} /></label>
                <button className="mod-button primary" disabled={!link.trim()}>{label('review')}</button>
            </form>}
            {pair && ['pair','waiting','identified','review','done'].includes(step) && <div className="remote-app">
                <strong>{pair.name || label('unnamed')}</strong>
                {pair.website && <span>{pair.website}</span>}
                {step === 'pair' && <details><summary>{label('connection')}</summary><code>{pair.client}</code>
                    {pair.relays.map(relay=><span key={relay}>{relay}</span>)}</details>}
            </div>}
            {step === 'pair' && <>
                <p>{label('pairHint')}</p>
                {hosted && <p>{label(byApple ? 'appleHint' : 'hostedHint')}</p>}
                <button className="mod-button primary" disabled={busy} onClick={connect}>{busy && <Loader2 size={16} className="mod-spin"/>}{label('connect')}</button>
            </>}
            {['waiting','identified'].includes(step) && <p role="status">{label(step)}</p>}
            {step === 'review' && request && <form onSubmit={approve}>
                <p>{label('reviewHint')}</p>
                <strong className="remote-target" dir="ltr">{request.target.method} {request.target.destination}</strong>
                {request.template.kind === 27235 && request.template.content && <details><summary>{label('challenge')}</summary><code>{request.template.content}</code></details>}
                {request.template.kind === 27236 && Object.keys(JSON.parse(request.template.content)).length > 0 &&
                    <details><summary>{label('profile')}</summary><code>{request.template.content}</code></details>}
                {request.target.payload && <small>{label('payload')} <code>{request.target.payload}</code></small>}
                {hosted && !byApple && !codeSent && <button type="button" className="mod-button secondary" onClick={sendCode} disabled={busy}>{label('sendCode')}</button>}
                {hosted && !byApple && codeSent && <label>{label('code')}<input autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
                    maxLength={6} value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,''))}/></label>}
                <div className="mod-actions">
                    <button type="button" className="mod-button secondary" onClick={close}>{label('decline')}</button>
                    <button className="mod-button primary" disabled={busy || (hosted && !byApple && (!codeSent || code.length !== 6))}>{label('approve')}</button>
                </div>
            </form>}
            {['done','expired','offline','disconnected'].includes(step) && <>
                <p role="status">{label(step)}</p>
                <button className="mod-button primary" onClick={onClose}>{t('common.close','Close')}</button>
            </>}
            {error && <p role="alert" className="mod-error">{error}</p>}
        </div>
        <style jsx>{`
            .remote-login, .remote-login form, .remote-login label { display:grid; gap:12px; }
            .remote-login p { margin:0; }
            .remote-login label { gap:6px; }
            .remote-login input { box-sizing:border-box; width:100%; min-width:0; padding:.7rem; border:1px solid var(--color-gray-300); border-radius:8px; font-size:17px; }
            .remote-app { display:grid; gap:3px; }
            .remote-app strong { font-size:1.15rem; }
            .remote-app span, .remote-app code { display:block; color:var(--color-gray-600); overflow-wrap:anywhere; }
            .remote-app details { margin-top:4px; font-size:0.94rem; }
            .remote-target, .remote-login code { overflow-wrap:anywhere; }
        `}</style>
    </ModerationSheet>;
}
