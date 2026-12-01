import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { coursesApi } from '../../services/api';
import VideoEmbed from '../../components/courses/VideoEmbed';
import { Btn, Empty, Field, Seg, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { usePageActions } from '../../design/chrome';
import { FieldError } from '../directory/editorParts';
import '../../design/areas/directory.css';
import '../../design/areas/courses.css';

// A new lesson is a reading or a video. Quizzes aren't offered for now, but
// one made before still opens here and saves.
const NEW_TYPES = ['TEXT', 'VIDEO'];
const TYPES = [...NEW_TYPES, 'QUIZ'];
const MAX_QUESTIONS = 50;
const MAX_OPTIONS = 6;
const MIN_OPTIONS = 2;
const emptyQuestion = () => ({ prompt: '', options: ['', ''], correctIndex: 0 });

/**
 * New lesson or Edit lesson, as the design study's form: for a new lesson,
 * Reading or Video (?type= picks one), then the lesson's title, its body and
 * its length in minutes, then Save lesson. A preview lesson can be opened
 * before enrolling. Moving and deleting a lesson are in the "…" sheet.
 */
export default function LessonEditor() {
    const { t } = useTranslation();
    const { courseId, lessonId } = useParams();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const isEdit = !!lessonId && lessonId !== 'new';
    const builder = `/dashboard/builder/course/${courseId}`;
    const asked = String(searchParams.get('type') || '').toUpperCase();

    const [type, setType] = useState(NEW_TYPES.includes(asked) ? asked : 'TEXT');
    const [loading, setLoading] = useState(isEdit);
    const [loadError, setLoadError] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [titleError, setTitleError] = useState('');
    const [title, setTitle] = useState('');
    const [minutes, setMinutes] = useState('');
    const [preview, setPreview] = useState(false);
    const [videoUrl, setVideoUrl] = useState('');
    const [caption, setCaption] = useState('');
    const [markdown, setMarkdown] = useState('');
    const [passPct, setPassPct] = useState('70');
    const [questions, setQuestions] = useState([emptyQuestion()]);
    const [order, setOrder] = useState([]);
    const [confirmDelete, setConfirmDelete] = useState(false);

    useEffect(() => {
        let cancelled = false;
        coursesApi.get(courseId)
            .then((course) => { if (!cancelled) setOrder([...(course.lessons || [])].sort((a, b) => a.position - b.position).map((l) => l.id)); })
            .catch(() => {});
        if (!isEdit) return () => { cancelled = true; };
        coursesApi.getLesson(courseId, lessonId).then((lesson) => {
            if (cancelled) return;
            const kind = TYPES.includes(lesson.type) ? lesson.type : 'TEXT';
            const content = lesson.content || {};
            setType(kind);
            setTitle(lesson.title || '');
            setMinutes(lesson.durationSec ? String(Math.round(lesson.durationSec / 60)) : '');
            setPreview(!!lesson.isFreePreview);
            if (kind === 'VIDEO') { setVideoUrl(content.videoUrl || ''); setCaption(content.caption || ''); }
            if (kind === 'TEXT') setMarkdown(content.markdown || '');
            if (kind === 'QUIZ') {
                setPassPct(content.passPct != null ? String(content.passPct) : '70');
                const key = lesson.answerKey || {};
                const loaded = (content.questions || []).map((q, i) => ({
                    prompt: q.prompt || '',
                    options: Array.isArray(q.options) && q.options.length >= MIN_OPTIONS ? [...q.options] : ['', ''],
                    correctIndex: Number.isInteger(key[q.id || `q${i}`]) ? key[q.id || `q${i}`] : 0,
                }));
                setQuestions(loaded.length ? loaded : [emptyQuestion()]);
            }
        }).catch((err) => {
            if (!cancelled) setLoadError(err.message || t('lkco.lesson.notFound'));
        }).finally(() => {
            if (!cancelled) setLoading(false);
        });
        return () => { cancelled = true; };
    }, [courseId, lessonId]);

    // Moving and deleting a lesson (its "…" sheet).
    const at = order.indexOf(lessonId);
    const move = async (dir) => {
        const next = [...order];
        [next[at], next[at + dir]] = [next[at + dir], next[at]];
        setError('');
        try {
            await coursesApi.reorderLessons(courseId, next);
            setOrder(next);
        } catch (err) {
            setError(err.message || t('lkco.lessonForm.moveFailed'));
        }
    };
    const remove = async () => {
        setConfirmDelete(false);
        setError('');
        try {
            await coursesApi.deleteLesson(courseId, lessonId);
            navigate(builder, { replace: true });
        } catch (err) {
            setError(err.message || t('lkco.lessonForm.deleteFailed'));
        }
    };
    usePageActions(isEdit && !loading && !loadError ? {
        title: t('lkco.lessonForm.actions'),
        commands: [
            at > 0 && { id: 'up', label: t('lkco.lessonForm.moveUp'), icon: ArrowUp, onClick: () => move(-1) },
            at >= 0 && at < order.length - 1 && { id: 'down', label: t('lkco.lessonForm.moveDown'), icon: ArrowDown, onClick: () => move(1) },
            { id: 'delete', label: t('lkco.lessonForm.delete'), icon: Trash2, report: true, onClick: () => setConfirmDelete(true) },
        ].filter(Boolean),
    } : null);

    const updateQuestion = (qi, patch) => setQuestions((prev) => prev.map((q, i) => (i === qi ? { ...q, ...patch } : q)));
    const updateOption = (qi, oi, value) => setQuestions((prev) => prev.map((q, i) => (i === qi ? { ...q, options: q.options.map((o, j) => (j === oi ? value : o)) } : q)));
    const removeOption = (qi, oi) => setQuestions((prev) => prev.map((q, i) => {
        if (i !== qi || q.options.length <= MIN_OPTIONS) return q;
        const correctIndex = oi === q.correctIndex ? 0 : oi < q.correctIndex ? q.correctIndex - 1 : q.correctIndex;
        return { ...q, options: q.options.filter((_, j) => j !== oi), correctIndex };
    }));

    const save = async (e) => {
        e.preventDefault();
        setError('');
        if (!title.trim()) {
            setTitleError(t('lkco.lessonForm.titleRequired'));
            document.getElementById('lkco-lesson-title')?.focus();
            return;
        }
        const base = { title: title.trim(), isFreePreview: preview };
        const min = parseInt(minutes, 10);
        if (min > 0) base.durationSec = min * 60;
        const payload = type === 'VIDEO' ? { type, ...base, videoUrl: videoUrl.trim(), caption: caption.trim() }
            : type === 'TEXT' ? { type, ...base, markdown }
                : { type, ...base, passPct: parseInt(passPct, 10) || 0,
                    questions: questions.map((q) => ({ prompt: q.prompt.trim(), options: q.options.map((o) => o.trim()), correctIndex: q.correctIndex })) };
        setSaving(true);
        try {
            if (isEdit) await coursesApi.updateLesson(courseId, lessonId, payload);
            else await coursesApi.createLesson(courseId, payload);
            if (window.history.state?.idx > 0) navigate(-1);
            else navigate(builder, { replace: true });
        } catch (err) {
            const detail = err?.data?.details?.map((d) => d.message).filter(Boolean).join(' ');
            setError(detail || err.message || t('lkco.lessonForm.saveFailed'));
            setSaving(false);
        }
    };

    if (loading) return <div className="lk-page lkco-page lkd-form"><p className="lk-status" role="status">{t('lkco.loading')}</p></div>;
    if (loadError) return <div className="lk-page lkco-page lkd-form">
        <Empty icon={AlertCircle} title={t('lkco.lesson.notFound')}>{loadError}</Empty>
        <Btn block to={builder}>{t('lkco.builder.title')}</Btn>
    </div>;

    return <div className="lk-page lkco-page lkd-form lkco-form">
        <h1 className="lk-title">{t(isEdit ? 'lkco.lessonForm.editTitle' : 'lkco.lessonForm.newTitle')}</h1>
        {isEdit ? type !== 'TEXT' && <div className="lkco-tagline lkco-form-tag"><Tag>{t('lkco.lessonForm.types.' + type)}</Tag></div>
            : <Seg label={t('lkco.lessonForm.type')} items={NEW_TYPES.map((k) => [k, t('lkco.lessonForm.types.' + k)])} value={type} onChange={setType} />}
        <form className="lkd-editor" onSubmit={save} noValidate>
            <Field id="lkco-lesson-title" label={t('lkco.lessonForm.title')} value={title} maxLength={200} autoComplete="off" required
                aria-invalid={titleError ? true : undefined} aria-describedby={titleError ? 'lkco-lesson-title-error' : undefined}
                onChange={(e) => { setTitle(e.target.value); setTitleError(''); }} />
            <FieldError id="lkco-lesson-title-error">{titleError}</FieldError>

            {type === 'TEXT' && <Field as="textarea" className="lkco-body-field" label={t('lkco.lessonForm.body')} hint={t('lkco.lessonForm.bodyHint')}
                value={markdown} rows={4} onChange={(e) => setMarkdown(e.target.value)} />}
            {type === 'VIDEO' && <>
                <Field label={t('lkco.lessonForm.video')} hint={t('courses.builder.videoUrlHint')} type="url" inputMode="url" value={videoUrl}
                    placeholder="https://youtube.com/watch?v=…" onChange={(e) => setVideoUrl(e.target.value)} />
                {videoUrl.trim() && <div className="lkco-video-preview"><VideoEmbed url={videoUrl.trim()} /></div>}
                <Field as="textarea" label={t('lkco.lessonForm.caption')} value={caption} maxLength={2000} onChange={(e) => setCaption(e.target.value)} />
            </>}
            {type === 'QUIZ' && <div className="lkco-quiz-editor">
                {questions.map((q, qi) => <fieldset key={qi} className="lkco-question-edit">
                    <legend>{t('courses.quiz.question', { current: qi + 1, total: questions.length })}</legend>
                    <Field label={t('lkco.lessonForm.prompt')} value={q.prompt} maxLength={1000} onChange={(e) => updateQuestion(qi, { prompt: e.target.value })} />
                    <p className="lkco-option-note">{t('lkco.lessonForm.pickCorrect')}</p>
                    {q.options.map((opt, oi) => <div key={oi} className="lkco-option-edit">
                        <input type="radio" name={`correct-${qi}`} checked={q.correctIndex === oi} aria-label={t('lkco.lessonForm.correct', { n: oi + 1 })}
                            onChange={() => updateQuestion(qi, { correctIndex: oi })} />
                        <input type="text" value={opt} maxLength={300} aria-label={t('lkco.lessonForm.option', { n: oi + 1 })}
                            placeholder={t('lkco.lessonForm.option', { n: oi + 1 })} onChange={(e) => updateOption(qi, oi, e.target.value)} />
                        <button type="button" className="lkd-row-remove" disabled={q.options.length <= MIN_OPTIONS}
                            aria-label={t('lkco.lessonForm.removeOption', { n: oi + 1 })} onClick={() => removeOption(qi, oi)}>
                            <X strokeWidth={STROKE} aria-hidden="true" /></button>
                    </div>)}
                    <div className="lk-actions">
                        {q.options.length < MAX_OPTIONS && <button type="button" className="lk-mini-action"
                            onClick={() => updateQuestion(qi, { options: [...q.options, ''] })}><Plus strokeWidth={STROKE} aria-hidden="true" />{t('lkco.lessonForm.addOption')}</button>}
                        {questions.length > 1 && <button type="button" className="lk-mini-action"
                            onClick={() => setQuestions((prev) => prev.filter((_, i) => i !== qi))}><Trash2 strokeWidth={STROKE} aria-hidden="true" />{t('lkco.lessonForm.removeQuestion')}</button>}
                    </div>
                </fieldset>)}
                {questions.length < MAX_QUESTIONS && <Btn variant="secondary" icon={Plus} onClick={() => setQuestions((prev) => [...prev, emptyQuestion()])}>
                    {t('lkco.lessonForm.addQuestion')}</Btn>}
                <Field label={t('lkco.lessonForm.passPct')} type="number" inputMode="numeric" min="0" max="100" step="1" value={passPct}
                    onChange={(e) => setPassPct(e.target.value)} />
            </div>}

            <Field label={t('lkco.lessonForm.minutes')} type="number" inputMode="numeric" min="0" step="1" value={minutes} placeholder="8"
                onChange={(e) => setMinutes(e.target.value)} />
            <label className="lk-check-field">
                <input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} />
                <span>{t('lkco.lessonForm.preview')}<small>{t('lkco.lessonForm.previewHint')}</small></span>
            </label>

            {error && <p className="lkd-form-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{error}</p>}
            <Btn type="submit" block disabled={saving}>{saving ? t('lkd.form.saving') : t('lkco.lessonForm.save')}</Btn>
        </form>
        {confirmDelete && <BottomSheet title={t('lkco.lessonForm.deleteTitle')} onClose={() => setConfirmDelete(false)}>
            <p className="lkco-sheet-text">{t('lkco.lessonForm.deleteBody', { title })}</p>
            <Btn block variant="danger" icon={Trash2} onClick={remove}>{t('lkco.lessonForm.delete')}</Btn>
            <Btn block variant="secondary" onClick={() => setConfirmDelete(false)}>{t('common.cancel')}</Btn>
        </BottomSheet>}
    </div>;
}
