import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, FileText, ImagePlus, Trash2, X } from 'lucide-react';
import { projectsApi, uploadApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { objectionableMessage } from '../../components/moderation/objectionable';
import {
    INDUSTRIES, KIND_REQUIRED, MAX_OPEN, MAX_PHOTOS, OPPORTUNITY_KINDS, STAGES, asWebLink, elSalvadorToday, fullDollars, hasField,
    industryOf, isOpen, isTypeShown, kindsShown, parseDollars, plainText, typesShown,
} from '../../components/opportunities/opportunityOptions';
import { isNativePlatform } from '../../utils/platform';
import { COVER_ASPECT, opportunityFrames } from '../../utils/coverFrame';
import PhotoCrops from '../../components/PhotoCrops';
import { Btn, Empty, Field, Seg, STROKE } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { ExtrasField, FieldError, ListingActionsFields, PhotosField } from '../directory/editorParts';
import { DetailsGroup, MoreDetailsPage, MoreDetailsRow, SwitchLine, useMoreDetails } from '../directory/moreDetails';
import '../../design/areas/directory.css';

const NATIVE = isNativePlatform();
// Investment, business for sale, job, partnership and program: bounties
// and loan requests are retired (older ones still show, and aren't edited here).
const TYPES = typesShown(NATIVE);
const ACTION_FIELDS = ['whatsapp', 'email', 'location', 'website'];
const GROUP_OF = { contact: 'contact', whatsapp: 'contact', email: 'contact', location: 'location', website: 'links', websiteUrl: 'links' };
const PHONE = /^[+0-9\s()-]{1,30}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DECK_TYPES = '.pdf,.ppt,.pptx,application/pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation';
// More details (the old form's fields): what each type has, and the industry and closing day.
const blankExtra = { category: '', stage: '', pay: '', price: '', revenue: '', remote: false, btcAccepted: false, closesOn: '', requiresDeckApproval: true };
const asText = (n) => (n === null || n === undefined || n === 0 ? '' : String(n));
// The fields on the More details page, for its problems.
const MORE_FIELDS = ['category', 'stage', 'pay', 'price', 'revenue', 'closesOn'];

/**
 * Add or edit an opportunity: the design study's listing form (Mike's
 * choice, 1 Dec 2026): the title, its type (and, for a job, partnership or
 * program, its kind, which the server needs), the description, the Listing
 * actions (one way to reach the poster is needed) and photos, then Save. It
 * starts with its display photo (the first of its photos), cropped in the
 * form for its page's banner and its square in lists (PhotoCrops, as a
 * listing's: ListingEditor); the rest are its gallery. An opportunity keeps
 * the type it was posted as.
 * More details (moreDetails.jsx) has the old form's other fields: the
 * industry, what its type has (who a project is looking for and its stage,
 * a business's price and revenue, a job's pay, a program's amount, remote,
 * bitcoin), the closing day and, on the website, a project's pitch deck
 * (the store app leaves decks out, as it does "looking for investors":
 * config/appScope.js).
 */
export default function OpportunityEditor({ editMode = false }) {
    const { t } = useTranslation();
    const { user } = useAuth();
    const navigate = useNavigate();
    const { id } = useParams();
    const [params] = useSearchParams();
    const location = useLocation();
    const [type, setType] = useState(() => (TYPES.includes(params.get('type')) ? params.get('type') : ''));
    const [form, setForm] = useState({ title: '', kind: '', description: '', whatsapp: '', email: '', location: '', website: '' });
    // Its photos: the first is the display photo, whose banner (`coverFrame`)
    // and square in lists (`thumbFrame`) are cropped in the form; the rest, its gallery.
    const [photos, setPhotos] = useState([]);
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
    const [extra, setExtra] = useState(blankExtra);
    // Its closing day as it was: one that has passed can stay, but not be set now.
    const [savedClosesOn, setSavedClosesOn] = useState('');
    const [hasDeck, setHasDeck] = useState(false);
    const [deckFile, setDeckFile] = useState(null);
    const more = useMoreDetails();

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
                    const frames = opportunityFrames(o, saved[0]);
                    setCoverFrame(frames.banner);
                    setThumbFrame(frames.thumb);
                    setExtra({
                        category: o.category ? industryOf(o.category) : '', stage: o.stage || '', pay: o.pay || '',
                        price: asText(o.price), revenue: asText(o.revenue), remote: !!o.remote, btcAccepted: !!o.btcAccepted,
                        closesOn: o.closesOn || '', requiresDeckApproval: o.requiresDeckApproval !== false,
                    });
                    setSavedClosesOn(o.closesOn || '');
                    setHasDeck(!!o.hasDeck);
                    // Posted, but its pitch deck didn't upload (submit, below).
                    if (location.state?.deckFailed) setSubmitError(t('opportunities.form.deckFailed'));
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
    // Another display photo starts as its page and lists show an uncropped one.
    const uncropped = () => { setCoverFrame(''); setThumbFrame(''); };
    const setPhotoList = (list) => {
        if (list[0] !== photos[0]) uncropped();
        setPhotos(list);
    };
    const pickCover = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setBusy('cover');
        setSubmitError('');
        try {
            const { url } = await uploadApi.media(file);
            // In the display photo's place (the one there goes).
            setPhotos((list) => [url, ...list.slice(1).filter((p) => p !== url)]);
            uncropped();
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
        // One on the More details page: there, at that field.
        if (MORE_FIELDS.includes(first)) more.show('lkd-' + first);
        else if (first) focus('lkd-' + (first === 'contact' ? 'whatsapp' : first === 'websiteUrl' ? 'website' : first));
    };
    const setX = (key, value) => {
        setExtra((x) => ({ ...x, [key]: value }));
        if (errors[key]) setErrors((e) => ({ ...e, [key]: '' }));
    };
    const money = (key) => parseDollars(extra[key]);
    const kinds = type && type !== 'investment' ? kindsShown(type, NATIVE) : [];
    // Who a project is looking for: optional, in More details. The store app
    // doesn't offer "Investors", and a project's saved kind stays as it was.
    const projectKinds = type === 'investment' ? kindsShown(type, NATIVE) : [];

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
        else {
            // More details: an amount as typed, and a closing day that hasn't passed (a typed one gets past the calendar).
            const badAmount = ['price', 'revenue'].find((f) => hasField(type, f) && Number.isNaN(money(f)));
            if (badAmount) problems[badAmount] = t('opportunities.form.amountInvalid');
            else if (extra.closesOn && extra.closesOn < elSalvadorToday() && extra.closesOn !== savedClosesOn) problems.closesOn = t('opportunities.form.closesOnPassed');
        }
        if (Object.keys(problems).length) { showProblems(problems); return; }
        const payload = {
            title: form.title.trim(),
            kind: type === 'investment' ? form.kind : kinds.includes(form.kind) ? form.kind : '',
            description: form.description.trim(),
            location: form.location.trim(),
            photos,
            coverFrame: photos[0] ? coverFrame : '',
            thumbFrame: photos[0] ? thumbFrame : '',
            whatsapp: form.whatsapp.trim(),
            email: form.email.trim(),
            websiteUrl: asWebLink(form.website),
            category: extra.category || 'OTHER',
            closesOn: extra.closesOn,
            ...(editMode ? {} : { type }),
        };
        // What its type has. No price (0 too) is "on request"; a project without a stage starts as an idea.
        if (hasField(type, 'stage') && extra.stage) payload.stage = extra.stage;
        if (hasField(type, 'price')) payload.price = money('price') || null;
        if (hasField(type, 'revenue')) payload.revenue = money('revenue');
        if (hasField(type, 'pay')) payload.pay = extra.pay.trim();
        if (hasField(type, 'remote')) payload.remote = extra.remote;
        if (hasField(type, 'btcAccepted')) payload.btcAccepted = extra.btcAccepted;
        // The pitch deck is the website's: the store app leaves decks out.
        if (hasField(type, 'requiresDeckApproval') && !NATIVE) payload.requiresDeckApproval = extra.requiresDeckApproval;
        setBusy('saving');
        try {
            const saved = editMode ? await projectsApi.update(id, payload) : await projectsApi.create(payload);
            if (deckFile && type === 'investment' && !NATIVE) {
                try {
                    await uploadApi.deck(deckFile, saved.id);
                    setDeckFile(null);
                    setHasDeck(true);
                } catch {
                    // The rest is saved. Editing: Save again tries the deck again.
                    // Posting: it's up, and the deck can go up from Edit.
                    if (editMode) { setSubmitError(t('opportunities.form.deckFailedEdit')); return; }
                    navigate(`/opportunities/${saved.id}/edit`, { replace: true, state: { deckFailed: true } });
                    return;
                }
            }
            if (editMode && !location.state?.deckFailed && window.history.state?.idx > 0) navigate(-1);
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
    const extraProps = (key) => ({
        id: 'lkd-' + key, value: extra[key], onChange: (e) => setX(key, e.target.value),
        'aria-invalid': errors[key] ? true : undefined, 'aria-describedby': errors[key] ? 'lkd-' + key + '-error' : undefined,
    });
    const amount = (key, label, hint) => {
        const value = money(key);
        return <>
            <Field label={label} hint={hint} type="text" inputMode="decimal" maxLength={20} placeholder="$0" autoComplete="off" {...extraProps(key)} />
            {value > 999 && <p className="lkd-md-amount">{fullDollars(value)}</p>}
            <FieldError id={'lkd-' + key + '-error'}>{errors[key]}</FieldError>
        </>;
    };
    const deck = type === 'investment' && !NATIVE;
    const moreCount = [extra.category, projectKinds.includes(form.kind), hasField(type, 'stage') && extra.stage, hasField(type, 'pay') && extra.pay.trim(),
        hasField(type, 'price') && extra.price.trim(), hasField(type, 'revenue') && extra.revenue.trim(),
        hasField(type, 'remote') && extra.remote, hasField(type, 'btcAccepted') && extra.btcAccepted, extra.closesOn, deck && (deckFile || hasDeck)]
        .filter(Boolean).length;

    if (more.open) return <MoreDetailsPage more={more}>
        <DetailsGroup title={t(`lkf.opportunity.about.${type || 'none'}`)}>
            <Field label={t('opportunities.industry')}>
                <select {...extraProps('category')}>
                    <option value="">{t('opportunities.form.chooseIndustry')}</option>
                    {INDUSTRIES.map((c) => <option key={c} value={c}>{t(`opportunities.industries.${c}`)}</option>)}
                </select>
            </Field>
            {projectKinds.length > 0 && <Field label={t('opportunities.filters.kind.investment')}>
                <select id="lkd-kind" value={projectKinds.includes(form.kind) ? form.kind : ''} onChange={(e) => set('kind', e.target.value)}>
                    <option value="">{t('lkd.form.chooseOne')}</option>
                    {projectKinds.map((k) => <option key={k} value={k}>{t(`opportunities.kinds.investment.${k}`)}</option>)}
                </select>
            </Field>}
            {hasField(type, 'stage') && <div id="lkd-stage" tabIndex={-1}>
                <span className="lkd-md-label">{t('opportunities.stage')}</span>
                <Seg label={t('opportunities.stage')} items={STAGES.map((s) => [s, t(`opportunities.stages.${s}`)])} value={extra.stage}
                    onChange={(s) => setX('stage', s)} />
            </div>}
            {hasField(type, 'pay') && <Field label={t('opportunities.facts.pay')} maxLength={120} autoComplete="off"
                placeholder={t('opportunities.form.payPlaceholder')} {...extraProps('pay')} />}
            {hasField(type, 'price') && amount('price', t(type === 'program' ? 'opportunities.form.upToLabel' : 'opportunities.form.askingLabel'),
                t(type === 'program' ? 'opportunities.form.upToHint' : 'opportunities.form.askingHint'))}
            {hasField(type, 'revenue') && amount('revenue', t('opportunities.form.revenueLabel'))}
            {hasField(type, 'remote') && <SwitchLine label={t(`opportunities.form.remoteLabel.${type}`)} checked={extra.remote} onChange={(on) => setX('remote', on)} />}
            {hasField(type, 'btcAccepted') && <SwitchLine label={t(`opportunities.form.btcLabel.${type}`)} checked={extra.btcAccepted} onChange={(on) => setX('btcAccepted', on)} />}
        </DetailsGroup>
        <DetailsGroup title={t('lkf.opportunity.closing')} hint={t('opportunities.form.closesHint')}>
            <Field label={t('lkf.opportunity.closesOn')} type="date" min={editMode ? undefined : elSalvadorToday()} {...extraProps('closesOn')} />
            <FieldError id="lkd-closesOn-error">{errors.closesOn}</FieldError>
            {extra.closesOn && <Btn variant="secondary" icon={X} onClick={() => setX('closesOn', '')}>{t('lkf.opportunity.clearDay')}</Btn>}
        </DetailsGroup>
        {deck && <ExtrasField title={t('opportunities.deck.title')} note={t('lkf.opportunity.deckHint')} empty
            action={{ label: t(hasDeck || deckFile ? 'opportunities.form.deckReplace' : 'opportunities.form.deckAdd'), icon: FileText,
                onClick: () => document.getElementById('lkd-deck-file')?.click() }}>
            <input id="lkd-deck-file" type="file" accept={DECK_TYPES} hidden onChange={(e) => { setDeckFile(e.target.files?.[0] || null); e.target.value = ''; }} />
            {deckFile ? <p className="lkd-md-file"><FileText strokeWidth={STROKE} aria-hidden="true" /><span>{t('lkf.opportunity.deckChosen', { name: deckFile.name })}</span>
                <button type="button" className="lkd-md-icon" onClick={() => setDeckFile(null)} aria-label={t('opportunities.form.deckRemove')}>
                    <X strokeWidth={STROKE} aria-hidden="true" /></button></p>
                : hasDeck && <p className="lkd-md-file"><FileText strokeWidth={STROKE} aria-hidden="true" /><span>{t('opportunities.form.deckUploaded')}</span></p>}
            <SwitchLine label={t('opportunities.form.deckAskFirst')} checked={extra.requiresDeckApproval} onChange={(on) => setX('requiresDeckApproval', on)} />
        </ExtrasField>}
    </MoreDetailsPage>;

    const cover = photos[0] || '';
    const gallery = photos.slice(1);
    return <div className="lk-page lkd-form">
        <h1 className="lk-title">{t(editMode ? 'lkd.opportunity.edit' : 'lkd.opportunity.add')}</h1>
        <form className="lkd-editor" onSubmit={submit} noValidate>
            {/* First: the photo it's known by, cropped for its page and for lists (as a listing's). */}
            <ExtrasField title={t('lkd.crop.displayPhoto')} note={t('lkd.crop.displayHintOpportunity')} empty={!cover}
                action={cover ? { label: t('lkd.crop.change'), icon: ImagePlus, busy: busy === 'cover', disabled: !!busy, onClick: () => coverInput.current?.click() } : null}>
                <input ref={coverInput} type="file" accept="image/*" hidden onChange={pickCover} />
                {cover
                    ? <>
                        <PhotoCrops key={cover} src={cover} label={t('lkd.crop.title')}
                            crops={[
                                // As its page shows them (ListingHero): the banner 17px round on a 351px-wide phone; the list's square 10px on 77px.
                                { key: 'banner', label: t('lkd.crop.banner'), hint: t('lkd.crop.hintBanner'), aspect: COVER_ASPECT.opportunity, frame: coverFrame, radius: 17 / 351, focusY: 46 },
                                { key: 'thumb', label: t('lkd.crop.thumbnail'), hint: t('lkd.crop.hintThumbnail'), aspect: COVER_ASPECT.thumb, frame: thumbFrame, radius: 10 / 77 },
                            ]}
                            onChange={(frames) => { setCoverFrame(frames.banner); setThumbFrame(frames.thumb); }} />
                        {/* The next photo, if there is one, becomes the display photo. */}
                        <button type="button" className="lkd-cover-remove" onClick={() => setPhotoList(gallery)} disabled={!!busy}>
                            <Trash2 strokeWidth={STROKE} aria-hidden="true" />{t('lkd.crop.remove')}</button>
                    </>
                    : <button type="button" className="lkd-cover-add" onClick={() => coverInput.current?.click()} disabled={!!busy}>
                        <ImagePlus strokeWidth={STROKE} aria-hidden="true" />
                        <span>{busy === 'cover' ? t('lkd.crop.uploading') : t('lkd.crop.add')}</span>
                    </button>}
            </ExtrasField>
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
            <MoreDetailsRow more={more} count={moreCount} />
            {/* The gallery: the photos after the display photo; any can take its place (the old one comes here). */}
            <PhotosField photos={gallery} max={MAX_PHOTOS - (cover ? 1 : 0)} busy={busy === 'photos'} onAdd={addPhotos}
                onChange={(list) => setPhotoList(cover ? [cover, ...list] : list)}
                onCover={(i) => setPhotoList([gallery[i], cover, ...gallery.filter((_, j) => j !== i)])} />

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
