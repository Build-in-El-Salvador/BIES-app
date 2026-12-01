import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ChevronRight, Info, ListChecks } from 'lucide-react';
import { coursesApi, uploadApi } from '../../services/api';
import { isNativePlatform } from '../../utils/platform';
import { useAuth } from '../../context/AuthContext';
import { useFeature } from '../../context/FeatureFlagsContext';
import { Btn, Empty, Field, STROKE } from '../../design/kit';
import { FieldError, ListingActionsFields, PhotosField } from '../directory/editorParts';
import { CATEGORIES, FORMATS, LEVELS, categoryLabel, formatLabel, levelLabel } from '../courses/courseParts';
import { CourseTeamField, MAX_PHOTOS, photosOf, photosPayload, teamPayload } from './courseFormParts';
import '../../design/areas/directory.css';
import '../../design/areas/courses.css';

const ACTION_FIELDS = ['phone', 'whatsapp', 'email', 'location', 'website', 'social'];
const withScheme = (url) => (url && !/^https?:\/\//i.test(url) ? 'https://' + url : url);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * New course, or a course's details (?edit=:id), as the design study's
 * form: the course title, its summary and level, the team and photos (the
 * first photo is the cover), then "Create draft". The app's other details
 * (topic, format, the longer description and, on the website, a price) and
 * how to reach the instructor are in optional groups underneath. The store
 * apps never ask for a price.
 */
export default function NewCourse() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const editId = searchParams.get('edit');
    const native = isNativePlatform();
    // A price only where a course can be bought: the website, with Zaps on.
    const zapsOn = useFeature('zaps');
    const priced = !native && zapsOn;
    const { user } = useAuth();

    const [loading, setLoading] = useState(!!editId);
    const [loadError, setLoadError] = useState('');
    const [status, setStatus] = useState(null);
    const [authorId, setAuthorId] = useState('');
    const [details, setDetails] = useState({});
    const [form, setForm] = useState({ title: '', summary: '', level: 'BEGINNER', category: 'OTHER', format: 'SELF_PACED', description: '', price: '',
        phone: '', whatsapp: '', email: '', location: '', website: '', social: '' });
    const [team, setTeam] = useState([]);
    const [photos, setPhotos] = useState([]);
    const [open, setOpen] = useState(() => new Set());
    const [errors, setErrors] = useState({});
    const [submitError, setSubmitError] = useState('');
    const [busy, setBusy] = useState('');

    useEffect(() => {
        if (!editId) return undefined;
        let cancelled = false;
        coursesApi.get(editId).then((course) => {
            if (cancelled) return;
            const info = course.listingDetails || {};
            setForm({
                title: course.title || '', summary: course.summary || '', level: course.level || 'BEGINNER',
                category: course.category || 'OTHER', format: course.format || 'SELF_PACED', description: course.description || '',
                price: course.priceSats ? String(course.priceSats) : '',
                ...Object.fromEntries(ACTION_FIELDS.map((k) => [k, info[k] || ''])),
            });
            setDetails(info);
            setTeam((course.team || []).map((m) => ({ id: m.id, name: m.name, avatar: m.avatar, role: m.role || '' })));
            setPhotos(photosOf(course));
            setStatus(course.status || null);
            setAuthorId(course.authorId || '');
        }).catch((err) => {
            if (!cancelled) setLoadError(err?.message || t('lkco.course.notFound'));
        }).finally(() => {
            if (!cancelled) setLoading(false);
        });
        return () => { cancelled = true; };
    }, [editId]);

    const set = (key, value) => {
        setForm((f) => ({ ...f, [key]: value }));
        if (errors[key]) setErrors((e) => ({ ...e, [key]: '' }));
    };
    const toggleGroup = (key, isOpen) => setOpen((s) => {
        const next = new Set(s);
        if (isOpen) next.add(key); else next.delete(key);
        return next;
    });
    const addPhotos = async (files) => {
        setBusy('photos');
        setSubmitError('');
        try {
            for (const file of files) {
                const result = await uploadApi.media(file);
                const url = result?.url || result?.data?.url;
                if (url) setPhotos((list) => (list.length < MAX_PHOTOS ? [...list, url] : list));
            }
        } catch (err) {
            setSubmitError(err.message || t('lkd.form.uploadFailed'));
        } finally {
            setBusy('');
        }
    };
    const focus = (fieldId) => requestAnimationFrame(() => {
        const el = document.getElementById(fieldId);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.focus({ preventScroll: true });
    });

    const submit = async (e) => {
        e.preventDefault();
        setSubmitError('');
        const problems = {};
        if (!form.title.trim()) problems.title = t('lkco.form.titleRequired');
        if (form.email.trim() && !EMAIL_RE.test(form.email.trim())) problems.email = t('lkco.form.emailInvalid');
        setErrors(problems);
        const first = Object.keys(problems)[0];
        if (first) {
            if (first === 'email') setOpen((s) => new Set([...s, 'contact']));
            focus('lkd-' + first);
            return;
        }
        const { coverImage, photos: gallery } = photosPayload(photos);
        const contact = Object.fromEntries(ACTION_FIELDS.map((k) => [k, ['website', 'social'].includes(k) ? withScheme(form[k].trim()) : form[k].trim()]));
        const payload = {
            title: form.title.trim(),
            summary: form.summary.trim(),
            level: form.level,
            category: form.category,
            format: form.format,
            description: form.description.trim(),
            coverImage,
            listingDetails: { ...details, ...contact, photos: gallery, team: teamPayload(team) },
        };
        if (priced) payload.priceSats = Math.max(0, parseInt(form.price, 10) || 0);
        setBusy('saving');
        try {
            if (editId) {
                await coursesApi.update(editId, payload);
                if (window.history.state?.idx > 0) navigate(-1);
                else navigate(`/dashboard/builder/course/${editId}`, { replace: true });
            } else {
                const course = await coursesApi.create(payload);
                navigate(`/dashboard/builder/course/${(course?.data || course).id}`, { replace: true });
            }
        } catch (err) {
            const detail = err?.data?.details?.map((d) => d.message).filter(Boolean).join(' ');
            setSubmitError(detail || err.message || t('lkco.form.saveFailed'));
            setBusy('');
        }
    };

    if (loading) return <div className="lk-page lkco-page lkd-form"><p className="lk-status" role="status">{t('lkco.loading')}</p></div>;
    if (loadError) return <div className="lk-page lkco-page lkd-form">
        <Empty icon={AlertCircle} title={t('lkco.course.notFound')}>{loadError}</Empty>
        <Btn block to="/dashboard/courses">{t('lkco.mine.title')}</Btn>
    </div>;

    const fieldProps = (key) => ({
        id: 'lkd-' + key, value: form[key], onChange: (e) => set(key, e.target.value),
        'aria-invalid': errors[key] ? true : undefined, 'aria-describedby': errors[key] ? 'lkd-' + key + '-error' : undefined,
    });
    const more = [form.category !== 'OTHER', form.format !== 'SELF_PACED', form.description.trim(), form.price.trim()].filter(Boolean).length;
    return <div className="lk-page lkco-page lkd-form lkco-form">
        <h1 className="lk-title">{t(editId ? 'lkco.form.editTitle' : 'lkco.form.newTitle')}</h1>
        {editId && status === 'active' && <p className="lk-box lkco-notice"><Info strokeWidth={STROKE} aria-hidden="true" />{t('lkco.form.backToReview')}</p>}
        <form className="lkd-editor" onSubmit={submit} noValidate>
            <Field label={t('lkco.form.title')} maxLength={200} autoComplete="off" required {...fieldProps('title')} />
            <FieldError id="lkd-title-error">{errors.title}</FieldError>
            <Field as="textarea" label={t('lkco.form.summary')} maxLength={300} {...fieldProps('summary')} />
            <Field label={t('lkco.form.level')}>
                <select {...fieldProps('level')}>{LEVELS.map((l) => <option key={l} value={l}>{levelLabel(t, l)}</option>)}</select>
            </Field>

            <CourseTeamField team={team} onChange={setTeam} exclude={[authorId || user?.id].filter(Boolean)} />
            <PhotosField photos={photos} max={MAX_PHOTOS} busy={busy === 'photos'} onAdd={addPhotos} onChange={setPhotos}
                note={t('lkco.form.photosHint')} />

            <div className="lk-form-group lkco-more">
                <h2>{t('lkco.form.moreTitle')}</h2>
                <p>{t('lkco.form.moreHint')}</p>
                <details className="lk-disclosure" open={open.has('course')} onToggle={(e) => toggleGroup('course', e.currentTarget.open)}>
                    <summary><ListChecks strokeWidth={STROKE} aria-hidden="true" /><strong>{t('lkco.form.details')}</strong>
                        <small>{more ? t('lkd.form.added', { count: more }) : t('lkd.form.optional')}</small>
                        <ChevronRight className="lk-disclosure-chevron" strokeWidth={STROKE} aria-hidden="true" /></summary>
                    <div>
                        <Field label={t('lkco.form.category')}>
                            <select {...fieldProps('category')}>{CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(t, c)}</option>)}</select>
                        </Field>
                        <Field label={t('lkco.form.format')}>
                            <select {...fieldProps('format')}>{FORMATS.map((f) => <option key={f} value={f}>{formatLabel(t, f)}</option>)}</select>
                        </Field>
                        <Field as="textarea" label={t('lkco.course.about')} hint={t('lkco.form.aboutHint')} maxLength={50000} rows={6} {...fieldProps('description')} />
                        {priced && <Field label={t('lkco.form.price')} hint={t('lkco.form.priceHint')} type="number" inputMode="numeric" min="0" step="1"
                            {...fieldProps('price')} />}
                    </div>
                </details>
            </div>
            <ListingActionsFields fields={ACTION_FIELDS} values={form} onChange={set} open={open} onToggle={toggleGroup} errors={errors} />

            {submitError && <p className="lkd-form-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{submitError}</p>}
            <Btn type="submit" block disabled={!!busy}>{busy === 'saving' ? t('lkd.form.saving') : t(editId ? 'lkd.form.saveChanges' : 'lkco.form.create')}</Btn>
            {editId && <Btn block variant="secondary" onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate(`/dashboard/builder/course/${editId}`))}>
                {t('common.cancel')}</Btn>}
        </form>
    </div>;
}
