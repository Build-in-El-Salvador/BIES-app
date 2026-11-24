import { useEffect, useRef, useState } from 'react';
import { membershipApi } from '../services/api';
import { nostrSigner } from '../services/nostrSigner';

export const isRosterOwner = user => user?.email?.toLowerCase() === 'admin@buildinelsalvador.com' ||
    user?.nostrPubkey === '17fb34867c73b6319d9eb4e2bc9492d42754a7373fe110e23b7478fc4d3f91ec';

export default function MembershipCheck({ user, es, organizer = false }) {
    const [opened, setOpened] = useState(false);
    const [challenge, setChallenge] = useState('');
    const [code, setCode] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const [status, setStatus] = useState(null);
    useEffect(() => {
        let active = true;
        if (!organizer || !opened) return;
        const check = () => membershipApi.organizerStatus().then(data => { if (active) setStatus(data); }).catch(() => {});
        check();
        const timer = setInterval(check, 60_000);
        return () => { active = false; clearInterval(timer); };
    }, [organizer, opened]);
    const run = async (e) => {
        e.preventDefault();
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        setMessage('');
        try {
            if (user.hostedKey && !challenge) {
                const result = await membershipApi.startEmail(organizer);
                setChallenge(result.challenge);
                return;
            }
            const result = user.hostedKey ? await membershipApi.verifyEmail(challenge, code, organizer) :
                await membershipApi.verifyKey(await nostrSigner.signEvent({
                    kind: 27236, created_at: Math.floor(Date.now() / 1000), tags: [['auth', 'satlantis']], content: '{}',
                }), organizer);
            setChallenge(''); setCode('');
            if (organizer) { setStatus(result); return; }
            setMessage(result.paid ? (es ? 'Membresía verificada.' : 'Membership verified.') :
                (es ? 'Esta cuenta no tiene una membresía Builder o Pioneer activa. Puedes seguir usando Eventos y Billetera.' :
                    'This account has no active Builder or Pioneer membership. You can still use Events and Wallet.'));
            window.dispatchEvent(new Event('bies:membership-checked'));
        } catch (err) {
            const reason = err.data?.reason || err.reason;
            setMessage(reason === 'invalid_code' ? (es ? 'Revisa el código o solicita uno nuevo.' : 'Check the code or request a new one.') :
                reason === 'wrong_organizer' ? (es ? 'Satlantis abrió otra cuenta. Usa la cuenta propietaria de Build In El Salvador.' : 'Satlantis opened a different account. Use the Build In El Salvador owner account.') :
                reason === 'already_linked' ? (es ? 'Esta membresía ya está vinculada a otra cuenta.' : 'This membership is already linked to another account.') :
                    (es ? 'No se pudo consultar Satlantis. Inténtalo de nuevo.' : 'Could not verify membership with Satlantis. Please try again.'));
        } finally { pending.current = false; setBusy(false); }
    };
    if (!opened) return <button type="button" className="mod-button secondary" onClick={() => setOpened(true)}>
        {organizer ? (es ? 'Sincronizar membresías de Satlantis' : 'Satlantis roster sync') : (es ? 'Verificar membresía de BIES' : 'Check BIES membership')}</button>;
    if (organizer && status?.automatic) return <p role="status">{es ? 'BIES actualiza las membresías automáticamente cada minuto. Puedes cerrar sesión.' :
        'BIES checks memberships automatically every minute. You can sign out.'}</p>;
    if (organizer && status?.connected) return <div><p role="status">{es ? 'La sincronización está activa.' : 'Roster sync is active.'}</p>
        <button type="button" className="mod-button secondary" disabled={busy} onClick={async () => {
            setBusy(true);
            try { setStatus(await membershipApi.disconnect()); }
            catch { setMessage(es ? 'No se pudo desconectar.' : 'Could not disconnect.'); }
            finally { setBusy(false); }
        }}>{es ? 'Desconectar' : 'Disconnect'}</button>{message && <p role="alert">{message}</p>}</div>;
    return <form className="visitor-pass-form" onSubmit={run}>
        {organizer && <p>{es ? 'Conecta la cuenta propietaria de Build In El Salvador. El servidor de pruebas usará su sesión de organizador para leer las membresías durante un máximo de 24 horas. Puedes desconectarla aquí.' :
            'Connect the Build In El Salvador owner account. The testing server will use its organizer session to read memberships for up to 24 hours. You can disconnect here.'}</p>}
        <p>{user.hostedKey ? (es ? 'Satlantis enviará un código a ' : 'Satlantis will send a code to ') + user.email :
            (es ? 'Usa tu clave de Nostr para verificar tu membresía de BIES en Satlantis.' : 'Use your Nostr key to check your BIES membership on Satlantis.')}</p>
        {challenge && <label>{es ? 'Código de Satlantis' : 'Satlantis code'}
            <input required autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{4,8}" maxLength={8}
                value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} /></label>}
        <button className="mod-button secondary" disabled={busy}>{user.hostedKey && !challenge ?
            (es ? 'Enviar código' : 'Send code') : organizer ? (es ? 'Conectar cuenta propietaria' : 'Connect owner account') : (es ? 'Verificar membresía' : 'Verify membership')}</button>
        {challenge && <button type="button" className="mod-button secondary" disabled={busy} onClick={() => { setChallenge(''); setCode(''); setMessage(''); }}>
            {es ? 'Solicitar otro código' : 'Request a new code'}</button>}
        {message && <p role="status">{message}</p>}
    </form>;
}
