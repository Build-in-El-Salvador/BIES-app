import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import BackButton from './BackButton';
import SwipeContent from './SwipeContent';
import MobileBottomNav from './MobileBottomNav';
import '../pages/VisitorPages.css';
import '../pages/GuestLayout.css';

export default function GuestChrome({ children }) {
    const { user } = useAuth();
    const { t } = useTranslation();
    const { pathname } = useLocation();
    const events = pathname === '/' || pathname.startsWith('/events');
    const wallet = pathname === '/wallet' || pathname.startsWith('/settings/wallet');
    const root = events ? '/events' : wallet ? '/wallet' : '/account';
    const subpage = pathname !== '/' && pathname !== root;
    const parent = pathname.startsWith('/login/') ? '/login' : root;
    return <div className="guest-shell">
        <header className="guest-header"><div>
            {subpage && <BackButton fallback={parent} />}
            <strong>{t(events ? 'events.page.title' : wallet ? 'nav.wallet' : 'luma.account')}</strong>
        </div></header>
        <SwipeContent key={user?.id || 'guest'}>{children}</SwipeContent>
        <MobileBottomNav guestOnly />
    </div>;
}
