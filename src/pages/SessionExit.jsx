import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Calendar, CheckCircle, LogIn, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useUserMode } from '../context/UserModeContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import useMediaQuery from '../hooks/useMediaQuery';
import Avatar from '../components/Avatar';
import InitialAvatar from '../components/InitialAvatar';
import { BottomMist, TopMist } from '../design/AppChrome';
import { AccessEmblem, Btn, PageTitle } from '../design/kit';
import { ticketsOnly } from '../utils/storeBuild';
import '../design/areas/wallet.css';

/**
 * /logout (the design study's logout): "Log out of BIES?" with the account
 * it's about, then "You're logged out" with the ways back in. Outside the
 * app's shells, so it draws the study's bar (crumb only) and mists itself,
 * with no dock.
 */
export default function SessionExit() {
    const { user, logout, loading } = useAuth();
    const { clearMode } = useUserMode();
    const { flags } = useFeatureFlags();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const phone = useMediaQuery('(max-width: 768px)');
    if (loading) return null;
    const name = user?.profile?.name || user?.displayName || user?.email || '';
    const stay = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate(user?.communityAccess ? '/settings' : '/account', { replace: true }));
    return <div className="wa-session">
        {phone && <>
            <header className="lk-appbar-wrap"><div className="lk-appbar">
                <div className="lk-head-left" /><span className="lk-crumb">{t('luma.account')}</span><div className="lk-app-actions" />
            </div></header>
            <TopMist /><BottomMist />
        </>}
        <main className="lk-page wa-page">
            {user ? <>
                <AccessEmblem icon={LogOut} tone="gold" />
                <PageTitle title={t('wa.logout.title')} lede={t(ticketsOnly() || flags.wallet === false ? 'wa.logout.ledeTickets' : 'wa.logout.lede')} />
                <div className="wa-auth-request">
                    <span className="lk-avatar"><Avatar src={user.profile?.avatar} size={38} fallback={<InitialAvatar name={name} />} /></span>
                    <div><strong>{name}</strong><small>{t(user.communityAccess ? 'wa.logout.biesAccount' : 'wa.account.attendee')}</small></div>
                </div>
                <Btn block icon={LogOut} onClick={() => { logout(); clearMode(); }}>{t('settings.logOut')}</Btn>
                <Btn block variant="secondary" onClick={stay}>{t('wa.logout.stay')}</Btn>
            </> : <>
                <AccessEmblem icon={CheckCircle} tone="leaf" />
                <PageTitle title={t('wa.logout.done')} lede={t(flags.events === false ? 'wa.logout.doneLedeNoEvents' : 'wa.logout.doneLede')} />
                {flags.events !== false && <Btn block icon={Calendar} to="/events" replace>{t('wa.tickets.browse')}</Btn>}
                <Btn block icon={LogIn} to="/login" replace>{t('wa.signIn')}</Btn>
            </>}
        </main>
    </div>;
}
