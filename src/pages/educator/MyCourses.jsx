import { useTranslation } from 'react-i18next';
import { BookOpen, GraduationCap, Library, Search } from 'lucide-react';
import { coursesApi } from '../../services/api';
import { useApiQuery } from '../../hooks/useApi';
import useVisitState from '../../hooks/useVisitState';
import { getAssetUrl } from '../../utils/assets';
import { ArtCard, Btn, Empty, PageTitle, SectionHead } from '../../design/kit';
import { BrowseFilterSheet } from '../directory/listingParts';
import { LEVELS, levelLabel } from '../courses/courseParts';
import '../../design/areas/courses.css';

const list = (res) => (Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : []);
const SORTS = ['', 'name', 'reverseName'];
const STATUS_KEYS = { draft: 'draft', 'pending-review': 'review', active: 'published', rejected: 'changes' };

/**
 * My courses as the design study has it: the title with its filter (level,
 * order) and "+", the courses the member teaches (each to its builder),
 * then the ones they're learning (each to where they left off), and the
 * catalog.
 */
export default function MyCourses() {
    const { t } = useTranslation();
    const { data: mineData, loading: mineLoading } = useApiQuery(coursesApi.listMine);
    const { data: enrolledData, loading: enrolledLoading } = useApiQuery(coursesApi.listEnrolled);
    const [filtersOpen, setFiltersOpen] = useVisitState('myCourses.filters', false);
    const [level, setLevel] = useVisitState('myCourses.level', '');
    const [sort, setSort] = useVisitState('myCourses.sort', '');

    const order = (rows) => {
        const shown = rows.filter((c) => !level || c.level === level);
        if (sort === 'name') return [...shown].sort((a, b) => a.title.localeCompare(b.title));
        if (sort === 'reverseName') return [...shown].sort((a, b) => b.title.localeCompare(a.title));
        return shown;
    };
    const teaching = order(list(mineData));
    const learning = order(list(enrolledData));
    const filtering = !!(level || sort);
    const loading = mineLoading || enrolledLoading;
    const title = t('lkco.mine.title');
    const learningMeta = (c) => {
        if (c.completedAt) return [t('lkco.mine.completed'), t('lkco.course.review')].join(' · ');
        const progress = c.completedLessons > 0 && c.lessonCount ? t('lkco.course.done', { n: c.completedLessons, total: c.lessonCount }) : t('lkco.mine.enrolled');
        return [progress, t('lkco.course.continue')].join(' · ');
    };
    const cover = (c) => (c.coverImage ? getAssetUrl(c.coverImage) : undefined);
    const blank = <span className="lk-art lkco-art-blank" aria-hidden="true"><BookOpen /></span>;

    return (
        <div className="lk-page lkco-page lkco-mine">
            <PageTitle title={title}
                filter={{ label: t('lkd.filters.label', { name: title }), active: filtering, expanded: filtersOpen, onClick: () => setFiltersOpen(true) }}
                add={{ label: t('lkco.courses.create'), to: '/dashboard/builder/new-course' }} />

            {filtersOpen && <BrowseFilterSheet places={null} value={{ facet: level, sort }}
                facet={{ label: t('lkco.mine.level'), options: LEVELS.map((l) => [l, levelLabel(t, l)]) }}
                sorts={SORTS.map((s) => [s, t('lkco.mine.sorts.' + (s || 'usual'))])}
                onApply={(v) => { setLevel(v.facet); setSort(v.sort); setFiltersOpen(false); }}
                onClose={() => setFiltersOpen(false)} />}

            {loading ? <p className="lk-status" role="status">{t('lkco.loading')}</p> : <>
                {filtering && !teaching.length && !learning.length
                    ? <Empty icon={Search} title={t('lkco.mine.noMatches')}>{t('lkco.mine.noMatchesHint')}</Empty>
                    : <>
                        <SectionHead title={t('lkco.mine.teaching')} />
                        {teaching.length > 0
                            ? <div className="lk-stack">{teaching.map((c) => <ArtCard key={c.id} to={`/dashboard/builder/course/${c.id}`}
                                pic={cover(c)} art={cover(c) ? undefined : blank} title={c.title}
                                meta={[t('lkco.status.' + (STATUS_KEYS[c.status] || 'draft')), t('lkco.builder.title')].join(' · ')} />)}</div>
                            : <Empty icon={Library} title={t('lkco.mine.noTeaching')}>{t('lkco.mine.noTeachingHint')}</Empty>}
                        <SectionHead title={t('lkco.mine.learning')} />
                        {learning.length > 0
                            ? <div className="lk-stack">{learning.map((c) => <ArtCard key={c.id} to={`/courses/${c.id}`}
                                pic={cover(c)} art={cover(c) ? undefined : blank} title={c.title} meta={learningMeta(c)} />)}</div>
                            : <Empty icon={GraduationCap} title={t('lkco.mine.noLearning')}>{t('lkco.mine.noLearningHint')}</Empty>}
                    </>}
            </>}

            <Btn block variant="secondary" icon={BookOpen} to="/courses">{t('lkco.mine.browse')}</Btn>
        </div>
    );
}
