import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, Search } from 'lucide-react';
import { coursesApi } from '../../services/api';
import useVisitState from '../../hooks/useVisitState';
import { Btn, Empty, PageTitle, SearchField } from '../../design/kit';
import { CourseFeature, formatLabel } from './courseParts';

const PAGE_SIZE = 12;

/**
 * Courses as the design study has them: the title with its "+" (create a
 * course), the search, one photo card per course with its lessons and format
 * over its name, then My courses.
 */
const CourseCatalog = () => {
    const { t } = useTranslation();
    // The search, as Back brings the page back (hooks/useVisitState.js).
    const [search, setSearch] = useVisitState('courses.search', '');
    const [page, setPage] = useState(1);
    const [courses, setCourses] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);

    // The same 300ms debounce as the directories. An answer that arrives after
    // the search changed again is dropped.
    useEffect(() => {
        let current = true;
        setLoading(true);
        const timer = setTimeout(async () => {
            try {
                const params = { page, limit: PAGE_SIZE };
                if (search.trim()) params.search = search.trim();
                const result = await coursesApi.list(params);
                const list = Array.isArray(result?.data) ? result.data : [];
                if (!current) return;
                setCourses((prev) => (page > 1 ? [...prev, ...list] : list));
                setPagination(result?.pagination || null);
                setFailed(false);
            } catch {
                if (current && page === 1) {
                    setCourses([]);
                    setPagination(null);
                    setFailed(true);
                }
            } finally {
                if (current) setLoading(false);
            }
        }, page === 1 ? 300 : 0);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [search, page]);

    const onSearch = (value) => {
        setSearch(value);
        setPage(1);
    };
    const hasMore = pagination && pagination.page < pagination.totalPages;
    const over = (c) => [t('lkco.lessons', { count: c.lessonCount ?? 0 }), formatLabel(t, c.format)].filter(Boolean).join(' · ');

    return (
        <div className="lk-page lkco-page lkco-list">
            <PageTitle title={t('lkco.courses.title')} add={{ label: t('lkco.courses.create'), to: '/dashboard/builder/new-course' }} />
            <SearchField value={search} onChange={onSearch} placeholder={t('lkco.courses.search')} />

            {loading && page === 1 && !courses.length ? <p className="lk-status" role="status">{t('lkco.loading')}</p>
                : courses.length > 0 ? <>
                    {courses.map((c) => <CourseFeature key={c.id} course={c} over={over(c)} />)}
                    {hasMore && <Btn block variant="secondary" disabled={loading} onClick={() => setPage((p) => p + 1)}>
                        {loading ? t('lkco.loading') : t('lkco.courses.more')}</Btn>}
                </>
                    : failed ? <Empty icon={Search} title={t('lkco.courses.failed')}>{t('lkco.courses.failedHint')}</Empty>
                        : search.trim() ? <Empty icon={Search} title={t('lkco.courses.none')}>{t('lkco.courses.noneHint')}</Empty>
                            : <Empty icon={BookOpen} title={t('lkco.courses.noneYet')}>{t('lkco.courses.noneYetHint')}</Empty>}

            <Btn block variant="secondary" icon={BookOpen} to="/dashboard/courses">{t('lkco.courses.mine')}</Btn>
        </div>
    );
};

export default CourseCatalog;
