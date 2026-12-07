import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BadgeCheck, Mail, RotateCcw } from 'lucide-react';
import { membershipApi } from '../services/api';
import { nostrSigner } from '../services/nostrSigner';
import { Btn, Field } from '../design/kit';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { membershipLinks, ticketsOnly } from '../utils/storeBuild';

export const isRosterOwner = user => user?.email?.toLowerCase() === 'admin@buildinelsalvador.com' ||
    user?.nostrPubkey === '17fb34867c73b6319d9eb4e2bc9492d42754a7373fe110e23b7478fc4d3f91ec';

/**
 * Check a BIES membership with Satlantis: an emailed Satlantis code (email
 * accounts) or a signature (Nostr accounts). `organizer`: the roster owner
 * connects the community's member list. `open`: start with the form shown.
 */
export default function MembershipCheck({ user, organizer = false, open = false, onResult }) {
    const { flags } = useFeatureFlags();
    const { t } = useTranslation();
    const [opened, setOpened] = useState(open);
    const [challenge, setChallenge] = useState('');
    const [code, setCode] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const [status, setStatus] = useState(null);
    // The store apps don't name the seller or its plans (utils/storeBuild.js).
    const app = !membershipLinks();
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
            // What a non-member can still open, naming only features that are on (F-27).
            const stillOpen = [flags.events !== false && t('lk.sections.events'),
                flags.wallet !== false && t(ticketsOnly() ? 'lk.sections.tickets' : 'lk.sections.wallet')].filter(Boolean);
            setMessage(result.paid ? t('wa.check.verified')
                : stillOpen.length ? t(app ? 'st.access.notPaidOpenApp' : 'st.access.notPaidOpen', { pages: stillOpen.join(t('st.access.and')) })
                    : t(app ? 'st.access.notPaidApp' : 'st.access.notPaid'));
            onResult?.(result);
            window.dispatchEvent(new Event('bies:membership-checked'));
        } catch (err) {
            const reason = err.data?.reason || err.reason;
            setMessage(t(reason === 'invalid_code' ? 'wa.check.badCode' : reason === 'wrong_organizer' ? 'wa.check.wrongOrganizer'
                : reason === 'already_linked' ? 'wa.check.alreadyLinked' : app ? 'wa.check.failedApp' : 'wa.check.failed'));
        } finally { pending.current = false; setBusy(false); }
    };
    if (!opened) return <Btn block variant={organizer ? 'secondary' : 'primary'} icon={BadgeCheck} onClick={() => setOpened(true)}>
        {t(organizer ? 'wa.check.rosterSync' : 'wa.account.check')}</Btn>;
    if (organizer && status?.automatic) return <p className="lk-meta" role="status">{t('wa.check.automatic')}</p>;
    if (organizer && status?.connected) return <div><p className="lk-meta" role="status">{t('wa.check.syncActive')}</p>
        <Btn block variant="secondary" disabled={busy} onClick={async () => {
            setBusy(true);
            try { setStatus(await membershipApi.disconnect()); }
            catch { setMessage(t('wa.check.disconnectFailed')); }
            finally { setBusy(false); }
        }}>{t('wa.check.disconnect')}</Btn>{message && <p className="wa-alert" role="alert">{message}</p>}</div>;
    return <form className="wa-check" onSubmit={run}>
        {organizer && <p className="lk-meta">{t('wa.check.organizerBody')}</p>}
        <p className="lk-meta">{user.hostedKey ? t(app ? 'wa.check.emailBodyApp' : 'wa.check.emailBody', { email: user.email })
            : t(app ? 'wa.check.keyBodyApp' : 'wa.check.keyBody')}</p>
        {challenge && <Field label={t(app ? 'wa.check.codeApp' : 'wa.check.code')} required autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{4,8}" maxLength={8}
            className="wa-code" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} />}
        <Btn block type="submit" icon={user.hostedKey && !challenge ? Mail : BadgeCheck} disabled={busy}>
            {t(user.hostedKey && !challenge ? 'wa.check.sendCode' : organizer ? 'wa.check.connectOwner' : 'wa.check.verify')}</Btn>
        {challenge && <Btn block variant="secondary" icon={RotateCcw} disabled={busy} onClick={() => { setChallenge(''); setCode(''); setMessage(''); }}>
            {t('wa.check.newCode')}</Btn>}
        {message && <p className="lk-meta" role="status">{message}</p>}
    </form>;
}
