import SwipeContent from './SwipeContent';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LogIn, UserRound } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import Navbar from './Navbar';
import MembershipCheck, { isRosterOwner } from './MembershipCheck';
import MobileBottomNav from './MobileBottomNav';
import ModerationSheet from './moderation/ModerationSheet';
import '../pages/VisitorPages.css';

export default function GuestChrome({ children }) {
    const { user, logout } = useAuth();
    const { i18n } = useTranslation();
    const es = i18n.language.startsWith('es');
    const [accountOpen, setAccountOpen] = useState(false);
    const close = () => setAccountOpen(false);
    const account = user
        ? <button className="visitor-account" onClick={() => setAccountOpen(true)} aria-label={es ? 'Cuenta' : 'Account'}><UserRound size={17} />{es ? 'Cuenta' : 'Account'}</button>
        : <Link className="visitor-account" to="/login"><LogIn size={16} />{es ? 'Entrar' : 'Sign in'}</Link>;
    return <><Navbar guestActions={account} />
        <SwipeContent key={user?.id || 'guest'}>{children}</SwipeContent>
        <MobileBottomNav guestOnly onAccount={user ? () => setAccountOpen(true) : undefined} />
        {accountOpen && <ModerationSheet title={es ? 'Cuenta' : 'Account'} onClose={close}>
            {isRosterOwner(user) && <MembershipCheck user={user} es={es} organizer />}
            <MembershipCheck key={user.id} user={user} es={es} />
            <Link className="mod-button secondary" to="/settings/wallet" state={{ fromWallet: true }} onClick={close}>{es ? 'Ajustes de billetera' : 'Wallet settings'}</Link>
            <Link to="/logout" className="mod-button secondary" onClick={close}>{es ? 'Salir' : 'Sign out'}</Link>
            <Link className="mod-button secondary" to="/settings/delete-account" onClick={close}>{es ? 'Eliminar cuenta' : 'Delete account'}</Link>
        </ModerationSheet>}
    </>;
}
