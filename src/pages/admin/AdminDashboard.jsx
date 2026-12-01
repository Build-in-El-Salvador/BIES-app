import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

export default function AdminDashboard() {
    const { user } = useAuth();
    const { pathname } = useLocation();
    if (!user?.isAdmin && pathname !== '/admin/reports') return <Navigate to="/admin/reports" replace/>;
    return <main className="luma-staff"><Outlet/></main>;
}
