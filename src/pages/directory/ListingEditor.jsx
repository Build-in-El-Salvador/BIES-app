import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle, Pencil, UserPlus } from 'lucide-react';
import { directoryApi, eventsApi, uploadApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { objectionableMessage } from '../../components/moderation/objectionable';
import { fieldErrorText } from '../../utils/fieldErrors';
import { sectionCategories } from '../../components/directory/categories';
import { connectionFields, connectionOf, runsListing } from '../../components/directory/listingRoles';
import { TeamSheet } from '../../components/directory/ListingTeam';
import { nostrService } from '../../services/nostrService';
import { nostrSigner } from '../../services/nostrSigner';
import { cachedDetail, rememberDetail } from '../../utils/detailCache';
import { listingPage } from '../../utils/detailPages';
import { usePageCrumb } from '../../design/chrome';
import { crumbKey, listingSection } from '../../design/sections';
import { Btn, Empty, Field, GroupBox, Row, StatePage, STROKE } from '../../design/kit';
import { ExtrasField, FieldError, ListingActionsFields, PhotosField, TeamField } from './editorParts';
import { MemberAvatar } from './listingParts';
import '../../design/areas/directory.css';

const MAX_PHOTOS = 11; // the cover and up to 10 more (server: photo + photos[10])
const VENUES = ['restaurant', 'cafe', 'bar'];
const ACTION_FIELDS = ['phone', 'whatsapp', 'email', 'location', 'mapUrl', 'website', 'instagram'];
const GROUP_OF = { phone: 'contact', whatsapp: 'contact', email: 'contact', location: 'location', mapUrl: 'location', website: 'links', instagram: 'links' };
const blank = { name: '', listingType: '', category: '', produce: '', about: '', phone: '', whatsapp: '', email: '', location: '', mapUrl: '', website: '', instagram: '' };

/**
 * Add or edit a business, dining venue or farm: the design study's listing
 * form (Mike's choice, 1 Dec 2026). One column: the name, its category
 * (a venue's type, a farm's produce), the description, "I am the owner",
 * the Listing actions (Contact, Location, Website & socials), Team and
 * Photos, then Save. The server's checks and messages stay: "Did you
 * mean…?" for a name already on BIES, and its field problems.
 *
 * Hours, logo, skills, best for, pricing, languages, bitcoin and farming
 * practices aren't on this form; an edit leaves them as they are.
 *
 * @param {'FARM'|'PROVIDER'} [type] - a new listing's directory
 * @param {'services'|'dining'} [section] - a new business's page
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
    const [form, setForm] = useState(() => ({
        ...blank,
        listingType: dining ? '' : 'service',
        ...(fromEvent ? { name: fromEvent.name || '', mapUrl: fromEvent.mapUrl || '' } : {}),
    }));
    const [photos, setPhotos] = useState(() => (fromEvent?.photo ? [fromEvent.photo] : []));
    const [coverFrame, setCoverFrame] = useState(fromEvent?.coverFrame || '');
    const [owner, setOwner] = useState(false); // "I am the owner"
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
            const gallery = (found.photos || []).filter(Boolean);
            setPhotos(found.photo ? [found.photo, ...gallery.filter((p) => p !== found.photo)] : gallery);
            setCoverFrame(found.photo ? found.coverFrame || '' : '');
            setOwner(connectionOf(found) === 'owner');
        }).catch((err) => {
            if (!cancelled) setLoadError(err.message || t('directory.notFound'));
        }).finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [editMode, id]);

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
                setPhotos((list) => (list.length < MAX_PHOTOS ? [...list, result.url] : list));
            }
        } catch (err) {
            setSubmitError(err.message || t('lkd.form.uploadFailed'));
        } finally {
            setBusy('');
        }
    };
    const changePhotos = (list) => {
        if (list[0] !== photos[0]) setCoverFrame('');
        setPhotos(list);
    };

    const venue = !isFarm && VENUES.includes(form.listingType);
    // Who can say they own it: whoever adds it; on an edit, the member who
    // added it as their own (a recommendation becomes theirs by a claim, from
    // its page; someone who works there isn't its owner).
    const canDeclare = !editMode || (listing && listing.ownerId === user?.id && connectionOf(listing) === 'owner' && !listing.memberUserId);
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
            photo: photos[0] || '',
            coverFrame: photos[0] ? coverFrame : '',
            photos: photos.slice(1),
        };
        if (isFarm) {
            // Produce as written; an edit keeps each product's icon.
            const icons = new Map((listing?.products || []).map((p) => [String(p?.label || '').toLowerCase(), p.icon]));
            data.products = form.produce.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20)
                .map((label) => ({ label: label.slice(0, 60), ...(icons.get(label.toLowerCase()) ? { icon: icons.get(label.toLowerCase()) } : {}) }));
        } else {
            data.category = venue ? form.listingType : form.category;
        }
        if (canDeclare && (!editMode || owner !== (connectionOf(listing) === 'owner'))) Object.assign(data, connectionFields(owner ? 'owner' : 'customer'));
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
        action={{ label: t('directory.backToDirectory'), to: isFarm ? '/farms' : dining ? '/dining' : '/trusted' }} />;
    if (loading) return <div className="lk-page lkd-form"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;
    if (loadError) return <div className="lk-page lkd-form">
        <Empty icon={AlertCircle} title={t('lkd.form.cantEdit')}>{loadError}</Empty>
        <Btn block to={isFarm ? '/farms' : '/trusted'}>{t('directory.backToDirectory')}</Btn>
    </div>;

    const title = editMode ? t(isFarm ? 'lkd.form.editFarm' : 'lkd.form.editListing')
        : t(isFarm ? 'lkd.form.addFarm' : dining ? 'lkd.form.addDining' : 'lkd.form.addService');
    const nameLabel = isFarm ? t('lkd.form.farmName') : editMode ? t('lkd.form.listingName') : dining ? t('lkd.form.venueName') : t('lkd.form.serviceName');
    // A new service is a service; a new dining venue picks its type; an edit can move between them.
    const typeChoices = isFarm ? [] : editMode
        ? [...(flags.services !== false || form.listingType === 'service' ? ['service'] : []), ...(flags.dining !== false || venue ? VENUES : [])]
        : dining ? VENUES : [];
    const busyNow = !!busy;
    const fieldProps = (key) => ({
        id: 'lkd-' + key, value: form[key], onChange: (e) => set(key, e.target.value),
        'aria-invalid': errors[key] ? true : undefined, 'aria-describedby': errors[key] ? 'lkd-' + key + '-error' : undefined,
    });

    return <div className="lk-page lkd-form">
        <h1 className="lk-title">{title}</h1>
        <form className="lkd-editor" onSubmit={submit} noValidate>
            <Field label={nameLabel} name="name" maxLength={120} autoComplete="off" required {...fieldProps('name')} />
            <FieldError id="lkd-name-error">{errors.name}</FieldError>

            {!editMode && matches.length > 0 && differentPlace !== typedName && <section ref={matchesRef} tabIndex={-1} className="lkd-matches" aria-labelledby="lkd-matches-title">
                <h2 id="lkd-matches-title">{t('directory.similar.title')}</h2>
                <p>{fromEvent?.eventId ? t('directory.similar.hintMeetup') : checkFirst ? t('directory.similar.checkFirst') : owner ? t('directory.similar.hintOwn') : t('directory.similar.hint')}</p>
                <GroupBox>{matches.map((m) => <Row key={m.id} title={m.name}
                    meta={[m.location, m.type === 'FARM' ? t('directory.similar.farm') : t('directory.similar.business')].filter(Boolean).join(' · ')}
                    {...(fromEvent?.eventId ? { onClick: () => tagMeetupAt(m) } : { to: `${m.type === 'FARM' ? '/farms' : '/trusted'}/${m.id}${owner ? '' : '?recommend=1'}` })} />)}</GroupBox>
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
                <Field label={t('lkd.form.serviceCategory')}>
                    <select {...fieldProps('category')} required>
                        <option value="">{t('directory.chooseCategory')}</option>
                        {sectionCategories('services').map((c) => <option key={c} value={c}>{t(`directory.categories.${c}`)}</option>)}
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

            <PhotosField photos={photos} max={MAX_PHOTOS} busy={busy === 'photos'} onAdd={addPhotos} onChange={changePhotos} />

            {submitError && <p className="lkd-form-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{submitError}</p>}
            <Btn type="submit" block disabled={busyNow}>{busy === 'saving' ? t('lkd.form.saving') : t(editMode ? 'lkd.form.saveChanges' : 'lkd.form.save')}</Btn>
        </form>
    </div>;
}
