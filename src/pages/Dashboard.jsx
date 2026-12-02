import { Outlet } from 'react-router-dom';

/**
 * The dashboard's pages (Overview, My courses, Following activity,
 * Analytics, the course builder…). Each page has its own title; the app bar
 * says "Dashboard" and its back key leads up a level.
 */
export default function Dashboard() {
    return <Outlet />;
}
