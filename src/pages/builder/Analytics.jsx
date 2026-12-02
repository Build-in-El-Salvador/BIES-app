import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3, AlertCircle } from 'lucide-react';
import { analyticsApi } from '../../services/api';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { pathAvailable } from '../../utils/appPaths';
import { getAssetUrl } from '../../utils/assets';
import Avatar from '../../components/Avatar';
import InitialAvatar from '../../components/InitialAvatar';
import { ArtCard, Empty, PageTitle, SectionHead } from '../../design/kit';
import '../../design/areas/courses.css';

const pathOf = (page) => ({
    profile: '/profile',
    course: `/courses/${page.id}`,
    listing: page.type === 'FARM' ? `/farms/${page.id}` : `/trusted/${page.id}`,
    opportunity: `/opportunities/${page.id}`,
})[page.kind];

/**
 * Analytics as the design study has it, with what the app counts: how often
 * the member's published pages were opened, how many members saved them,
 * how many follow the member, then the most viewed pages. The app keeps a
 * running count per page rather than a history, so there is no week or
 * month view yet.
 */
export default function Analytics() {
    const { t } = useTranslation();
    const { flags } = useFeatureFlags();
    const [data, setData] = useState(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let current = true;
        analyticsApi.mine()
            .then((res) => { if (current) setData(res); })
            .catch(() => { if (current) setFailed(true); });
        return () => { current = false; };
    }, []);

    const kind = (page) => page.kind === 'listing' ? t(page.type === 'FARM' ? 'lkco.analytics.farm' : 'lkco.analytics.service') : t('lkco.analytics.kinds.' + page.kind);
    const stats = [['views', t('lkco.analytics.views')], ['saves', t('lkco.analytics.saves')], ['followers', t('lkco.analytics.followers')]];
    // Only pages in sections that are on (a course while Courses is off isn't).
    const pages = (data?.pages || []).filter((page) => pathOf(page) && pathAvailable(pathOf(page), flags));
    return (
        <div className="lk-page lkco-page lkco-analytics">
            <PageTitle title={t('lkco.analytics.title')} lede={t('lkco.analytics.lede')} />
            {failed ? <Empty icon={AlertCircle} title={t('lkco.analytics.failed')}>{t('lkco.analytics.failedHint')}</Empty> : <>
                <div className="lkco-stats">
                    {stats.map(([key, label]) => <div key={key} className="lkco-stat"><strong>{data ? (data[key] ?? 0).toLocaleString() : '–'}</strong>{label}</div>)}
                </div>
                <SectionHead title={t('lkco.analytics.mostViewed')} />
                {!data ? <p className="lk-status" role="status">{t('lkco.loading')}</p>
                    : pages.length ? <div className="lk-stack">{pages.map((page) =>
                        <ArtCard key={page.kind + page.id} to={pathOf(page)} title={page.kind === 'profile' ? t('lkco.analytics.profile') : page.title}
                            meta={[kind(page), t('lkco.analytics.viewCount', { count: page.views })].join(' · ')}
                            art={page.kind === 'profile'
                                ? <span className="lk-art"><Avatar src={page.picture} fallback={<InitialAvatar name={page.title} />} /></span>
                                : page.picture ? undefined : <span className="lk-art lkco-art-blank" aria-hidden="true"><BarChart3 /></span>}
                            pic={page.kind !== 'profile' && page.picture ? getAssetUrl(page.picture) : undefined} />)}</div>
                        : <Empty icon={BarChart3} title={t('lkco.analytics.none')}>{t(flags.courses === false ? 'lkco.analytics.noneHintNoCourses' : 'lkco.analytics.noneHint')}</Empty>}
            </>}
        </div>
    );
}
