import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3, Bookmark, Library, Mail, Settings, UserCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { MEMBER_TEST } from '../config/featureFlags';
import { coursesApi, eventsApi, profilesApi } from '../services/api';
import { getAssetUrl } from '../utils/assets';
import { dateLocale, dayLabel } from '../components/community/chatFormat';
import { ArtCard, PageTitle, QuickGrid, SectionHead } from '../design/kit';
import '../design/areas/courses.css';

const list = (res) => (Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : []);
const upcoming = (e) => new Date(e.endDate || e.startDate || 0).getTime() >= Date.now() - 6 * 3600e3;

/**
 * The dashboard as the design study has it: the member's numbers (events
 * they're going to, their courses and drafts, who they follow), the
 * workspace's shortcuts, then their most recently edited course. Nothing
 * here refers to a feature that's switched off.
 */
export default function Overview() {
    const { t, i18n } = useTranslation();
    const { user } = useAuth();
    const { flags } = useFeatureFlags();
    const on = (slug) => flags[slug] !== false;
    const [counts, setCounts] = useState({ events: null, courses: null, following: null });
    const [recent, setRecent] = useState(null);

    useEffect(() => {
        if (!user?.id) return undefined;
        let current = true;
        const set = (key, value) => { if (current) setCounts((c) => ({ ...c, [key]: value })); };
        if (on('events')) {
            eventsApi.listAttending({ limit: 100 })
                .then((res) => set('events', list(res).filter((e) => e.rsvpStatus !== 'INVITED' && upcoming(e)).length))
                .catch(() => set('events', 0));
        }
        if (on('courses')) {
            coursesApi.listMine()
                .then((res) => {
                    const mine = list(res);
                    set('courses', mine.length);
                    const latest = [...mine].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))[0];
                    if (current) setRecent(latest || null);
                })
                .catch(() => set('courses', 0));
        }
        profilesApi.getFollowing(user.id, { limit: 1 })
            .then((res) => set('following', res?.pagination?.total ?? list(res).length))
            .catch(() => set('following', 0));
        return () => { current = false; };
    }, [user?.id, flags.events, flags.courses]);

    const stats = [
        on('events') && ['events', t('lkco.dash.events')],
        on('courses') && ['courses', t('lkco.dash.courses')],
        ['following', t('lkco.dash.following')],
    ].filter(Boolean);
    const tiles = [
        // The member app's own Your events; the website's is under the dashboard.
        on('events') && { key: 'events', label: t('lkco.dash.yourEvents'), icon: Bookmark, tone: 'gold', to: MEMBER_TEST ? '/events/my' : '/dashboard/events' },
        on('courses') && { key: 'courses', label: t('lkco.mine.title'), icon: Library, tone: 'sky', to: '/dashboard/courses' },
        { key: 'following', label: t('lkco.follow.title'), icon: UserCheck, tone: 'sky', to: '/dashboard/following' },
        { key: 'analytics', label: t('lkco.analytics.title'), icon: BarChart3, tone: 'sky', to: '/dashboard/analytics' },
        on('messages') && { key: 'messages', label: t('lkco.dash.messages'), icon: Mail, tone: 'rose', to: '/messages' },
        { key: 'settings', label: t('lkco.dash.settings'), icon: Settings, tone: 'sand', to: '/settings' },
    ].filter(Boolean);
    const edited = recent && dayLabel(recent.updatedAt, Date.now(), {
        today: t('lkco.dash.today'), yesterday: t('lkco.dash.yesterday'), locale: dateLocale(i18n.language),
    });

    return (
        <div className="lk-page lkco-page lkco-dashboard">
            <PageTitle title={t('lkco.dash.title')} lede={t('lkco.dash.lede')} />
            <div className="lkco-stats">
                {stats.map(([key, label]) => <div key={key} className="lkco-stat">
                    <strong>{counts[key] ?? '–'}</strong>{label}
                </div>)}
            </div>
            <SectionHead title={t('lkco.dash.workspace')} />
            <QuickGrid items={tiles} />
            {on('courses') && recent && <>
                <SectionHead title={t('lkco.dash.recent')} />
                <ArtCard to={`/dashboard/builder/course/${recent.id}`} pic={recent.coverImage ? getAssetUrl(recent.coverImage) : undefined}
                    title={recent.title} meta={[t('lkco.dash.course'), t('lkco.dash.edited', { when: edited })].join(' · ')} />
            </>}
        </div>
    );
}
