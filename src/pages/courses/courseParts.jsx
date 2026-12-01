// What the course pages share on the design kit: the labels of a course's
// level and format, its lessons' length, the catalog's photo card and a
// lesson row. Styles: design/areas/courses.css.
import { BookOpen, Check, Lock } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Row, STROKE } from '../../design/kit';
import { getAssetUrl } from '../../utils/assets';
import '../../design/areas/courses.css';

export const LEVELS = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED'];
export const FORMATS = ['SELF_PACED', 'VIDEO', 'LIVE', 'TEXT', 'WORKSHOP'];
export const CATEGORIES = ['BITCOIN', 'LIGHTNING', 'NOSTR', 'FINTECH', 'BUSINESS', 'TECHNOLOGY', 'OTHER'];

export const levelLabel = (t, level) => (LEVELS.includes(level) ? t('lkco.levels.' + level) : '');
export const formatLabel = (t, format) => (FORMATS.includes(format) ? t('lkco.formats.' + format) : '');
export const categoryLabel = (t, category) => (CATEGORIES.includes(category) ? t('lkco.categories.' + category) : '');

/** A lesson's minutes (at least one), or null when it has no length. */
export const lessonMinutes = (lesson) => (lesson?.durationSec ? Math.max(1, Math.round(lesson.durationSec / 60)) : null);

/** All the lessons' minutes together. */
export const courseMinutes = (lessons = []) => lessons.reduce((sum, l) => sum + (lessonMinutes(l) || 0), 0);

/** "4 lessons · 32 min" (the minutes only when the lessons have a length). */
export function lessonsLine(t, count, minutes) {
    return [t('lkco.lessons', { count }), minutes > 0 && t('lkco.minutes', { count: minutes })].filter(Boolean).join(' · ');
}

/** "Lesson 1 · 8 min". */
export function lessonMeta(t, index, lesson) {
    const minutes = lessonMinutes(lesson);
    return [t('lkco.lessonN', { n: index + 1 }), minutes && t('lkco.minutes', { count: minutes })].filter(Boolean).join(' · ');
}

/** A course in the catalog: the study's photo card, its lessons and format over its name. */
export function CourseFeature({ course, over }) {
    return <Link className="lk-feature" to={`/courses/${course.id}`} state={{ preview: course }}>
        {course.coverImage
            ? <img src={getAssetUrl(course.coverImage)} alt="" loading="lazy" />
            : <span className="lkco-feature-blank" aria-hidden="true"><BookOpen strokeWidth={STROKE} /></span>}
        <span className="lk-shade" />
        <span className="lk-feature-copy">{over && <small>{over}</small>}<strong>{course.title}</strong></span>
    </Link>;
}

/**
 * A lesson in a course's list: the study's row with a green book (a tick
 * once done, a lock when it isn't open to this member), "Lesson N · M min"
 * and a chevron when it opens.
 */
export function LessonRow({ t, lesson, index, to, done, locked }) {
    return <Row icon={done ? Check : locked ? Lock : BookOpen} tone={locked ? 'sand' : 'leaf'} title={lesson.title}
        meta={lessonMeta(t, index, lesson)} to={to} />;
}
