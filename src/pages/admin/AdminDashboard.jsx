import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import NotFound from '../NotFound';
import '../../design/areas/staff.css';

// The staff pages that belong to a feature: while it's off, the page isn't
// there (as a member page whose feature is off), and nothing links to it.
export const STAFF_FEATURES = { points: 'points', courses: 'courses', projects: 'projects', events: 'events', feedback: 'feedback' };

// Staff pages on the design kit; the rest keep the older staff styles until rebuilt.
const KIT_PAGES = new Set(['', 'users', 'reports', 'feedback', 'audit-log', 'courses', 'projects', 'points', 'features', 'buildy']);

export default function AdminDashboard() {
    const { user } = useAuth();
    const { pathname } = useLocation();
    const { flags, ready } = useFeatureFlags();
    if (!user?.isAdmin && pathname !== '/admin/reports') return <Navigate to="/admin/reports" replace/>;
    const page = pathname.split('/')[2] || '';
    const flag = STAFF_FEATURES[page];
    if (flag && !ready) return null;
    if (flag && flags[flag] === false) return <NotFound />;
    return <main className={KIT_PAGES.has(page) ? 'lk-page lks-page' : 'luma-staff'}><Outlet/></main>;
}
