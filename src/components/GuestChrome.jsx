import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { ticketsOnly } from '../utils/storeBuild';
import BackButton from './BackButton';
import SwipeContent from './SwipeContent';
import MobileBottomNav from './MobileBottomNav';
import useMediaQuery from '../hooks/useMediaQuery';
import AppBar from '../design/AppChrome';
import '../pages/VisitorPages.css';
import '../pages/GuestLayout.css';

export default function GuestChrome({ children }) {
    const { user } = useAuth();
    const { t } = useTranslation();
    const { pathname } = useLocation();
    const events = pathname === '/' || pathname.startsWith('/events');
    const wallet = pathname === '/wallet' || pathname.startsWith('/settings/wallet');
    const root = events ? '/events' : wallet ? '/wallet' : '/account';
    // Welcome (the signed-out start) is a page of its own, with no back key.
    const subpage = pathname !== '/' && pathname !== root && pathname !== '/welcome';
    const parent = pathname.startsWith('/login/') ? '/login' : root;
    const title = t(events ? 'events.page.title' : wallet ? (ticketsOnly() ? 'lk.sections.tickets' : 'nav.wallet') : 'luma.account');
    // On a phone, the design study's app bar, without the member keys; its
    // back key presses the back button here (hidden with this header).
    const phone = useMediaQuery('(max-width: 768px)');
    return <div className="guest-shell">
        {phone && <AppBar guest crumb={title} />}
        <header className="guest-header"><div>
            {subpage && <BackButton fallback={parent} />}
            <strong>{title}</strong>
        </div></header>
        <SwipeContent key={user?.id || 'guest'}>{children}</SwipeContent>
        <MobileBottomNav guestOnly />
    </div>;
}
