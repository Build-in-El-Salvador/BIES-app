import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, Check, Clock, Lock, RotateCcw, SearchX, WifiOff } from 'lucide-react';
import { coursesApi } from '../../services/api';
import { getAssetUrl } from '../../utils/assets';
import { useAuth } from '../../context/AuthContext';
import MarkdownView from '../../components/courses/MarkdownView';
import VideoEmbed from '../../components/courses/VideoEmbed';
import QuizRunner from '../../components/courses/QuizRunner';
import CertificateCard from '../../components/courses/CertificateCard';
import { Btn, Empty, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { lessonMinutes } from './courseParts';

/**
 * A lesson as the design study's lesson reader: the lesson's title, "Lesson
 * N", its length and course, the course's cover, the lesson itself (reading,
 * video or quiz), then "Mark lesson complete" (or the next lesson once it's
 * done) and "Back to course". Finishing the course shows its certificate.
 * A lesson opens once the member is enrolled (the course page's Enroll).
 */
// A lesson or course that's gone or not this member's (404/403), or a load that failed.
const failure = (err) => ([403, 404].includes(err?.status) ? 'missing' : 'failed');

const LessonPlayer = () => {
    const { id, lessonId } = useParams();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { user, isAdmin } = useAuth();

    const [course, setCourse] = useState(null);
    const [lesson, setLesson] = useState(null);
    const [loading, setLoading] = useState(true);
    const [lessonLoading, setLessonLoading] = useState(true);
    const [locked, setLocked] = useState(false);
    // Each false, 'missing' (removed or not yours) or 'failed' (offline, a server error: try again).
    const [courseError, setCourseError] = useState(false);
    const [lessonError, setLessonError] = useState(false);
    const error = courseError === 'failed' || lessonError === 'failed' ? 'failed' : (courseError || lessonError);
    const [attempt, setAttempt] = useState(0);
    const [completedIds, setCompletedIds] = useState([]);
    // null: no progress here (not enrolled, or the author's preview).
    const [progressInfo, setProgressInfo] = useState(null);
    const [completing, setCompleting] = useState(false);
    const [celebrate, setCelebrate] = useState(null);

    const refreshProgress = useCallback(async () => {
        try {
            const prog = await coursesApi.progress(id);
            setCompletedIds((prog?.lessons || []).map((l) => l.lessonId));
            const info = { completedAt: prog?.completedAt || null, certificateEventId: prog?.certificateEventId || null };
            setProgressInfo(info);
            return info;
        } catch {
            setCompletedIds([]);
            setProgressInfo(null);
            return null;
        }
    }, [id]);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setCourseError(false);
        coursesApi.get(id)
            .then((result) => { if (!cancelled) setCourse(result); })
            .catch((err) => { if (!cancelled) setCourseError(failure(err)); })
            .finally(() => { if (!cancelled) setLoading(false); });
        refreshProgress();
        return () => { cancelled = true; };
    }, [id, refreshProgress, attempt]);

    useEffect(() => {
        let cancelled = false;
        setLessonLoading(true);
        setLocked(false);
        setLesson(null);
        setLessonError(false);
        coursesApi.getLesson(id, lessonId)
            .then((result) => { if (!cancelled) setLesson(result); })
            .catch((err) => {
                if (cancelled) return;
                if (err?.status === 402) setLocked(true);
                else setLessonError(failure(err));
            })
            .finally(() => { if (!cancelled) setLessonLoading(false); });
        window.scrollTo(0, 0);
        return () => { cancelled = true; };
    }, [id, lessonId, attempt]);

    const lessons = [...(course?.lessons || [])].sort((a, b) => a.position - b.position);
    const index = lessons.findIndex((l) => l.id === lessonId);
    const meta = lessons[index] || lesson;
    const nextLesson = index >= 0 && index < lessons.length - 1 ? lessons[index + 1] : null;
    const done = completedIds.includes(lessonId);
    const tracked = progressInfo !== null;

    const finish = async (certificateEventId) => {
        const info = await refreshProgress();
        setCelebrate({ certificateEventId: certificateEventId || info?.certificateEventId || null, completedAt: info?.completedAt || new Date().toISOString() });
    };
    const markComplete = async () => {
        if (completing || done) return;
        setCompleting(true);
        setCompletedIds((prev) => (prev.includes(lessonId) ? prev : [...prev, lessonId]));
        try {
            const result = await coursesApi.completeLesson(id, lessonId);
            if (result?.justCompleted) await finish(result.certificateEventId);
            else refreshProgress();
        } catch {
            setCompletedIds((prev) => prev.filter((x) => x !== lessonId));
        } finally {
            setCompleting(false);
        }
    };
    const onQuiz = (result) => {
        if (result?.passed) setCompletedIds((prev) => (prev.includes(lessonId) ? prev : [...prev, lessonId]));
        if (result?.justCompleted) finish(null);
        else if (result?.passed) refreshProgress();
    };

    if (loading) return <div className="lk-page lkco-page lkco-lesson"><p className="lk-status" role="status">{t('lkco.loading')}</p></div>;
    if (error === 'failed') {
        return <div className="lk-page lkco-page lkco-lesson">
            <Empty icon={WifiOff} title={t('lkco.lesson.loadFailed')}>
                <Btn block variant="secondary" icon={RotateCcw} onClick={() => setAttempt((n) => n + 1)}>{t('lkco.lesson.retry')}</Btn>
            </Empty>
        </div>;
    }
    if (error || !course) {
        return <div className="lk-page lkco-page lkco-lesson">
            <Empty icon={SearchX} title={t('lkco.lesson.notFound')}>{t('lkco.lesson.notFoundHint')}</Empty>
            <Btn block to={course ? `/courses/${id}` : '/courses'}>{t(course ? 'lkco.lesson.back' : 'lkco.courses.title')}</Btn>
        </div>;
    }
    // Courses are free for now: one with a price is only its author's and staff's to open.
    if (course.priceSats > 0 && user?.id !== course.authorId && !isAdmin) {
        return <div className="lk-page lkco-page lkco-lesson">
            <Empty icon={SearchX} title={t('lkco.course.unavailable')}>{t('lkco.course.unavailableHint')}</Empty>
            <Btn block to="/courses">{t('lkco.courses.title')}</Btn>
        </div>;
    }

    const minutes = lessonMinutes(meta);
    const content = lesson?.content || {};
    const back = <Btn block variant="secondary" icon={ArrowLeft} to={`/courses/${id}`}>{t('lkco.lesson.back')}</Btn>;

    return (
        <div className="lk-page lkco-page lkco-lesson">
            <h1 className="lk-title">{meta?.title || ''}</h1>
            {index >= 0 && <div className="lkco-tagline">
                <Tag>{t('lkco.lessonN', { n: index + 1 })}</Tag>
                {done && <Tag tone="good">{t('lkco.lesson.completed')}</Tag>}
            </div>}
            <p className="lk-meta lkco-meta"><Clock strokeWidth={STROKE} aria-hidden="true" />
                <span>{[minutes && t('lkco.minutes', { count: minutes }), course.title].filter(Boolean).join(' · ')}</span></p>
            {course.coverImage && lesson?.type !== 'VIDEO' && !locked &&
                <div className="lkco-lesson-cover"><img src={getAssetUrl(course.coverImage)} alt="" /></div>}

            {lessonLoading ? <p className="lk-status" role="status">{t('lkco.loading')}</p>
                : locked ? <div className="lkco-locked">
                    <Empty icon={Lock} title={t('lkco.lesson.locked')}>{t('lkco.lesson.enrollFirst')}</Empty>
                    {back}
                </div>
                    : <>
                        <div className="lkco-body">
                            {lesson?.type === 'VIDEO' && <VideoEmbed url={content.videoUrl} caption={content.caption} />}
                            {lesson?.type === 'TEXT' && <MarkdownView markdown={content.markdown} />}
                            {lesson?.type === 'QUIZ' && <QuizRunner courseId={id} lessonId={lessonId} quiz={content} onResult={onQuiz} />}
                        </div>
                        {tracked && lesson?.type !== 'QUIZ' && (done
                            ? nextLesson
                                ? <Btn block icon={ArrowRight} onClick={() => navigate(`/courses/${id}/lesson/${nextLesson.id}`)}>{t('lkco.lesson.next')}</Btn>
                                : <Btn block icon={Check} aria-disabled="true" onClick={() => {}}>{t('lkco.lesson.completed')}</Btn>
                            : <Btn block icon={Check} onClick={markComplete} disabled={completing}>{t('lkco.lesson.markComplete')}</Btn>)}
                        {tracked && lesson?.type === 'QUIZ' && done && nextLesson &&
                            <Btn block icon={ArrowRight} onClick={() => navigate(`/courses/${id}/lesson/${nextLesson.id}`)}>{t('lkco.lesson.next')}</Btn>}
                        {back}
                    </>}

            {celebrate && <BottomSheet title={t('lkco.lesson.certificate')} onClose={() => setCelebrate(null)}>
                <p className="lkco-sheet-text">{t('lkco.lesson.certificateHint')}</p>
                <CertificateCard courseTitle={course.title} coverImage={course.coverImage} issuedAt={celebrate.completedAt}
                    certificateEventId={celebrate.certificateEventId} />
                <Btn block to={`/courses/${id}`}>{t('lkco.lesson.back')}</Btn>
            </BottomSheet>}
        </div>
    );
};

export default LessonPlayer;
