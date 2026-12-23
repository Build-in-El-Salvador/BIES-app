import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ImagePlus, Trash2 } from 'lucide-react';
import { talentApi, uploadApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { objectionableMessage } from '../../components/moderation/objectionable';
import { fieldErrorText } from '../../utils/fieldErrors';
import {
    TALENT_CATEGORIES, WORK_TYPES, MAX_TALENTS, MAX_SKILLS, MAX_SKILL_LENGTH, MAX_LANGUAGES, MAX_LANGUAGE_LENGTH, MAX_WORKS, asWebLink,
} from '../../components/talent/talentOptions';
import { Btn, Empty, Field, STROKE } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { COVER_ASPECT } from '../../utils/coverFrame';
import PhotoCrops from '../../components/PhotoCrops';
import { ExtrasField, FieldError, ListingActionsFields } from '../directory/editorParts';
import { DetailsGroup, listOf, listText, MoreDetailsPage, MoreDetailsRow, SwitchLine, useMoreDetails } from '../directory/moreDetails';
import WorksField, { hasContent, newWork, untitledWork } from './WorksField';
import '../../design/areas/directory.css';

const ACTION_FIELDS = ['whatsapp', 'email', 'location', 'website'];
const GROUP_OF = { whatsapp: 'contact', email: 'contact', location: 'location', website: 'links' };

/**
 * Add or edit a talent: the design study's listing form (Mike's choice,
 * 1 Dec 2026): its display photo first, cropped in the form for its page's
 * banner and its square in lists (PhotoCrops, as a listing's: ListingEditor),
 * then the name, its category and the kinds of work (both needed by the
 * server), skills, the description and the Listing actions (WhatsApp,
 * email, where, website), then Save. More details
 * (moreDetails.jsx) has the old form's other fields: the rate, taking on
 * work now, remote, languages, bitcoin and the proof of work. Talents have
 * no team.
 */
export default function TalentEditor({ editMode = false }) {
    const { t } = useTranslation();
    const { user } = useAuth();
    const navigate = useNavigate();
    const { id } = useParams();
    const [form, setForm] = useState({ title: '', category: '', skills: '', about: '', whatsapp: '', email: '', location: '', website: '' });
    const [workTypes, setWorkTypes] = useState([]);
    const [extra, setExtra] = useState({ rate: '', available: true, remote: false, languages: '', btcAccepted: false });
    const [works, setWorks] = useState([]);
    const [uploading, setUploading] = useState(null); // a work whose photos are uploading
    const [workError, setWorkError] = useState(null); // { key, message }: a work's title
    const more = useMoreDetails();
    // The display photo (the talent's `photo`): its banner (`coverFrame`) and
    // its square in lists (`thumbFrame`) are cropped in the form.
    const [photo, setPhoto] = useState('');
    const [coverFrame, setCoverFrame] = useState('');
    const [thumbFrame, setThumbFrame] = useState('');
    const coverInput = useRef(null);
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
                    const talent = await talentApi.get(id);
                    if (cancelled) return;
                    if (talent.userId !== user.id) { setLoadError(t('talent.form.notYours')); return; }
                    setForm({
                        title: talent.title || '', category: talent.category || '', skills: (talent.skills || []).join(', '),
                        about: talent.about || '', whatsapp: talent.whatsapp || '', email: talent.email || '',
                        location: talent.location || '', website: talent.website || '',
                    });
                    setWorkTypes(Array.isArray(talent.workTypes) ? talent.workTypes : []);
                    setExtra({
                        rate: talent.rate || '', available: talent.available !== false, remote: !!talent.remote,
                        languages: listText(talent.languages), btcAccepted: !!talent.btcAccepted,
                    });
                    setWorks((Array.isArray(talent.works) ? talent.works : []).map(newWork));
                    setPhoto(talent.photo || '');
                    setCoverFrame(talent.photo ? talent.coverFrame || '' : '');
                    setThumbFrame(talent.photo ? talent.thumbFrame || '' : '');
                } else {
                    const mine = await talentApi.list({ userId: user.id, limit: 1 });
                    if (!cancelled) setAtLimit((mine?.pagination?.total ?? 0) >= MAX_TALENTS);
                }
            } catch (err) {
                if (!cancelled && editMode) setLoadError(err.message || t('talent.notFound'));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [editMode, id, user?.id]);

    const set = (key, value) => {
        setForm((f) => ({ ...f, [key]: value }));
        if (errors[key]) setErrors((e) => ({ ...e, [key]: '' }));
    };
    const toggleGroup = (key, isOpen) => setOpen((s) => {
        const next = new Set(s);
        if (isOpen) next.add(key); else next.delete(key);
        return next;
    });
    const toggleWork = (w) => {
        setWorkTypes((list) => (list.includes(w) ? list.filter((x) => x !== w) : [...list, w]));
        if (errors.workTypes) setErrors((e) => ({ ...e, workTypes: '' }));
    };
    // A new display photo starts as its page and lists show an uncropped one.
    const setDisplay = (url) => {
        setPhoto(url);
        setCoverFrame('');
        setThumbFrame('');
    };
    const pickCover = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setBusy('cover');
        setSubmitError('');
        try {
            setDisplay((await uploadApi.media(file)).url);
        } catch (err) {
            setSubmitError(err.message || t('talent.form.uploadFailed'));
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
        if (!form.title.trim()) problems.title = t('talent.form.titleRequired');
        else if (!form.category) problems.category = t('talent.form.categoryRequired');
        else if (!workTypes.length) problems.workTypes = t('talent.form.workTypesRequired');
        setErrors(problems);
        const first = Object.keys(problems)[0];
        if (first) { focus('lkd-' + first); return; }
        // A work with something in it needs a title (in More details).
        const untitled = untitledWork(works);
        setWorkError(untitled ? { key: untitled.key, message: t('talent.form.workTitleRequired') } : null);
        if (untitled) { more.show('lkd-' + untitled.key + '-title'); return; }
        const payload = {
            title: form.title.trim(),
            category: form.category,
            skills: [...new Set(form.skills.split(',').map((s) => s.trim().slice(0, MAX_SKILL_LENGTH)).filter(Boolean))].slice(0, MAX_SKILLS),
            about: form.about.trim(),
            workTypes,
            location: form.location.trim(),
            whatsapp: form.whatsapp.trim(),
            email: form.email.trim(),
            website: asWebLink(form.website),
            photo,
            coverFrame: photo ? coverFrame : '',
            thumbFrame: photo ? thumbFrame : '',
            rate: extra.rate.trim(),
            available: extra.available,
            remote: extra.remote,
            languages: listOf(extra.languages, MAX_LANGUAGES, MAX_LANGUAGE_LENGTH),
            btcAccepted: extra.btcAccepted,
            works: works.filter(hasContent).map((w) => ({
                title: w.title.trim(), details: w.details.trim(), link: asWebLink(w.link), year: w.year.trim(), media: w.media,
            })),
        };
        setBusy('saving');
        try {
            const talent = editMode ? await talentApi.update(id, payload) : await talentApi.create(payload);
            if (editMode && window.history.state?.idx > 0) navigate(-1);
            else navigate(`/talents/${talent.id}`, { replace: true });
        } catch (err) {
            const reason = err?.data?.reason;
            const details = Array.isArray(err.data?.details) ? err.data.details : [];
            const fieldProblems = {};
            for (const d of details) {
                const key = String(d?.field || '').split('.')[0];
                if (ACTION_FIELDS.includes(key)) fieldProblems[key] = d.message || t('common.checkTheForm');
            }
            if (Object.keys(fieldProblems).length) {
                setErrors(fieldProblems);
                setOpen((s) => new Set([...s, ...Object.keys(fieldProblems).map((k) => GROUP_OF[k])]));
                focus('lkd-' + Object.keys(fieldProblems)[0]);
            }
            setSubmitError(objectionableMessage(t, err)
                || (reason === 'too_many' ? t('talent.form.tooMany', { max: err.data.max || MAX_TALENTS })
                    : reason === 'not_your_photo' ? t('talent.form.notYourPhoto')
                        : details.length ? fieldErrorText(t, details) : err.message || t('talent.form.saveFailed')));
        } finally {
            setBusy('');
        }
    };
    const remove = async () => {
        setBusy('deleting');
        try {
            await talentApi.delete(id);
            navigate('/talents', { replace: true });
        } catch (err) {
            setBusy('');
            setConfirmDelete(false);
            setSubmitError(err.message || t('talent.form.deleteFailed'));
        }
    };

    if (loading) return <div className="lk-page lkd-form"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;
    if (loadError || atLimit) return <div className="lk-page lkd-form">
        <Empty icon={AlertCircle} title={atLimit ? t('talent.form.atLimitTitle') : t('lkd.form.cantEdit')}>
            {atLimit ? t('talent.form.tooMany', { max: MAX_TALENTS }) : loadError}</Empty>
        <Btn block to="/talents">{t('talent.back')}</Btn>
    </div>;

    const setX = (key, value) => setExtra((x) => ({ ...x, [key]: value }));
    const moreCount = [extra.rate.trim(), !extra.available, extra.remote, extra.languages.trim(), extra.btcAccepted, works.some(hasContent)].filter(Boolean).length;
    if (more.open) return <MoreDetailsPage more={more}>
        <DetailsGroup title={t('lkf.talent.work')}>
            <Field label={t('lkf.talent.rate')} id="lkd-rate" value={extra.rate} maxLength={120} autoComplete="off"
                placeholder={t('talent.form.ratePlaceholder')} onChange={(e) => setX('rate', e.target.value)} />
            <Field label={t('lkf.talent.languages')} hint={t('lkd.form.produceHint')} id="lkd-languages" value={extra.languages} maxLength={320}
                autoComplete="off" placeholder={t('lkf.talent.languagesPlaceholder')} onChange={(e) => setX('languages', e.target.value)} />
            <SwitchLine label={t('lkf.talent.available')} note={t('lkf.talent.availableHint')} checked={extra.available} onChange={(on) => setX('available', on)} />
            <SwitchLine label={t('lkf.talent.remote')} checked={extra.remote} onChange={(on) => setX('remote', on)} />
            <SwitchLine label={t('lkf.talent.btc')} checked={extra.btcAccepted} onChange={(on) => setX('btcAccepted', on)} />
        </DetailsGroup>
        <DetailsGroup title={t('lkf.talent.proof')} hint={t('lkf.talent.proofHint', { max: MAX_WORKS })}>
            <WorksField works={works} setWorks={(next) => { setWorks(next); setWorkError(null); }} uploading={uploading} setUploading={setUploading} error={workError} />
        </DetailsGroup>
    </MoreDetailsPage>;

    const fieldProps = (key) => ({
        id: 'lkd-' + key, value: form[key], onChange: (e) => set(key, e.target.value),
        'aria-invalid': errors[key] ? true : undefined, 'aria-describedby': errors[key] ? 'lkd-' + key + '-error' : undefined,
    });
    return <div className="lk-page lkd-form">
        <h1 className="lk-title">{t(editMode ? 'lkd.talent.edit' : 'lkd.talent.add')}</h1>
        <form className="lkd-editor" onSubmit={submit} noValidate>
            {/* First: the photo it's known by, cropped for its page and for lists (as a listing's). */}
            <ExtrasField title={t('lkd.crop.displayPhoto')} note={t('lkd.crop.displayHintTalent')} empty={!photo}
                action={photo ? { label: t('lkd.crop.change'), icon: ImagePlus, busy: busy === 'cover', disabled: !!busy, onClick: () => coverInput.current?.click() } : null}>
                <input ref={coverInput} type="file" accept="image/*" hidden onChange={pickCover} />
                {photo
                    ? <>
                        <PhotoCrops key={photo} src={photo} label={t('lkd.crop.title')}
                            crops={[
                                // As its page shows them (ListingHero): the banner 17px round on a 351px-wide phone; the list's square 10px on 77px.
                                { key: 'banner', label: t('lkd.crop.banner'), hint: t('lkd.crop.hintBanner'), aspect: COVER_ASPECT.talent, frame: coverFrame, radius: 17 / 351, focusY: 46 },
                                { key: 'thumb', label: t('lkd.crop.thumbnail'), hint: t('lkd.crop.hintThumbnail'), aspect: COVER_ASPECT.thumb, frame: thumbFrame, radius: 10 / 77 },
                            ]}
                            onChange={(frames) => { setCoverFrame(frames.banner); setThumbFrame(frames.thumb); }} />
                        <button type="button" className="lkd-cover-remove" onClick={() => setDisplay('')} disabled={!!busy}>
                            <Trash2 strokeWidth={STROKE} aria-hidden="true" />{t('lkd.crop.remove')}</button>
                    </>
                    : <button type="button" className="lkd-cover-add" onClick={() => coverInput.current?.click()} disabled={!!busy}>
                        <ImagePlus strokeWidth={STROKE} aria-hidden="true" />
                        <span>{busy === 'cover' ? t('lkd.crop.uploading') : t('lkd.crop.add')}</span>
                    </button>}
            </ExtrasField>
            <Field label={t('lkd.form.serviceName')} maxLength={80} autoComplete="off" required placeholder={t('talent.form.titlePlaceholder')} {...fieldProps('title')} />
            <FieldError id="lkd-title-error">{errors.title}</FieldError>
            <Field label={t('lkd.list.category')}>
                <select {...fieldProps('category')} required>
                    <option value="">{t('talent.form.chooseCategory')}</option>
                    {TALENT_CATEGORIES.map((c) => <option key={c} value={c}>{t(`talent.categories.${c}`)}</option>)}
                </select>
            </Field>
            <FieldError id="lkd-category-error">{errors.category}</FieldError>
            <Field label={t('talent.form.skillsLabel')} hint={t('lkd.form.produceHint')} maxLength={600} autoComplete="off" {...fieldProps('skills')} />
            <Field as="textarea" label={t('lkd.form.description')} maxLength={3000} placeholder={t('talent.form.aboutPlaceholder')} {...fieldProps('about')} />
            <fieldset className="lkd-choices" id="lkd-workTypes" tabIndex={-1} aria-describedby={errors.workTypes ? 'lkd-workTypes-error' : undefined}>
                <legend>{t('talent.form.workTypesLabel')}</legend>
                {WORK_TYPES.map((w) => <label key={w} className="lkd-filter-check">
                    <input type="checkbox" checked={workTypes.includes(w)} onChange={() => toggleWork(w)} />{t(`talent.workTypes.${w}`)}
                </label>)}
            </fieldset>
            <FieldError id="lkd-workTypes-error">{errors.workTypes}</FieldError>

            <ListingActionsFields fields={ACTION_FIELDS} values={form} onChange={set} open={open} onToggle={toggleGroup} errors={errors} />
            <MoreDetailsRow more={more} count={moreCount} />

            {submitError && <p className="lkd-form-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{submitError}</p>}
            <Btn type="submit" block disabled={!!busy || !!uploading}>{busy === 'saving' ? t('lkd.form.saving') : t(editMode ? 'lkd.form.saveChanges' : 'lkd.form.save')}</Btn>
            {editMode && <Btn variant="secondary" block icon={Trash2} className="lkd-quiet-danger" onClick={() => setConfirmDelete(true)} disabled={!!busy}>
                {t('talent.form.delete')}</Btn>}
        </form>
        {confirmDelete && <BottomSheet title={t('talent.form.delete')} onClose={() => setConfirmDelete(false)}>
            <p className="lkd-sheet-text">{t('talent.form.deleteConfirm')}</p>
            <Btn variant="danger" block icon={Trash2} onClick={remove} disabled={busy === 'deleting'}>{t('lkd.talent.deleteYes')}</Btn>
            <Btn variant="secondary" block onClick={() => setConfirmDelete(false)}>{t('common.cancel', 'Cancel')}</Btn>
        </BottomSheet>}
    </div>;
}
