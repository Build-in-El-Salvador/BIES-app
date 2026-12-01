import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { feedbackApi } from '../services/api';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { FEEDBACK_PAGES, pageFromPath } from '../config/feedbackPages';
import { lastPage } from '../utils/lastPage';
import { deviceInfo } from '../utils/deviceInfo';
import { ArrowRight, CheckCircle, Loader2, ImagePlus, X } from 'lucide-react';
import BackButton from '../components/BackButton';
import { Btn, Field, PageTitle, STROKE, TileIcon } from '../design/kit';
import { usePageCrumb } from '../design/chrome';
import { ticketsOnly } from '../utils/storeBuild';
import { ErrorLine } from './settings/SettingsKit';
import './Feedback.css';

// The report's type, in the design study's order (server: feedback.controller.ts).
const KINDS = [
    { value: 'FEATURE', labelKey: 'st.feedback.suggestion', messageKey: 'feedback.messageLabelFeedback', placeholderKey: 'feedback.messagePlaceholderFeedback' },
    { value: 'BUG', labelKey: 'st.feedback.problem', messageKey: 'feedback.messageLabelProblem', placeholderKey: 'feedback.messagePlaceholderProblem' },
    { value: 'GENERAL', labelKey: 'st.feedback.question', messageKey: 'st.feedback.questionLabel', placeholderKey: 'st.feedback.questionPlaceholder' },
];

// The server takes up to 15 MB (feedback.routes.ts).
const MAX_SCREENSHOT_BYTES = 15 * 1024 * 1024;

/**
 * Send feedback (the design study's feedback): testers and members tell the
 * BIES team about a problem, an idea or a question: its type, which page,
 * what happened, and a screenshot if they have one. The page starts on the one they came from. The app's
 * version, the device and the path go with it (utils/deviceInfo.js); the
 * form says so. Admins read them in Admin → Feedback.
 */
const Feedback = () => {
    const { t, i18n } = useTranslation();
    const { flags } = useFeatureFlags();
    usePageCrumb('lk.settings.feedback'); // the design study's crumb is the page's own: Send feedback
    const cameFrom = useRef(lastPage());
    const pages = FEEDBACK_PAGES.filter((page) => (page.flags || []).every((flag) => flags[flag] !== false));
    const startPage = () => {
        const id = pageFromPath(cameFrom.current);
        return pages.some((page) => page.id === id) ? id : '';
    };

    const [type, setType] = useState('BUG');
    // The page it starts on, if it could tell: the form says so, as the
    // report may be about another page.
    const [guessed] = useState(startPage);
    const [page, setPage] = useState(guessed);
    const [message, setMessage] = useState('');
    const [screenshot, setScreenshot] = useState(null);
    const [preview, setPreview] = useState('');
    const [loading, setLoading] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    // A problem with one field shows under it; one sending shows at the top.
    const [fieldError, setFieldError] = useState(null); // { id, message }
    const [error, setError] = useState('');
    const fileRef = useRef(null);
    // A send that failed: its message is at the top, so bring it into view (on a phone it's off-screen).
    const errorRef = useRef(null);
    useEffect(() => {
        if (error) errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, [error]);
    const fieldErrorFor = (id) => (fieldError?.id === id
        ? <p className="st-field-error" id={`${id}-error`} role="alert">{fieldError.message}</p>
        : null);
    const invalid = (id) => (fieldError?.id === id ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {});

    useEffect(() => {
        if (!screenshot) {
            setPreview('');
            return undefined;
        }
        const url = URL.createObjectURL(screenshot);
        setPreview(url);
        return () => URL.revokeObjectURL(url);
    }, [screenshot]);

    const pickScreenshot = (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            setFieldError({ id: 'feedback-shot', message: t('feedback.errorNotPicture') });
            return;
        }
        if (file.size > MAX_SCREENSHOT_BYTES) {
            setFieldError({ id: 'feedback-shot', message: t('feedback.errorTooBig') });
            return;
        }
        setFieldError(null);
        setScreenshot(file);
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        if (!page) {
            setFieldError({ id: 'feedback-page', message: t('feedback.errorPage') });
            return;
        }
        if (message.trim().length < 5) {
            setFieldError({ id: 'feedback-message', message: t('feedback.errorShort') });
            return;
        }
        setFieldError(null);
        setLoading(true);
        try {
            const device = await deviceInfo({ path: cameFrom.current, language: i18n.language });
            await feedbackApi.submit({ type, page, message: message.trim(), device, screenshot });
            setSubmitted(true);
        } catch (err) {
            setError(err.message || t('feedback.errorSend'));
        } finally {
            setLoading(false);
        }
    };

    const reset = () => {
        setSubmitted(false);
        setMessage('');
        setScreenshot(null);
        setError('');
        setFieldError(null);
    };

    if (submitted) {
        return (
            <div className="lk-page st-page lk-state">
                <PageTitle title={t('feedback.thanksTitle')} />
                <div className="lk-over st-state-tile"><TileIcon icon={CheckCircle} tone="leaf" /></div>
                <div className="lk-box st-state-box"><p>{t('feedback.thanksBody')}</p></div>
                <Btn block icon={ArrowRight} onClick={reset}>{t('feedback.sendAnother')}</Btn>
            </div>
        );
    }

    const kind = KINDS.find((k) => k.value === type) || KINDS[1];
    const pageGuessed = !!page && page === guessed;
    const pageLabel = (id) => t(id === 'wallet' && ticketsOnly() ? 'lk.sections.tickets' : `feedback.pages.${id}`);

    return (
        <div className="lk-page st-page st-feedback">
            <BackButton fallback="/" />
            <PageTitle title={t('lk.settings.feedback')} />
            {error && <div ref={errorRef}><ErrorLine>{error}</ErrorLine></div>}
            <form onSubmit={handleSubmit} noValidate>
                <Field label={t('st.feedback.type')}>
                    <select id="feedback-type" value={type} onChange={(e) => setType(e.target.value)}>
                        {KINDS.map((k) => <option key={k.value} value={k.value}>{t(k.labelKey)}</option>)}
                    </select>
                </Field>
                <Field label={t('st.feedback.page')} hint={pageGuessed ? t('st.feedback.pageGuessed') : undefined}>
                    <select id="feedback-page" value={page}
                        onChange={(e) => { setPage(e.target.value); if (fieldError?.id === 'feedback-page') setFieldError(null); }}
                        {...invalid('feedback-page')}>
                        {!page && <option value="">{t('feedback.pageChoose')}</option>}
                        {pages.map((p) => <option key={p.id} value={p.id}>{pageLabel(p.id)}</option>)}
                    </select>
                </Field>
                {fieldErrorFor('feedback-page')}

                <Field label={t(kind.messageKey)}>
                    <textarea id="feedback-message" value={message} onChange={(e) => setMessage(e.target.value)}
                        placeholder={t(kind.placeholderKey)} rows={3} maxLength={5000} {...invalid('feedback-message')} />
                </Field>
                {fieldErrorFor('feedback-message')}
                {message.length > 4500 && <p className="st-muted st-count">{message.length} / 5000</p>}

                <div className="lk-field st-shot-field">
                    <span>{t('feedback.screenshotLabel')} <small>{t('feedback.optional')}</small></span>
                    <input ref={fileRef} type="file" accept="image/*" hidden onChange={pickScreenshot} data-testid="feedback-file" />
                    {screenshot
                        ? <div className="st-shot">
                            {preview && <img src={preview} alt={t('feedback.screenshotAlt')} />}
                            <button type="button" className="st-shot-remove" onClick={() => setScreenshot(null)} aria-label={t('feedback.screenshotRemove')}>
                                <X strokeWidth={STROKE} aria-hidden="true" /></button>
                        </div>
                        : <button type="button" className="st-shot-add" onClick={() => fileRef.current?.click()} {...invalid('feedback-shot')}>
                            <ImagePlus strokeWidth={STROKE} aria-hidden="true" /><span>{t('feedback.screenshotAdd')}</span></button>}
                </div>
                {fieldErrorFor('feedback-shot')}

                <Btn type="submit" block disabled={loading || !message.trim()} icon={loading ? Loader2 : undefined}>
                    {loading ? t('feedback.sending') : t('st.feedback.send')}</Btn>
                <p className="st-note">{t('feedback.deviceNote')}</p>
            </form>
        </div>
    );
};

export default Feedback;
