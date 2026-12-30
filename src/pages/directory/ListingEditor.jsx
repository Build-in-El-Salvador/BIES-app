import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle, ImagePlus, Pencil, Trash2, UserPlus } from 'lucide-react';
import { directoryApi, eventsApi, uploadApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { objectionableMessage } from '../../components/moderation/objectionable';
import { fieldErrorText } from '../../utils/fieldErrors';
import { categoryLabel, categorySection, sectionCategories } from '../../components/directory/categories';
import { connectionFields, connectionOf, runsListing } from '../../components/directory/listingRoles';
import { TeamSheet } from '../../components/directory/ListingTeam';
import { nostrService } from '../../services/nostrService';
import { nostrSigner } from '../../services/nostrSigner';
import { cachedDetail, rememberDetail } from '../../utils/detailCache';
import { listingPage } from '../../utils/detailPages';
import { usePageCrumb } from '../../design/chrome';
import { crumbKey, listingSection } from '../../design/sections';
import { getAssetUrl } from '../../utils/assets';
import ImageCropModal from '../../components/ImageCropModal';
import PhotoCrops from '../../components/PhotoCrops';
import { COVER_ASPECT } from '../../utils/coverFrame';
import { Btn, Empty, Field, GroupBox, Row, StatePage, STROKE } from '../../design/kit';
import { ExtrasField, FieldError, ListingActionsFields, PhotosField, TeamField } from './editorParts';
import { CheckList, DetailsGroup, listOf, listText, MoreDetailsPage, MoreDetailsRow, SwitchLine, useMoreDetails } from './moreDetails';
import { MemberAvatar } from './listingParts';
import { getProduceIcon, PRODUCE_ICON_KEYS } from './produceIcons';
import '../../design/areas/directory.css';

const MAX_PHOTOS = 10; // besides the display photo (server: photo + photos[10])
const VENUES = ['restaurant', 'cafe', 'bar'];
const ACTION_FIELDS = ['phone', 'whatsapp', 'email', 'location', 'mapUrl', 'website', 'instagram'];
const GROUP_OF = { phone: 'contact', whatsapp: 'contact', email: 'contact', location: 'location', mapUrl: 'location', website: 'links', instagram: 'links' };
const blank = { name: '', listingType: '', category: '', produce: '', about: '', phone: '', whatsapp: '', email: '', location: '', mapUrl: '', website: '', instagram: '' };
// More details (the old form's fields the study's form leaves out).
const blankExtra = { hours: '', languages: '', skills: '', bestFor: '', pricing: '', btcAccepted: false };
const PRACTICES = ['regenerative', 'rotational-grazing', 'no-gmo-feed', 'animal-welfare'];
const MAX_PRODUCTS = 20;
/** The produce as typed: each product once, as the server takes them. */
const productsOf = (text) => {
    const seen = new Set();
    return text.split(',').map((s) => s.trim().slice(0, 60)).filter((label) => {
        const key = label.toLowerCase();
        if (!label || seen.has(key)) return false;
        seen.add(key);
        return true;
    }).slice(0, MAX_PRODUCTS);
};

/**
 * Add or edit a business, dining venue or farm: the design study's listing
 * form (Mike's choice, 1 Dec 2026). One column: the name, its category
 * (a venue's type, a farm's produce), the description, "I am the owner",
 * the Listing actions (Contact, Location, Website & socials), Team and
 * Photos, then Save. The server's checks and messages stay: "Did you
 * mean…?" for a name already on BIES, and its field problems.
 *
 * One more row, More details, opens a page of the old form's other fields
 * (moreDetails.jsx): opening hours, languages, bitcoin, a service's skills,
 * best for and price range, a farm's practices and product icons, the
 * logo, and "I work there".
 *
 * @param {'FARM'|'PROVIDER'} [type] - a new listing's directory
 * @param {'services'|'dining'|'health'} [section] - a new business's page
 * @param {boolean} [editMode]
 */
export default function ListingEditor({ type: typeProp, section = 'services', editMode = false }) {
    const { t } = useTranslation();
    const { user, isAdmin } = useAuth();
    const { flags } = useFeatureFlags();
    const navigate = useNavigate();
    const { id } = useParams();
    // Added from a meetup proposed at a place not on BIES: its name, map link
    // and photo to start with, and the meetup is tagged as being here after.
    const routeState = useLocation().state;
    const fromEvent = editMode ? null : routeState?.fromEvent || null;
    const [type, setType] = useState(typeProp || 'FARM');
    const isFarm = type === 'FARM';
    const dining = !isFarm && section === 'dining';
    const health = !isFarm && section === 'health';
    const [form, setForm] = useState(() => ({
        ...blank,
        listingType: dining ? '' : 'service',
        ...(fromEvent ? { name: fromEvent.name || '', mapUrl: fromEvent.mapUrl || '' } : {}),
    }));
    // The display photo (the listing's `photo`): its banner (`coverFrame`) and
    // its square in lists (`thumbFrame`) are cropped in the form (PhotoCrops).
    const [cover, setCover] = useState(fromEvent?.photo || '');
    const [coverFrame, setCoverFrame] = useState(fromEvent?.coverFrame || '');
    const [thumbFrame, setThumbFrame] = useState(fromEvent?.thumbFrame || '');
    const coverInput = useRef(null);
    const [photos, setPhotos] = useState([]); // the gallery, besides it
    // How the member who adds it is connected to it: 'owner' ("I am the
    // owner"), 'staff' ("I work there", in More details) or 'customer'.
    const [connection, setConnection] = useState('customer');
    const owner = connection === 'owner';
    const setOwner = (on) => setConnection(on ? 'owner' : 'customer');
    const [extra, setExtra] = useState(blankExtra);
    const [logo, setLogo] = useState('');
    const [logoError, setLogoError] = useState('');
    const [cropImage, setCropImage] = useState(null); // the logo picked, to crop
    const logoInput = useRef(null);
    const [practices, setPractices] = useState([]);
    const [productIcons, setProductIcons] = useState({}); // a product's label, lower case → its icon
    const more = useMoreDetails();
    const [team, setTeam] = useState([]); // a new listing's team, added once it's saved
    const [listing, setListing] = useState(null); // the one being edited
    // Editing: the crumb names what it is (a café's edit page is in Dining).
    const place = listingSection(listing, (flag) => flags[flag] !== false);
    usePageCrumb(place ? crumbKey(place) : null);
    const [loading, setLoading] = useState(editMode);
    const [loadError, setLoadError] = useState('');
    const [open, setOpen] = useState(() => new Set());
    const [errors, setErrors] = useState({});
    const [submitError, setSubmitError] = useState('');
    const [busy, setBusy] = useState('');
    const [submitted, setSubmitted] = useState(false);
    const [teamSheet, setTeamSheet] = useState(false);
    // Listings already on BIES with a name like this one: "Did you mean…?"
    const [matches, setMatches] = useState([]);
    const [checkFirst, setCheckFirst] = useState(false);
    const [differentPlace, setDifferentPlace] = useState('');
    const matchesRef = useRef(null);
    const typedName = form.name.trim();

    useEffect(() => {
        setCheckFirst(false);
        if (editMode || typedName.length < 3) { setMatches([]); return undefined; }
        let cancelled = false;
        const timer = setTimeout(() => {
            directoryApi.similar(typedName)
                .then((result) => { if (!cancelled) setMatches(result?.data || []); })
                .catch(() => { if (!cancelled) setMatches([]); });
        }, 350);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [typedName, editMode]);

    // Edit: the listing, if it's this member's to edit (the API checks too).
    useEffect(() => {
        if (!editMode) return undefined;
        let cancelled = false;
        directoryApi.get(id).then((result) => {
            const found = result?.data || result;
            if (cancelled) return;
            if (!isAdmin && found.ownerId !== user?.id && found.memberUserId !== user?.id) {
                setLoadError(t('directory.notYoursToEdit'));
                return;
            }
            setListing(found);
            setType(found.type === 'PROVIDER' ? 'PROVIDER' : 'FARM');
            setForm({
                name: found.name || '',
                listingType: VENUES.includes(found.category) ? found.category : 'service',
                category: VENUES.includes(found.category) ? '' : found.category || '',
                produce: (found.products || []).map((p) => p?.label).filter(Boolean).join(', '),
                about: found.about || '',
                phone: found.phone || '', whatsapp: found.whatsapp || '', email: found.email || '',
                location: found.location || '', mapUrl: found.mapUrl || '',
                website: found.website || '', instagram: found.instagram || '',
            });
            setCover(found.photo || '');
            setPhotos((found.photos || []).filter((p) => p && p !== found.photo));
            setCoverFrame(found.photo ? found.coverFrame || '' : '');
            setThumbFrame(found.photo ? found.thumbFrame || '' : '');
            setConnection(connectionOf(found));
            setExtra({
                hours: found.hours || '', languages: listText(found.languages), skills: listText(found.skills),
                bestFor: found.bestFor || '', pricing: found.pricing || '', btcAccepted: !!found.btcAccepted,
            });
            setLogo(found.logo || '');
            setPractices((Array.isArray(found.practices) ? found.practices : []).filter((p) => PRACTICES.includes(p)));
            setProductIcons(Object.fromEntries((found.products || []).filter((p) => p?.label && p.icon)
                .map((p) => [String(p.label).toLowerCase(), p.icon])));
        }).catch((err) => {
            if (!cancelled) setLoadError(err.message || t('directory.notFound'));
        }).finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [editMode, id]);

    const set = (key, value) => {
        setForm((f) => ({ ...f, [key]: value }));
        if (errors[key]) setErrors((e) => ({ ...e, [key]: '' }));
    };
    const setX = (key, value) => setExtra((x) => ({ ...x, [key]: value }));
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
                setPhotos((list) => (list.length < MAX_PHOTOS ? [...list, result.url] : list));
            }
        } catch (err) {
            setSubmitError(err.message || t('lkd.form.uploadFailed'));
        } finally {
            setBusy('');
        }
    };
    // A new display photo starts as the page and lists show an uncropped one.
    const setDisplay = (url) => {
        setCover(url);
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
            setSubmitError(err.message || t('lkd.form.uploadFailed'));
        } finally {
            setBusy('');
        }
    };
    // A gallery photo made the display photo: the old one goes to the gallery.
    const useAsCover = (i) => {
        setPhotos((list) => [...(cover ? [cover] : []), ...list.filter((_, j) => j !== i)].slice(0, MAX_PHOTOS));
        setDisplay(photos[i]);
    };
    // The logo: picked, cropped round (as events hosted as the listing show it), uploaded.
    const pickLogo = (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) setCropImage(URL.createObjectURL(file));
    };
    const cropDone = async (file) => {
        URL.revokeObjectURL(cropImage);
        setCropImage(null);
        setBusy('logo');
        setLogoError('');
        try {
            const result = await uploadApi.media(file);
            setLogo(result.url);
        } catch (err) {
            setLogoError(err.message || t('lkd.form.uploadFailed'));
        } finally {
            setBusy('');
        }
    };
    const cropCancel = () => {
        URL.revokeObjectURL(cropImage);
        setCropImage(null);
    };

    const venue = !isFarm && VENUES.includes(form.listingType);
    // Who can say they own it or work there: whoever adds it; on an edit,
    // the member who added it as their own business or as someone who works
    // there, who can switch between the two (a recommendation becomes theirs
    // by a claim, from its page), while no other member is linked to run it.
    const canDeclare = !editMode || (listing && listing.ownerId === user?.id && !!listing.isOwnBusiness && !listing.memberUserId);
    const runs = editMode ? !!listing && (runsListing(listing, user?.id) || isAdmin) : owner;

    const payload = () => {
        const website = form.website.trim();
        const data = {
            type,
            name: form.name.trim(),
            about: form.about.trim(),
            phone: form.phone.trim(), whatsapp: form.whatsapp.trim(), email: form.email.trim(),
            location: form.location.trim(), mapUrl: form.mapUrl.trim(),
            website: website && !/^https?:\/\//i.test(website) ? `https://${website}` : website,
            instagram: form.instagram.trim(),
            photo: cover,
            coverFrame: cover ? coverFrame : '',
            thumbFrame: cover ? thumbFrame : '',
            photos,
            logo,
            hours: extra.hours.trim(),
            languages: listOf(extra.languages, 20, 20),
            btcAccepted: extra.btcAccepted,
        };
        if (isFarm) {
            // Produce as written, each with the icon picked in More details.
            data.products = productsOf(form.produce).map((label) => {
                const icon = productIcons[label.toLowerCase()];
                return { label, ...(icon ? { icon } : {}) };
            });
            data.practices = practices;
        } else {
            data.category = venue ? form.listingType : form.category;
            data.skills = listOf(extra.skills, 20, 60);
            data.bestFor = extra.bestFor.trim();
            data.pricing = extra.pricing.trim();
        }
        if (canDeclare && (!editMode || connection !== connectionOf(listing))) Object.assign(data, connectionFields(connection));
        return data;
    };

    const detailPath = (l) => (l.type === 'PROVIDER' ? `/trusted/${l.id}` : `/farms/${l.id}`);
    const mirrorFromDevice = (l) => {
        if (l.status !== 'active' || l.nostrListingEventId || !nostrSigner.signsOnDevice) return;
        try {
            nostrService.publishDirectoryListing({ id: l.id, type: l.type, name: l.name, about: l.about, photo: l.photo, location: l.location, products: l.products, skills: l.skills }).catch(() => {});
        } catch { /* non-blocking */ }
    };
    const tagMeetupAt = async (l) => {
        setSubmitError('');
        setBusy('tagging');
        try {
            await eventsApi.update(fromEvent.eventId, { venueListingId: l.id });
            navigate(`/events/${fromEvent.eventId}`, { replace: true });
        } catch (err) {
            setSubmitError(err?.message || t('events.propose.failed'));
            setBusy('');
        }
    };
    const focus = (fieldId) => requestAnimationFrame(() => {
        const el = document.getElementById(fieldId);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.focus({ preventScroll: true });
    });

    const submit = async (e, asDifferentPlace = false) => {
        e?.preventDefault();
        setSubmitError('');
        const problems = {};
        if (!form.name.trim()) problems.name = t('directory.nameRequired');
        else if (!isFarm && !venue && (!form.listingType || dining)) problems.listingType = t('lkd.form.typeRequired');
        else if (!isFarm && !venue && !form.category) problems.category = t('directory.categoryRequired');
        setErrors(problems);
        const first = Object.keys(problems)[0];
        if (first) { focus('lkd-' + first); return; }
        setBusy('saving');
        try {
            const data = { ...payload(), ...(!editMode && (asDifferentPlace || differentPlace === typedName) ? { notADuplicate: true } : {}) };
            if (editMode) {
                const saved = await directoryApi.update(id, data);
                const l = saved?.data || saved;
                mirrorFromDevice(l);
                const [key] = listingPage(l.id);
                if (cachedDetail(key)) rememberDetail(key, { ...cachedDetail(key), ...l });
                if (window.history.state?.idx > 0) navigate(-1);
                else navigate(detailPath(l), { replace: true });
                return;
            }
            const created = await directoryApi.create(data);
            const l = created?.data || created;
            // The team picked here, now that there's a listing to add them to.
            if (owner) for (const m of team) await directoryApi.addTeamMember(l.id, m.id).catch(() => {});
            if (fromEvent?.eventId) await eventsApi.update(fromEvent.eventId, { venueListingId: l.id }).catch(() => {});
            if (l.status !== 'active') { setSubmitted(true); window.scrollTo(0, 0); return; }
            mirrorFromDevice(l);
            navigate(fromEvent?.eventId ? `/events/${fromEvent.eventId}` : detailPath(l), { replace: true });
        } catch (err) {
            if (err.data?.reason === 'similar') {
                // Already on BIES by another spelling: "Did you mean…?" first.
                setMatches(err.data.similar || []);
                setDifferentPlace('');
                setCheckFirst(true);
                requestAnimationFrame(() => {
                    matchesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    matchesRef.current?.focus({ preventScroll: true });
                });
                return;
            }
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
            setSubmitError(objectionableMessage(t, err) || (details.length ? fieldErrorText(t, details) : err.message || t('lkd.form.saveFailed')));
        } finally {
            setBusy('');
        }
    };

    if (submitted) return <StatePage title={t('directory.submittedTitle')} icon={CheckCircle} tone="leaf" body={t('directory.submittedForReview')}
        action={{ label: t('directory.backToDirectory'), to: isFarm ? '/farms' : dining || health ? '/' + section : '/trusted' }} />;
    if (loading) return <div className="lk-page lkd-form"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;
    if (loadError) return <div className="lk-page lkd-form">
        <Empty icon={AlertCircle} title={t('lkd.form.cantEdit')}>{loadError}</Empty>
        <Btn block to={isFarm ? '/farms' : '/trusted'}>{t('directory.backToDirectory')}</Btn>
    </div>;

    const products = isFarm ? productsOf(form.produce) : [];
    const filled = (v) => !!String(v || '').trim();
    const moreCount = [extra.hours, extra.languages, logo, ...(isFarm ? [] : [!venue && extra.skills, extra.bestFor, extra.pricing])].filter(filled).length
        + [extra.btcAccepted, isFarm && practices.length, isFarm && products.some((p) => productIcons[p.toLowerCase()]), canDeclare && connection === 'staff']
            .filter(Boolean).length;
    const extraProps = (key) => ({ id: 'lkd-' + key, value: extra[key], onChange: (e) => setX(key, e.target.value) });

    if (more.open) return <MoreDetailsPage more={more}>
        <DetailsGroup title={t('lkf.listing.visiting')}>
            <Field label={t('lkf.listing.hours')} placeholder={t('lkf.listing.hoursPlaceholder')} maxLength={200} autoComplete="off" {...extraProps('hours')} />
            <Field label={t('lkf.listing.languages')} hint={t('lkd.form.produceHint')} placeholder={t('lkf.listing.languagesPlaceholder')}
                maxLength={300} autoComplete="off" {...extraProps('languages')} />
            <SwitchLine label={t('lkf.listing.btc')} checked={extra.btcAccepted} onChange={(on) => setX('btcAccepted', on)} />
        </DetailsGroup>
        {!isFarm && <DetailsGroup title={t(venue ? 'lkf.listing.venue' : 'lkf.listing.service')}>
            {!venue && <Field label={t('lkf.listing.skills')} hint={t('lkd.form.produceHint')} placeholder={t('lkf.listing.skillsPlaceholder')}
                maxLength={600} autoComplete="off" {...extraProps('skills')} />}
            <Field label={t('lkf.listing.bestFor')} placeholder={t('lkf.listing.bestForPlaceholder')} maxLength={200} autoComplete="off" {...extraProps('bestFor')} />
            <Field label={t('lkf.listing.pricing')} hint={t('lkf.listing.pricingHint')} placeholder="$$" maxLength={200} autoComplete="off" {...extraProps('pricing')} />
        </DetailsGroup>}
        {isFarm && <DetailsGroup title={t('lkf.listing.farm')}>
            <CheckList legend={t('lkf.listing.practices')} options={PRACTICES.map((p) => [p, t('lkf.listing.practice.' + p)])}
                value={practices} onChange={setPractices} />
        </DetailsGroup>}
        {isFarm && <DetailsGroup title={t('lkf.listing.icons')} hint={t(products.length ? 'lkf.listing.iconsHint' : 'lkf.listing.iconsNone')}>
            {products.map((label) => {
                const key = label.toLowerCase();
                const Icon = getProduceIcon({ label, icon: productIcons[key] });
                return <div key={key} className="lkd-md-product">
                    <Icon strokeWidth={STROKE} aria-hidden="true" />
                    <Field label={label}>
                        <select value={productIcons[key] || ''} aria-label={t('lkf.listing.iconFor', { product: label })}
                            onChange={(e) => setProductIcons((m) => ({ ...m, [key]: e.target.value }))}>
                            <option value="">{t('directory.iconAuto')}</option>
                            {PRODUCE_ICON_KEYS.map((k) => <option key={k} value={k}>{t(`directory.produce.${k}`)}</option>)}
                        </select>
                    </Field>
                </div>;
            })}
        </DetailsGroup>}
        <ExtrasField title={t('lkf.listing.logo')} note={t('lkf.listing.logoHint')} empty={!logo}
            action={{ label: t(logo ? 'lkf.listing.changeLogo' : 'lkf.listing.addLogo'), icon: ImagePlus, busy: busy === 'logo', disabled: !!busy, onClick: () => logoInput.current?.click() }}>
            <input ref={logoInput} type="file" accept="image/*" hidden onChange={pickLogo} />
            {logo && <div className="lkd-md-logo">
                <img src={getAssetUrl(logo)} alt="" />
                <Btn variant="secondary" icon={Trash2} onClick={() => setLogo('')} disabled={!!busy}>{t('lkf.listing.removeLogo')}</Btn>
            </div>}
            <FieldError id="lkd-logo-error">{logoError}</FieldError>
        </ExtrasField>
        {canDeclare && <DetailsGroup title={t('lkf.listing.connection')}>
            <SwitchLine label={t('lkf.listing.staff')} note={t('lkf.listing.staffHint')} checked={connection === 'staff'}
                onChange={(on) => setConnection(on ? 'staff' : 'customer')} />
        </DetailsGroup>}
        {cropImage && <ImageCropModal imageSrc={cropImage} aspect={1} shape="round" onCrop={cropDone} onCancel={cropCancel} />}
    </MoreDetailsPage>;

    const title = editMode ? t(isFarm ? 'lkd.form.editFarm' : 'lkd.form.editListing')
        : t(isFarm ? 'lkd.form.addFarm' : dining ? 'lkd.form.addDining' : health ? 'lkd.form.addHealth' : 'lkd.form.addService');
    const nameLabel = isFarm ? t('lkd.form.farmName') : editMode ? t('lkd.form.listingName') : dining ? t('lkd.form.venueName')
        : health ? t('lkd.form.healthName') : t('lkd.form.serviceName');
    // A new service is a service; a new dining venue picks its type; an edit can move between them.
    const typeChoices = isFarm ? [] : editMode
        ? [...(flags.services !== false || form.listingType === 'service' ? ['service'] : []), ...(flags.dining !== false || venue ? VENUES : [])]
        : dining ? VENUES : [];
    // A service's category: a new one's from its own section, Services or
    // Health; an edit can move between the two, as between those and Dining.
    const categoryGroups = editMode
        ? ['services', 'health'].filter((s) => flags[s] !== false || categorySection(form.category) === s)
        : [health ? 'health' : 'services'];
    const categoryOption = (c) => <option key={c} value={c}>{categoryLabel(t, c)}</option>;
    const busyNow = !!busy;
    const fieldProps = (key) => ({
        id: 'lkd-' + key, value: form[key], onChange: (e) => set(key, e.target.value),
        'aria-invalid': errors[key] ? true : undefined, 'aria-describedby': errors[key] ? 'lkd-' + key + '-error' : undefined,
    });

    return <div className="lk-page lkd-form">
        <h1 className="lk-title">{title}</h1>
        <form className="lkd-editor" onSubmit={submit} noValidate>
            {/* First: the photo the listing is known by, cropped for its page and for lists. */}
            <ExtrasField title={t('lkd.crop.displayPhoto')} note={t('lkd.crop.displayHint')} empty={!cover}
                action={cover ? { label: t('lkd.crop.change'), icon: ImagePlus, busy: busy === 'cover', disabled: busyNow, onClick: () => coverInput.current?.click() } : null}>
                <input ref={coverInput} type="file" accept="image/*" hidden onChange={pickCover} />
                {cover
                    ? <>
                        <PhotoCrops src={cover} label={t('lkd.crop.title')}
                            crops={[
                                // As the page shows them: the banner 17px round on a 351px-wide phone, the thumbnail 10px on 70px.
                                { key: 'banner', label: t('lkd.crop.banner'), hint: t('lkd.crop.hintBanner'), aspect: COVER_ASPECT.listingBanner, frame: coverFrame, radius: 17 / 351, focusY: 46 },
                                { key: 'thumb', label: t('lkd.crop.thumbnail'), hint: t('lkd.crop.hintThumbnail'), aspect: COVER_ASPECT.thumb, frame: thumbFrame, radius: 10 / 70 },
                            ]}
                            onChange={(frames) => { setCoverFrame(frames.banner); setThumbFrame(frames.thumb); }} />
                        <button type="button" className="lkd-cover-remove" onClick={() => setDisplay('')} disabled={busyNow}>
                            <Trash2 strokeWidth={STROKE} aria-hidden="true" />{t('lkd.crop.remove')}</button>
                    </>
                    : <button type="button" className="lkd-cover-add" onClick={() => coverInput.current?.click()} disabled={busyNow}>
                        <ImagePlus strokeWidth={STROKE} aria-hidden="true" />
                        <span>{busy === 'cover' ? t('lkd.crop.uploading') : t('lkd.crop.add')}</span>
                    </button>}
            </ExtrasField>
            <Field label={nameLabel} name="name" maxLength={120} autoComplete="off" required {...fieldProps('name')} />
            <FieldError id="lkd-name-error">{errors.name}</FieldError>

            {!editMode && matches.length > 0 && differentPlace !== typedName && <section ref={matchesRef} tabIndex={-1} className="lkd-matches" aria-labelledby="lkd-matches-title">
                <h2 id="lkd-matches-title">{t('directory.similar.title')}</h2>
                <p>{fromEvent?.eventId ? t('directory.similar.hintMeetup') : checkFirst ? t('directory.similar.checkFirst') : owner ? t('directory.similar.hintOwn') : connection === 'staff' ? t('directory.similar.hintStaff') : t('directory.similar.hint')}</p>
                <GroupBox>{matches.map((m) => <Row key={m.id} title={m.name}
                    meta={[m.location, m.type === 'FARM' ? t('directory.similar.farm') : t('directory.similar.business')].filter(Boolean).join(' · ')}
                    {...(fromEvent?.eventId ? { onClick: () => tagMeetupAt(m) } : { to: `${m.type === 'FARM' ? '/farms' : '/trusted'}/${m.id}${connection !== 'customer' ? '' : '?recommend=1'}` })} />)}</GroupBox>
                <Btn variant="secondary" block onClick={() => { setDifferentPlace(typedName); if (checkFirst) submit(null, true); }}>
                    {checkFirst ? t('directory.similar.differentAdd') : t('directory.similar.different')}</Btn>
            </section>}

            {typeChoices.length > 0 && <>
                <Field label={t('lkd.form.listingType')}>
                    <select {...fieldProps('listingType')} required>
                        <option value="">{t('lkd.form.chooseType')}</option>
                        {typeChoices.map((v) => <option key={v} value={v}>{t(v === 'service' ? 'lkd.form.service' : 'lkd.venue.' + v)}</option>)}
                    </select>
                </Field>
                <FieldError id="lkd-listingType-error">{errors.listingType}</FieldError>
            </>}
            {!isFarm && !venue && !dining && <>
                <Field label={t(health ? 'lkd.form.healthKind' : 'lkd.form.serviceCategory')}>
                    <select {...fieldProps('category')} required>
                        <option value="">{t(health ? 'lkd.form.chooseType' : 'directory.chooseCategory')}</option>
                        {categoryGroups.length > 1
                            ? categoryGroups.map((s) => <optgroup key={s} label={t('lk.sections.' + s)}>{sectionCategories(s).map(categoryOption)}</optgroup>)
                            : sectionCategories(categoryGroups[0] || 'services').map(categoryOption)}
                    </select>
                </Field>
                <FieldError id="lkd-category-error">{errors.category}</FieldError>
            </>}
            {isFarm && <Field label={t('lkd.form.produce')} hint={t('lkd.form.produceHint')} maxLength={600} autoComplete="off" {...fieldProps('produce')} />}
            <Field as="textarea" label={t('lkd.form.description')} maxLength={5000} {...fieldProps('about')} />

            {canDeclare && <label className="lk-check-field">
                <input type="checkbox" checked={owner} onChange={(e) => setOwner(e.target.checked)} />
                <span>{t(isFarm ? 'lkd.form.ownFarm' : 'lkd.form.owner')}<small>{t(isFarm ? 'lkd.form.ownFarmHint' : 'lkd.form.ownerHint')}</small></span>
            </label>}

            <ListingActionsFields fields={ACTION_FIELDS} values={form} onChange={set} open={open} onToggle={toggleGroup} errors={errors} />
            <MoreDetailsRow more={more} count={moreCount} />

            {/* Team: whoever runs it picks it (once it's saved, straight away). */}
            {editMode && runs && listing && <ExtrasField title={t('directory.team.title')} note={t('lkd.form.teamHint')} empty={!(listing.team || []).length}
                action={{ label: t((listing.team || []).length ? 'lkd.team.edit' : 'lkd.team.add'), icon: (listing.team || []).length ? Pencil : UserPlus, onClick: () => setTeamSheet(true) }}>
                {(listing.team || []).length > 0 && <div className="lkd-team-chips">{listing.team.map((m) =>
                    <span key={m.userId}><MemberAvatar person={m.user} /><span>{m.user?.profile?.name || t('directory.ownership.aMember')}</span></span>)}</div>}
            </ExtrasField>}
            {!editMode && (owner ? <TeamField team={team} onChange={setTeam} exclude={[user?.id]} />
                : <ExtrasField title={t('directory.team.title')} note={t(isFarm ? 'lkd.form.teamOwnerOnlyFarm' : 'lkd.form.teamOwnerOnly')}
                    action={{ label: t('lkd.team.add'), icon: UserPlus, disabled: true }} />)}
            {teamSheet && listing && <TeamSheet listing={listing} user={user} onClose={() => setTeamSheet(false)}
                onChanged={() => directoryApi.get(id).then((r) => setListing(r?.data || r)).catch(() => {})} />}

            <PhotosField photos={photos} max={MAX_PHOTOS} busy={busy === 'photos'} onAdd={addPhotos} onChange={setPhotos} onCover={useAsCover} />

            {submitError && <p className="lkd-form-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{submitError}</p>}
            <Btn type="submit" block disabled={busyNow}>{busy === 'saving' ? t('lkd.form.saving') : t(editMode ? 'lkd.form.saveChanges' : 'lkd.form.save')}</Btn>
        </form>
    </div>;
}
