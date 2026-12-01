import { Link, Outlet, useLocation } from 'react-router-dom';
import { BookOpen, CalendarDays, Folder, Heart, MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFeatureFlags } from '../context/FeatureFlagsContext';

export default function Dashboard() {
    const { pathname } = useLocation();
    const { t } = useTranslation();
    const { flags } = useFeatureFlags();
    const tabs = [
        ['/opportunities?mine=1', 'dashboard.myOpportunities', Folder, 'projects'],
        ['/dashboard/events', 'nav.events', CalendarDays, 'events'],
        ['/dashboard/courses', 'dashboard.courses', BookOpen, 'courses'],
        ['/dashboard/following', 'dashboard.following', Heart],
        ['/messages', 'nav.messages', MessageSquare, 'messages'],
    ];
    return <main className="luma-dashboard">
        {pathname === '/dashboard' && <><h1>{t('pageTitles.dashboard')}</h1><nav className="staff-tools" aria-label={t('pageTitles.dashboard')}>
            {tabs.filter(([, , , flag]) => !flag || flags[flag] !== false).map(([to, label, Icon]) =>
                <Link key={to} to={to}><Icon size={21}/><span>{t(label)}</span></Link>)}
        </nav></>}
        {pathname !== '/dashboard' && <Link className="dashboard-return" to="/dashboard">{t('pageTitles.dashboard')}</Link>}
        <Outlet/>
    </main>;
}
