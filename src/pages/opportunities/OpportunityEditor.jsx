import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Trash2 } from 'lucide-react';
import { projectsApi, uploadApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { objectionableMessage } from '../../components/moderation/objectionable';
import {
    KIND_REQUIRED, MAX_OPEN, MAX_PHOTOS, OPPORTUNITY_KINDS, asWebLink, isOpen, isTypeShown, kindsShown, plainText, typesShown,
} from '../../components/opportunities/opportunityOptions';
import { isNativePlatform } from '../../utils/platform';
import { Btn, Empty, Field, STROKE } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { FieldError, ListingActionsFields, PhotosField } from '../directory/editorParts';
import '../../design/areas/directory.css';

const NATIVE = isNativePlatform();
// Investment, business for sale, job, partnership and program: bounties
// and loan requests are retired (older ones still show, and aren't edited here).
const TYPES = typesShown(NATIVE);
const ACTION_FIELDS = ['whatsapp', 'email', 'location', 'website'];
const GROUP_OF = { contact: 'contact', whatsapp: 'contact', email: 'contact', location: 'location', website: 'links', websiteUrl: 'links' };
const PHONE = /^[+0-9\s()-]{1,30}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Add or edit an opportunity: the design study's listing form (Mike's
 * choice, 1 Dec 2026): the title, its type (and, for a job, partnership or
 * program, its kind, which the server needs), the description, the Listing
 * actions (one way to reach the poster is needed) and photos (the first is
 * the cover), then Save. An opportunity keeps the type it was posted as.
 * Pay, price, stage, industry, closing day and the pitch deck aren't on
 * this form; an edit leaves them as they are.
 */
export default function OpportunityEditor({ editMode = false }) {
    const { t } = useTranslation();
    const { user } = useAuth();
    const navigate = useNavigate();
    const { id } = useParams();
    const [params] = useSearchParams();
    const [type, setType] = useState(() => (TYPES.includes(params.get('type')) ? params.get('type') : ''));
    const [form, setForm] = useState({ title: '', kind: '', description: '', whatsapp: '', email: '', location: '', website: '' });
    const [photos, setPhotos] = useState([]);
    const [coverFrame, setCoverFrame] = useState('');
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [atLimit, setAtLimit] = useState(false);
    const [open, setOpen] = useState(() => new Set());
    const [errors, setErrors] = useState({});
    const [submitError, setSubmitError] = useState('');
    const [busy, setBusy] = useState('');
    const [confirmDelete, setConfirmDelete] = useState(false);

    useEffect(() => {
        if (!user?.id) return undefined;
        let cancelled = false;
        (async () => {
            try {
                if (editMode) {
                    const o = await projectsApi.get(id);
                    if (cancelled) return;
                    if (o.ownerId !== user.id) { setLoadError(t('opportunities.form.notYours')); return; }
                    if (!isTypeShown(o.type, NATIVE) || !TYPES.includes(o.type || 'investment')) { setLoadError(t('opportunities.notFound')); return; }
                    setType(o.type || 'investment');
                    setForm({
                        title: o.title || '',
                        // An older project's deal (equity…) isn't a kind any more.
                        kind: (OPPORTUNITY_KINDS[o.type || 'investment'] || []).includes(o.kind) ? o.kind : '',
                        description: plainText(o.description),
                        whatsapp: o.whatsapp || '', email: o.email || '', location: o.location || '', website: o.websiteUrl || '',
                    });
                    const saved = (Array.isArray(o.photos) && o.photos.length ? o.photos : [o.thumbnail]).filter(Boolean);
                    setPhotos(saved);
                    setCoverFrame(o.coverFrame || '');
                } else {
                    const mine = await projectsApi.list({ ownerId: user.id, limit: 50 });
                    const openOnes = (Array.isArray(mine?.data) ? mine.data : []).filter((o) => isOpen(o)).length;
                    if (!cancelled) setAtLimit(openOnes >= MAX_OPEN);
                }
            } catch (err) {
                if (!cancelled && editMode) setLoadError(err.message || t('opportunities.notFound'));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [editMode, id, user?.id]);

    const set = (key, value) => {
        setForm((f) => ({ ...f, [key]: value }));
        setErrors((e) => (e[key] || (ACTION_FIELDS.includes(key) && e.contact) ? { ...e, [key]: '', contact: '' } : e));
    };
    const toggleGroup = (key, isOpenNow) => setOpen((s) => {
        const next = new Set(s);
        if (isOpenNow) next.add(key); else next.delete(key);
        return next;
    });
    const addPhotos = async (files) => {
        setBusy('photos');
        setSubmitError('');
        try {
            for (const file of files) {
                const result = await uploadApi.media(file);
                setPhotos((list) => (list.length < MAX_PHOTOS ? [...list, result.url] : list));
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
    const showProblems = (problems) => {
        setErrors(problems);
        const groups = Object.keys(problems).map((k) => GROUP_OF[k]).filter(Boolean);
        if (groups.length) setOpen((s) => new Set([...s, ...groups]));
        const first = Object.keys(problems)[0];
        if (first) focus('lkd-' + (first === 'contact' ? 'whatsapp' : first === 'websiteUrl' ? 'website' : first));
    };
    const kinds = type && type !== 'investment' ? kindsShown(type, NATIVE) : [];

    const submit = async (e) => {
        e.preventDefault();
        setSubmitError('');
        const problems = {};
        if (!form.title.trim()) problems.title = t('opportunities.form.titleRequired');
        else if (!type) problems.type = t('lkd.opportunity.typeRequired');
        else if (!form.kind && KIND_REQUIRED.includes(type)) problems.kind = t(`opportunities.form.kindRequired.${type}`);
        else if (!form.description.trim()) problems.description = t('opportunities.form.descriptionRequired');
        else if (form.whatsapp.trim() && !PHONE.test(form.whatsapp.trim())) problems.whatsapp = t('opportunities.form.whatsappInvalid');
        else if (form.email.trim() && !EMAIL.test(form.email.trim())) problems.email = t('opportunities.form.emailInvalid');
        else if (!form.whatsapp.trim() && !form.email.trim() && !form.website.trim()) problems.contact = t('opportunities.form.contactRequired');
        if (Object.keys(problems).length) { showProblems(problems); return; }
        const payload = {
            title: form.title.trim(),
            kind: kinds.includes(form.kind) ? form.kind : '',
            description: form.description.trim(),
            location: form.location.trim(),
            photos,
            coverFrame: photos[0] ? coverFrame : '',
            whatsapp: form.whatsapp.trim(),
            email: form.email.trim(),
            websiteUrl: asWebLink(form.website),
            ...(editMode ? {} : { type, category: 'OTHER' }),
        };
        setBusy('saving');
        try {
            const saved = editMode ? await projectsApi.update(id, payload) : await projectsApi.create(payload);
            if (editMode && window.history.state?.idx > 0) navigate(-1);
            else navigate(`/opportunities/${saved.id}`, { replace: true });
        } catch (err) {
            const reason = err?.data?.reason;
            const field = err?.data?.field;
            if (reason === 'invalid' && field) showProblems({ [field === 'websiteUrl' ? 'website' : field]: err.message });
            else if (err.data?.details?.length) showProblems({ [String(err.data.details[0].field || '') === 'websiteUrl' ? 'website' : err.data.details[0].field]: t('opportunities.form.fieldInvalid') });
            setSubmitError(objectionableMessage(t, err)
                || (reason === 'too_many' ? t('opportunities.form.tooMany', { max: err.data.max || MAX_OPEN })
                    : reason === 'not_your_photo' ? t('opportunities.form.notYourPhoto') : err.message || t('opportunities.form.saveFailed')));
        } finally {
            setBusy('');
        }
    };
    const remove = async () => {
        setBusy('deleting');
        try {
            await projectsApi.delete(id);
            navigate('/opportunities?mine=1', { replace: true });
        } catch (err) {
            setBusy('');
            setConfirmDelete(false);
            setSubmitError(err.message || t('opportunities.form.deleteFailed'));
        }
    };

    if (loading) return <div className="lk-page lkd-form"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;
    if (loadError || atLimit) return <div className="lk-page lkd-form">
        <Empty icon={AlertCircle} title={atLimit ? t('opportunities.form.atLimitTitle') : t('lkd.form.cantEdit')}>
            {atLimit ? t('opportunities.form.tooMany', { max: MAX_OPEN }) : loadError}</Empty>
        <Btn block to={atLimit ? '/opportunities?mine=1' : '/opportunities'}>{atLimit ? t('opportunities.form.seeYours') : t('opportunities.back')}</Btn>
    </div>;

    const fieldProps = (key) => ({
        id: 'lkd-' + key, value: form[key], onChange: (e) => set(key, e.target.value),
        'aria-invalid': errors[key] ? true : undefined, 'aria-describedby': errors[key] ? 'lkd-' + key + '-error' : undefined,
    });
    return <div className="lk-page lkd-form">
        <h1 className="lk-title">{t(editMode ? 'lkd.opportunity.edit' : 'lkd.opportunity.add')}</h1>
        <form className="lkd-editor" onSubmit={submit} noValidate>
            <Field label={t('lkd.opportunity.title')} maxLength={120} autoComplete="off" required {...fieldProps('title')} />
            <FieldError id="lkd-title-error">{errors.title}</FieldError>
            <Field label={t('lkd.opportunity.type')}>
                <select id="lkd-type" value={type} required disabled={editMode} aria-invalid={errors.type ? true : undefined}
                    onChange={(e) => { setType(e.target.value); set('kind', ''); setErrors((x) => ({ ...x, type: '' })); }}>
                    <option value="">{t('lkd.form.chooseType')}</option>
                    {TYPES.map((x) => <option key={x} value={x}>{t(`lkd.opportunity.types.${x}`)}</option>)}
                </select>
            </Field>
            <FieldError id="lkd-type-error">{errors.type}</FieldError>
            {kinds.length > 0 && <>
                <Field label={t(`opportunities.filters.kind.${type}`, { defaultValue: t('lkd.opportunity.kind') })}>
                    <select {...fieldProps('kind')} required={KIND_REQUIRED.includes(type)}>
                        <option value="">{t('lkd.form.chooseOne')}</option>
                        {kinds.map((k) => <option key={k} value={k}>{t(`opportunities.kinds.${type}.${k}`)}</option>)}
                    </select>
                </Field>
                <FieldError id="lkd-kind-error">{errors.kind}</FieldError>
            </>}
            <Field as="textarea" label={t('lkd.form.description')} maxLength={5000} required {...fieldProps('description')} />
            <FieldError id="lkd-description-error">{errors.description}</FieldError>

            <ListingActionsFields fields={ACTION_FIELDS} values={form} onChange={set} open={open} onToggle={toggleGroup} errors={errors} />
            <FieldError id="lkd-contact-error">{errors.contact}</FieldError>
            <PhotosField photos={photos} max={MAX_PHOTOS} busy={busy === 'photos'} onAdd={addPhotos}
                onChange={(list) => { if (list[0] !== photos[0]) setCoverFrame(''); setPhotos(list); }} />

            {submitError && <p className="lkd-form-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{submitError}</p>}
            <Btn type="submit" block disabled={!!busy}>{busy === 'saving' ? t('lkd.form.saving') : t(editMode ? 'lkd.form.saveChanges' : 'lkd.form.save')}</Btn>
            {editMode && <Btn variant="secondary" block icon={Trash2} className="lkd-quiet-danger" onClick={() => setConfirmDelete(true)} disabled={!!busy}>
                {t('opportunities.form.delete')}</Btn>}
        </form>
        {confirmDelete && <BottomSheet title={t('opportunities.form.delete')} onClose={() => setConfirmDelete(false)}>
            <p className="lkd-sheet-text">{t('opportunities.form.deleteConfirm')}</p>
            <Btn variant="danger" block icon={Trash2} onClick={remove} disabled={busy === 'deleting'}>{t('lkd.opportunity.deleteYes')}</Btn>
            <Btn variant="secondary" block onClick={() => setConfirmDelete(false)}>{t('common.cancel', 'Cancel')}</Btn>
        </BottomSheet>}
    </div>;
}
