import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, BookOpen, CheckCircle, Eye, Info, ListChecks, Pencil, PlayCircle, Plus, Send, Users } from 'lucide-react';
import { coursesApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { nostrService } from '../../services/nostrService';
import { nostrSigner } from '../../services/nostrSigner';
import { Actions, Btn, Empty, GroupBox, Row, SectionHead, STROKE, Tag } from '../../design/kit';
import { TopSheet } from '../../design/sheets';
import { usePageActions } from '../../design/chrome';
import { LessonRow } from '../courses/courseParts';
import '../../design/areas/courses.css';

const STATUS = {
    draft: ['lkco.builder.draft', 'warm'],
    'pending-review': ['lkco.status.review', 'warm'],
    active: ['lkco.status.published', 'good'],
    rejected: ['lkco.status.changes', undefined],
};

/**
 * The course builder as the design study has it: the course's name, its
 * state, "Edit team & photos", the curriculum (each lesson opens its
 * editor), then Add lesson (a reading, video or quiz) and Student view. Submitting for review sits
 * under them while the course is a draft; its details are in the "…" sheet.
 */
export default function CourseBuilder() {
    const { t } = useTranslation();
    const { id } = useParams();
    const navigate = useNavigate();
    const { user, isStaff } = useAuth();

    const [course, setCourse] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [actionError, setActionError] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    const [adding, setAdding] = useState(false);

    const fetchCourse = useCallback(async () => {
        try {
            setCourse(await coursesApi.get(id));
            setError('');
        } catch (err) {
            setError(err.message || t('lkco.course.notFound'));
        } finally {
            setLoading(false);
        }
    }, [id]);
    useEffect(() => { fetchCourse(); }, [fetchCourse]);

    // Only its author or staff manage a course.
    useEffect(() => {
        if (loading || !course) return;
        if (user?.id !== course.authorId && !isStaff) navigate('/dashboard/courses', { replace: true });
    }, [loading, course, user, isStaff]);

    // Nostr-native authors mirror the course themselves once it's approved
    // (the server mirrors custodial authors' on approval). Best-effort: each
    // lesson but quizzes (30023 free / 30402 paid teaser), then the kind-30004
    // set, and the ids go back so zaps can be matched.
    const mirrored = useRef(false);
    useEffect(() => {
        if (loading || !course || mirrored.current) return;
        if (user?.id !== course.authorId || course.status !== 'active' || course.nostrEventId) return;
        if (!nostrSigner.signsOnDevice || course.nostrPublish === 'none') return;
        mirrored.current = true;
        (async () => {
            try {
                const target = course.nostrPublish || 'bies';
                const ordered = [...(course.lessons || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
                const lessonRefs = [];
                for (const meta of ordered) {
                    if (meta.type === 'QUIZ') continue;
                    const full = await coursesApi.getLesson(course.id, meta.id);
                    const eventId = await nostrService.publishCourseLesson(course, full, target);
                    if (eventId) lessonRefs.push({ lessonId: meta.id, eventId });
                }
                const courseEventId = await nostrService.publishCourse(course, ordered, target);
                if (courseEventId || lessonRefs.length > 0) {
                    await coursesApi.setNostrRefs(course.id, {
                        ...(courseEventId ? { courseEventId } : {}),
                        ...(lessonRefs.length > 0 ? { lessons: lessonRefs } : {}),
                    });
                }
            } catch (err) {
                console.warn('[Courses] Client Nostr mirror failed:', err?.message || err);
            }
        })();
    }, [loading, course, user]);

    usePageActions(course ? {
        title: t('lkco.builder.actions'),
        commands: [{ id: 'details', label: t('lkco.builder.editDetails'), icon: Pencil, to: `/dashboard/builder/new-course?edit=${course.id}` }],
    } : null);

    const submit = async () => {
        setSubmitting(true);
        setActionError('');
        try {
            await coursesApi.submit(id);
            setSubmitted(true);
            await fetchCourse();
        } catch (err) {
            setActionError(err.message || t('lkco.builder.submitFailed'));
        } finally {
            setSubmitting(false);
        }
    };

    if (loading) return <div className="lk-page lkco-page"><p className="lk-status" role="status">{t('lkco.loading')}</p></div>;
    if (error || !course) return <div className="lk-page lkco-page">
        <Empty icon={AlertCircle} title={t('lkco.course.notFound')}>{error}</Empty>
        <Btn block to="/dashboard/courses">{t('lkco.mine.title')}</Btn>
    </div>;

    const status = course.status || 'draft';
    const [statusKey, tone] = STATUS[status] || STATUS.draft;
    const lessons = [...(course.lessons || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const canSubmit = status === 'draft' || status === 'rejected';

    return (
        <div className="lk-page lkco-page lkco-builder">
            <h1 className="lk-title">{course.title}</h1>
            <div className="lkco-tagline"><Tag tone={tone}>{t(statusKey)}</Tag></div>
            <p className="lk-meta lkco-meta"><BookOpen strokeWidth={STROKE} aria-hidden="true" /><span>{t('lkco.builder.title')}</span></p>
            <Btn variant="secondary" className="lkco-extras-btn" icon={Users} to={`/dashboard/builder/course/${course.id}/extras`}>{t('lkco.builder.extras')}</Btn>

            {submitted && status === 'pending-review'
                ? <p className="lk-box lkco-notice lkco-good" role="status"><CheckCircle strokeWidth={STROKE} aria-hidden="true" />{t('lkco.builder.submitted')}</p>
                : status === 'pending-review' ? <p className="lk-box lkco-notice"><Info strokeWidth={STROKE} aria-hidden="true" />{t('lkco.builder.inReview')}</p>
                    : status === 'active' ? <p className="lk-box lkco-notice"><Info strokeWidth={STROKE} aria-hidden="true" />{t('lkco.form.backToReview')}</p>
                        : status === 'rejected' ? <div className="lk-box lkco-notice"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />
                            <span><strong>{t('lkco.builder.changes')}</strong>{course.reviewNote && <small>{course.reviewNote}</small>}</span></div> : null}

            <SectionHead title={t('lkco.builder.curriculum')} />
            {lessons.length > 0
                ? <div className="lk-list">{lessons.map((lesson, i) => <LessonRow key={lesson.id} t={t} lesson={lesson} index={i}
                    to={`/dashboard/builder/course/${course.id}/lesson/${lesson.id}`} />)}</div>
                : <Empty icon={BookOpen} title={t('lkco.builder.noLessons')}>{t('lkco.builder.noLessonsHint')}</Empty>}
            <Actions>
                <Btn icon={Plus} onClick={() => setAdding(true)} aria-haspopup="dialog" aria-expanded={adding}>{t('lkco.builder.addLesson')}</Btn>
                <Btn variant="secondary" icon={Eye} to={`/courses/${course.id}`}>{t('lkco.builder.studentView')}</Btn>
            </Actions>
            {canSubmit && <>
                <Btn block icon={Send} onClick={submit} disabled={submitting || !lessons.length}>{submitting ? t('lkco.builder.submitting') : t('lkco.builder.submit')}</Btn>
                <p className="lkco-note">{t(lessons.length ? 'lkco.builder.submitHint' : 'lkco.builder.submitNeedsLesson')}</p>
            </>}
            {actionError && <p className="lkco-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{actionError}</p>}
            {adding && <TopSheet title={t('lkco.builder.addTitle')} onClose={() => setAdding(false)}>
                <GroupBox>{[['TEXT', BookOpen, 'leaf'], ['VIDEO', PlayCircle, 'sky'], ['QUIZ', ListChecks, 'gold']].map(([type, icon, tone]) =>
                    <Row key={type} icon={icon} tone={tone} title={t('lkco.lessonForm.types.' + type)} meta={t('lkco.builder.kinds.' + type)}
                        to={`/dashboard/builder/course/${course.id}/lesson/new${type === 'TEXT' ? '' : '?type=' + type}`} />)}</GroupBox>
            </TopSheet>}
        </div>
    );
}
