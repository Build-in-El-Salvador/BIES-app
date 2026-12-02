import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle, RotateCcw, Target, XCircle } from 'lucide-react';
import { coursesApi } from '../../services/api';
import { Btn, STROKE } from '../../design/kit';
import '../../design/areas/courses.css';

/**
 * A quiz lesson on the design kit. The server grades the answers (options
 * never carry the answer key), so a question shows only whether it was
 * right, never which option was.
 *
 * Props: { courseId, lessonId, quiz: {passPct, questions:[{id, prompt, options:[]}]}, onResult? }
 */
const QuizRunner = ({ courseId, lessonId, quiz, onResult }) => {
    const { t } = useTranslation();
    const [answers, setAnswers] = useState({});
    const [submitting, setSubmitting] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState(null);
    const questions = quiz?.questions || [];
    const allAnswered = questions.length > 0 && questions.every((q) => answers[q.id] !== undefined);

    const submit = async () => {
        if (!allAnswered || submitting) return;
        setSubmitting(true);
        setError(null);
        try {
            const res = await coursesApi.submitQuiz(courseId, lessonId, answers);
            setResult(res);
            onResult?.(res);
        } catch (err) {
            setError(err?.status === 429 ? t('courses.quiz.tooManyAttempts') : err?.data?.error || err?.message || t('lkco.quiz.failed'));
        } finally {
            setSubmitting(false);
        }
    };
    const retry = () => {
        setAnswers({});
        setResult(null);
        setError(null);
    };

    return (
        <div className="lkco-quiz">
            {typeof quiz?.passPct === 'number' && <p className="lk-meta"><Target strokeWidth={STROKE} aria-hidden="true" />{t('courses.quiz.passThreshold', { n: quiz.passPct })}</p>}
            {result && <div className={'lk-box lkco-quiz-result' + (result.passed ? ' lkco-passed' : ' lkco-failed')} role="status">
                {result.passed ? <CheckCircle strokeWidth={STROKE} aria-hidden="true" /> : <XCircle strokeWidth={STROKE} aria-hidden="true" />}
                <span><strong>{result.passed ? t('lkco.quiz.passed') : t('lkco.quiz.notPassed')}</strong>
                    <small>{t('courses.quiz.score', { score: result.scorePct })}</small></span>
            </div>}
            {questions.map((q, i) => {
                const marker = result?.results ? result.results[q.id] : undefined;
                const locked = !!result || submitting;
                return <fieldset key={q.id} className="lkco-question" disabled={locked}>
                    <legend>
                        <small>{t('courses.quiz.question', { current: i + 1, total: questions.length })}
                            {marker !== undefined && (marker
                                ? <CheckCircle className="lkco-right" strokeWidth={STROKE} aria-label={t('lkco.quiz.right')} />
                                : <XCircle className="lkco-wrong" strokeWidth={STROKE} aria-label={t('lkco.quiz.wrong')} />)}</small>
                        <strong>{q.prompt}</strong>
                    </legend>
                    {(q.options || []).map((option, oi) => <label key={oi} className="lkco-option">
                        <input type="radio" name={`quiz-q-${q.id}`} checked={answers[q.id] === oi}
                            onChange={() => !result && setAnswers((prev) => ({ ...prev, [q.id]: oi }))} />
                        <span>{option}</span>
                    </label>)}
                </fieldset>;
            })}
            {error && <p className="lkco-error" role="alert">{error}</p>}
            {result
                ? !result.passed && <Btn block variant="secondary" icon={RotateCcw} onClick={retry}>{t('lkco.quiz.retry')}</Btn>
                : <Btn block onClick={submit} disabled={!allAnswered || submitting}>{submitting ? t('lkco.quiz.checking') : t('lkco.quiz.submit')}</Btn>}
        </div>
    );
};

export default QuizRunner;
