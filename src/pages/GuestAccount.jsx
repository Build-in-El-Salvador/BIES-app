import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRight, LogIn, Moon, Settings, ShieldCheck, Ticket, UserRound, Users, Wallet } from 'lucide-react';
import MembershipCheck, { isRosterOwner } from '../components/MembershipCheck';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';

function Row({ to, icon: Icon, children }) {
    return <Link className="guest-row" to={to}><Icon size={20}/><span>{children}</span><ChevronRight size={17}/></Link>;
}
export default function GuestAccount({ settings = false }) {
    const { user } = useAuth();
    const { i18n, t } = useTranslation();
    const { theme, setTheme } = useTheme();
    const { flags } = useFeatureFlags();
    const es = i18n.language.startsWith('es');
    if (settings) return <main className="guest-page"><h1>{t('nav.settings')}</h1>
        <label className="guest-row"><Moon size={20}/><span>{t('luma.darkMode')}</span><input type="checkbox" role="switch" checked={theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)} onChange={e => setTheme(e.target.checked ? 'dark' : 'light')}/></label>
        {user && <><Row to="/settings/wallet" icon={Wallet}>{es ? 'Ajustes de billetera' : 'Wallet settings'}</Row><Row to="/settings/delete-account" icon={ShieldCheck}>{es ? 'Eliminar cuenta' : 'Delete account'}</Row></>}
    </main>;
    return <main className="guest-page"><h1>{t('luma.account')}</h1>
        <section className="guest-panel"><div className="guest-avatar"><UserRound size={28}/></div>
            <h2>{user ? user.profile?.name || user.displayName || (es ? 'Tu cuenta' : 'Your account') : es ? 'Cuenta de invitado' : 'Guest account'}</h2>
            <p>{user ? (es ? 'Cuenta de asistente' : 'Attendee account') : es ? 'Explora eventos públicos. Inicia sesión para guardar tus entradas.' : flags.wallet === false ? 'Browse public events. Sign in to keep your tickets.' : 'Browse public events. Sign in to open your wallet and keep your tickets.'}</p>
            {user ? <Link className="guest-primary" to="/wallet"><Ticket size={18}/>{t('nav.wallet')}</Link> : <Link className="guest-primary" to="/login"><LogIn size={18}/>{es ? 'Iniciar sesión' : 'Sign in'}</Link>}
        </section>
        {user && <>{isRosterOwner(user) && <MembershipCheck user={user} es={es} organizer/>}<MembershipCheck user={user} es={es}/></>}
        <Row to="/settings" icon={Settings}>{t('nav.settings')}</Row>
        <a className="guest-row" href="https://buildinelsalvador.com/membership" target="_blank" rel="noopener noreferrer"><Users size={20}/><span>{es ? 'Únete a BIES' : 'Join BIES'}</span><ChevronRight size={17}/></a>
        {user && <Row to="/logout" icon={LogIn}>{t('settings.logOut')}</Row>}
    </main>;
}
