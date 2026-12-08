import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Award, Bot, Calendar, ClipboardList, Contact, Flag, GraduationCap, Lightbulb, MessageSquare, Sliders, Users } from 'lucide-react';
import { adminApi } from '../../services/api';
import { COURSES_ENABLED } from '../../config/featureFlags';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { PageTitle, QuickGrid, Row, SectionHead } from '../../design/kit';

/**
 * Staff, as the design study has it: three numbers, the review queue, the
 * administration tiles and more tools. A page whose feature is off isn't
 * offered (AdminDashboard says it isn't there either).
 */
export default function AdminOverview() {
    const { t } = useTranslation();
    const { flags } = useFeatureFlags();
    const on = (flag) => flags[flag] !== false;
    const [counts, setCounts] = useState({});
    useEffect(() => {
        let active = true;
        const load = (key, request, count) => request.then((r) => {
            const value = count(r);
            if (active && Number.isSafeInteger(value)) setCounts((prev) => ({ ...prev, [key]: value }));
        }).catch(() => {});
        load('members', adminApi.users({ limit: 1 }), (r) => r.pagination?.total);
        load('reports', adminApi.reports({ status: 'OPEN', limit: 1 }), (r) => r.open ?? r.total);
        load('buildy', adminApi.buildyJobs(), (r) => r.jobs?.length);
        return () => { active = false; };
    }, []);

    const stats = [
        ['reports', 'lks.home.openReports', '/admin/reports'],
        ['members', 'lks.home.members', '/admin/users'],
        ['buildy', 'lks.home.buildyJobs', '/admin/buildy/jobs'],
    ];
    const tiles = [
        { key: 'users', label: t('lks.pages.users'), icon: Users, tone: 'rose', to: '/admin/users' },
        ...(on('events') ? [{ key: 'events', label: t('lks.pages.events'), icon: Calendar, tone: 'rose', to: '/admin/events' }] : []),
        { key: 'buildy', label: t('lks.pages.buildy'), icon: Bot, tone: 'rose', to: '/admin/buildy' },
        { key: 'crm', label: t('lks.pages.crm'), icon: Contact, tone: 'rose', to: '/admin/crm' },
        { key: 'audit', label: t('lks.pages.audit'), icon: ClipboardList, tone: 'rose', to: '/admin/audit-log' },
        { key: 'features', label: t('lks.pages.features'), icon: Sliders, tone: 'rose', to: '/admin/features' },
    ];
    const more = [
        on('projects') && ['projects', Lightbulb],
        on('points') && ['points', Award],
        on('feedback') && ['feedback', MessageSquare],
        COURSES_ENABLED && on('courses') && ['courses', GraduationCap],
    ].filter(Boolean);

    return <>
        <PageTitle title={t('lk.sections.staff')} lede={t('lks.home.lede')} />
        <div className="lks-stats">
            {stats.map(([key, label, to]) => <Link key={key} className="lks-stat" to={to}>
                <strong>{counts[key] ?? '–'}</strong>{t(label)}
            </Link>)}
        </div>
        <SectionHead title={t('lks.home.queues')} />
        <div className="lk-list lks-links">
            <Row icon={Flag} tone="rose" title={t('lks.pages.reports')} to="/admin/reports" />
        </div>
        <SectionHead title={t('lks.home.administration')} />
        <QuickGrid items={tiles} />
        {more.length > 0 && <>
            <SectionHead title={t('lks.home.more')} />
            <div className="lk-list lks-links">
                {more.map(([page, icon]) => <Row key={page} icon={icon} tone="rose" title={t('lks.pages.' + page)} to={'/admin/' + page} />)}
            </div>
        </>}
    </>;
}
