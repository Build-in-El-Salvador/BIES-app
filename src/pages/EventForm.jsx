import { getAssetUrl } from '../utils/assets';
import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CalendarDays, CalendarPlus, Camera, ChevronRight, Clock, Download, ImagePlus, LayoutTemplate, Link2, Loader2, MapPin, Move, Plus, Share2, Ticket, Trash2, Users, X } from 'lucide-react';
import { directoryApi, eventsApi, uploadApi } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { fromFormFields, toFormFields, whenShort } from '../utils/eventFormat';
import { startCheck } from '../components/events/eventRsvp';
import { dateChip, editScope, fitRepeat, repeatChoiceLabel, repeatChoices, repeatLabel, scopeTitle } from '../utils/eventRepeat';
import RichTextEditor from '../components/RichTextEditor';
import MemberSearchSelect from '../components/MemberSearchSelect';
import PartnerPicker from '../components/events/PartnerPicker';
import CoverPhoto from '../components/CoverPhoto';
import { useCoverFramer } from '../components/CoverFramer';
import PhotoCrops from '../components/PhotoCrops';
import DateScopeSheet from '../components/events/DateScopeSheet';
import ShareCardPreview from '../components/events/ShareCardPreview';
import { cardDate, SHARE_ASPECT, SHARE_SHADE, shareFormat } from '../utils/shareCard';
import { CARD_SHADE, COVER_ASPECT, focusOf, parseFrame } from '../utils/coverFrame';
import { ticketsOnly } from '../utils/storeBuild';
import { Btn, Empty, Field, PageTitle, Seg, STROKE, Switch, Tag } from '../design/kit';
import { MemberAvatar } from './directory/listingParts';
import { kindOf } from './events/CreateEvent';
import '../design/areas/events.css';

/**
 * Adding or editing an event (/events/create, /events/edit/:id). Who hosts
 * it (me, or a business or farm I run or am on the team of: BIES's own
 * page makes it a BIES event), its cover and words, when (El Salvador
 * time) and where, the ticket link and price line (the app doesn't sell
 * tickets), co-hosts and sponsors, and who can see it. It can repeat (every
 * week, every other week, a weekday of every month), until a last day or
 * for good: a new one's dates here are its first. Editing one, the form
 * shows its next date as it is; saving a change to that date's time,
 * title, words or place asks whether it's for that date only or for it and
 * every date after (DateScopeSheet). How it repeats is for every date.
 * Its link preview (what WhatsApp shows when it's shared) is shown as it
 * will look, and its cover can be positioned for it.
 */

// Cowork was retired on 1 Dec 2026; older cowork events still show their kind.
const KINDS = ['NETWORKING', 'MEETUP', 'WORKSHOP', 'CONFERENCE', 'HACKATHON', 'DEMO_DAY', 'HEALTH_FITNESS', 'FOOD_DRINK', 'EXCURSION', 'OTHER'];
const VISIBILITIES = ['PUBLIC', 'PRIVATE', 'DRAFT'];
// What only the host side changes (a co-host edits the rest): the server says the same.
const HOST_ONLY = ['showHostedBy', 'ticketUrl', 'bitcoinUrl', 'priceLabel', 'hostListingId', 'partners', 'guestList', 'visibility', 'isOnline', 'onlineUrl', 'cardImage', 'cardFrame'];

const EMPTY = {
    galleryPhotos: [], showHostedBy: true, hostListingId: '', thumbnail: '', coverFrame: '', thumbFrame: '', shareFrame: '', cardImage: '', cardFrame: '', title: '', category: 'NETWORKING', description: '',
    startDate: '', startTime: '19:00', endDate: '', endTime: '', repeat: '', repeatUntil: '',
    online: false, locationName: '', locationAddress: '', locationMapUrl: '', onlineUrl: '',
    ticketUrl: '', bitcoinUrl: '', priceLabel: '', visibility: 'PUBLIC',
};

/** An event's co-hosts and sponsors as the picker holds them. */
const pickerValue = (partners = []) => partners.map((p) => ({
    role: p.role, kind: p.kind, userId: p.userId, listingId: p.listingId, listingType: p.listingType,
    name: p.name, image: p.image, url: p.url,
}));

/** …and as the API takes them. */
const partnersPayload = (value) => value.map((p) => (p.kind === 'member' ? { role: p.role, userId: p.userId }
    : p.kind === 'listing' ? { role: p.role, listingId: p.listingId }
        : { role: p.role, name: p.name, logo: p.image || '', url: p.url || '' }));

const withHttps = (url) => { const u = (url || '').trim(); return u && !/^https?:\/\//i.test(u) ? `https://${u}` : u; };

export default function EventForm() {
    const { id } = useParams();
    const editing = !!id;
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const { user } = useAuth();
    const location = useLocation();
    // The kind picked on Create an event (?kind=…): its category, and its tag over the form.
    const chosen = editing ? null : kindOf(location.search);
    const [form, setForm] = useState(() => (chosen ? { ...EMPTY, category: chosen.category } : EMPTY));
    const [partners, setPartners] = useState([]);
    const [guests, setGuests] = useState([]);
    const [represented, setRepresented] = useState([]);
    const [loading, setLoading] = useState(editing);
    const [notYours, setNotYours] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [uploading, setUploading] = useState(false);
    async function addGallery(files) {
        if (!files.length || uploading) return;
        setUploading(true);
        try {
            for (const file of files.slice(0, 6 - form.galleryPhotos.length)) {
                const {url} = await uploadApi.media(file);
                setForm(old => ({...old, galleryPhotos: [...old.galleryPhotos, url]}));
            }
        } catch (err) { setError(err.message || t('opportunities.form.uploadFailed')); }
        finally { setUploading(false); }
    }

    const [importUrl, setImportUrl] = useState('');
    const [importing, setImporting] = useState(false);
    const [imported, setImported] = useState(false);
    // Import from a link folds into one row until it's wanted.
    const [importOpen, setImportOpen] = useState(false);
    const [otherVisibility, setOtherVisibility] = useState(''); // an older event's invite-only or limited setting
    const [hostSide, setHostSide] = useState(true); // false for a co-host editing
    const [savedHost, setSavedHost] = useState(null); // { id, isOfficial }: the business it's hosted as
    const [proposal, setProposal] = useState(false); // a proposed meetup, which doesn't repeat
    const [proposed, setProposed] = useState(null); // …and how many it needs, while it's still proposed
    // A repeating event edited at its next date: that date's key, and the form as it loaded (to see what changed).
    const [atDate, setAtDate] = useState(null); // { key, loaded }
    const [asking, setAsking] = useState(null); // the payload waiting for "only this date, or every date after?"

    const set = (key) => (e) => {
        const value = e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e;
        setForm((f) => ({ ...f, [key]: value }));
    };
    // A new first date keeps how it repeats where that still fits (the last
    // Saturday may become the fourth). Not when one date moves: how it
    // repeats stays as it is, unless it's changed itself.
    const setStart = (key) => (e) => {
        const value = e.target.value;
        setForm((f) => {
            const next = { ...f, [key]: value };
            return atDate ? next : { ...next, repeat: fitRepeat(next.repeat, fromFormFields(next.startDate, next.startTime)) };
        });
    };

    useEffect(() => {
        directoryApi.represented().then((res) => setRepresented(res?.data || [])).catch(() => {});
    }, []);

    useEffect(() => {
        if (!editing) return;
        eventsApi.get(id).then((e) => {
            if (!e.canEdit) { setNotYours(true); return; }
            setHostSide(!!e.canDelete);
            setSavedHost(e.hostListing ? { id: e.hostListing.id, isOfficial: !!e.hostListing.isOfficial } : null);
            setProposal(e.minAttendees != null);
            setProposed(e.stage === 'proposed' ? { min: e.minAttendees } : null);
            // A repeating event with dates ahead: at its next one, as it is
            // (its own time, title and place, if it has them). One that's all
            // over (the date it shows has passed, though later ones may be
            // there, called off): from its first date.
            const shownEnd = new Date(e.endDate || new Date(e.startDate).getTime() + 6 * 3600_000).getTime();
            const next = !!(e.repeat && e.occurrence && e.upcomingDates?.length > 0) && shownEnd >= Date.now();
            const start = toFormFields(next || !('firstStartDate' in e) ? e.startDate : e.firstStartDate);
            const end = toFormFields(next || !('firstStartDate' in e) ? e.endDate : e.firstEndDate);
            const loaded = {
                galleryPhotos: Array.isArray(e.galleryPhotos) ? e.galleryPhotos : [], showHostedBy: e.showHostedBy !== false,
                hostListingId: e.hostListing?.id || '', thumbnail: e.thumbnail || '', coverFrame: e.coverFrame || '', thumbFrame: e.thumbFrame || '', shareFrame: e.shareFrame || '',
                cardImage: e.cardImage || '', cardFrame: e.cardFrame || '', title: e.title || '',
                category: e.category || 'NETWORKING', description: e.description || '',
                startDate: start.date, startTime: start.time, endDate: end.date, endTime: end.time,
                repeat: e.repeat || '', repeatUntil: e.repeatUntil ? toFormFields(e.repeatUntil).date : '',
                online: !!e.isOnline, locationName: e.locationName || '', locationAddress: e.locationAddress || '',
                locationMapUrl: e.locationMapUrl || '', onlineUrl: e.onlineUrl || '',
                ticketUrl: e.ticketUrl || '', bitcoinUrl: e.bitcoinUrl || '', priceLabel: e.priceLabel || '',
                visibility: VISIBILITIES.includes(e.visibility) ? e.visibility : 'PUBLIC',
            };
            setForm(loaded);
            setAtDate(next ? { key: e.occurrence, loaded } : null);
            if (!VISIBILITIES.includes(e.visibility)) setOtherVisibility(e.visibility);
            setPartners(pickerValue(e.partners));
            setGuests((e.guestList || []).map((g) => ({ name: g.name, userId: g.userId })));
        }).catch(() => setNotYours(true)).finally(() => setLoading(false));
    }, [editing, id]);

    // A business being edited by its team keeps its host even if it isn't in my list.
    const hostChoices = represented.some((l) => l.id === form.hostListingId) || !form.hostListingId
        ? represented
        : [...represented, { id: form.hostListingId, name: t('events.form.hostAs') }];
    const hostListing = hostChoices.find((l) => l.id === form.hostListingId);
    // Hosted as BIES's own page: a BIES event, with a highlight card its team sets up.
    const official = !!(hostListing?.isOfficial || (savedHost?.isOfficial && savedHost.id === form.hostListingId));
    // How it can repeat, from its first date (none until there's one). Edited
    // at a date, from that date as the rule makes it: moving one date to
    // another day leaves how it repeats as it was.
    const firstStart = fromFormFields(form.startDate, form.startTime);
    const ruleDate = atDate ? atDate.key : firstStart;
    const repeatOptions = repeatChoices(ruleDate);
    const repeat = repeatOptions.includes(form.repeat) ? form.repeat : '';
    const dateName = atDate ? dateChip(atDate.key, i18n.language) : '';
    // A new event whose start has passed: said under the times as they're
    // picked, and one that's over by then isn't posted.
    const startState = editing ? '' : startCheck(firstStart, fromFormFields(form.endDate || (form.endTime ? form.startDate : ''), form.endTime), { repeats: !!repeat });
    const startPassed = startState !== '';
    const overAlready = startState === 'over';

    const importFrom = async () => {
        if (!importUrl.trim()) return;
        setImporting(true);
        setError('');
        try {
            const data = await eventsApi.importUrl(withHttps(importUrl));
            const start = toFormFields(data.startAt);
            const end = toFormFields(data.endAt);
            setForm((f) => ({
                ...f,
                ...(data.title && { title: data.title }),
                ...(data.description && { description: data.description }),
                ...(data.startAt && { startDate: start.date, startTime: start.time }),
                ...(data.endAt && { endDate: end.date, endTime: end.time }),
                ...(data.locationName && { locationName: data.locationName }),
                ...(data.locationAddress && { locationAddress: data.locationAddress }),
                ...(data.isOnline !== undefined && { online: !!data.isOnline }),
                ...(data.onlineUrl && { onlineUrl: data.onlineUrl }),
                ticketUrl: data.ticketUrl || data.sourceUrl || f.ticketUrl,
                ...(data.thumbnail && { thumbnail: data.thumbnail, coverFrame: '', thumbFrame: '', shareFrame: '' }),
            }));
            setImported(true);
            setImportUrl('');
        } catch (err) {
            setError(err?.message || t('events.form.failed'));
        } finally {
            setImporting(false);
        }
    };

    // The cover uploads whole; its banner and its square in lists are cropped in the form (PhotoCrops).
    const coverInput = useRef(null);
    const pickCover = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setUploading(true);
        setError('');
        try {
            const res = await uploadApi.media(file);
            // A new photo starts uncropped: its banner, its square, a card showing it and its link preview.
            setForm((f) => ({ ...f, thumbnail: res.url, coverFrame: '', thumbFrame: '', shareFrame: '', cardFrame: f.cardImage ? f.cardFrame : '' }));
        } catch (err) {
            setError(err?.message || t('events.form.failed'));
        } finally {
            setUploading(false);
        }
    };

    // The highlight card: the cover positioned for the card's shape, or a photo of its own.
    const card = useCoverFramer(COVER_ASPECT.card, async ({ file, frame }) => {
        if (!file) { setForm((f) => ({ ...f, cardFrame: frame })); return; }
        setUploading(true);
        setError('');
        try {
            const res = await uploadApi.media(file);
            setForm((f) => ({ ...f, cardImage: res.url, cardFrame: frame }));
        } catch (err) {
            setError(err?.message || t('events.form.failed'));
        } finally {
            setUploading(false);
        }
    }, { title: t('events.form.cardTitle'), shade: CARD_SHADE });

    // Its link preview: a BIES event's cover square, any other's the wide card's photo side.
    const share = useCoverFramer(official ? SHARE_ASPECT.square : SHARE_ASPECT.wide, ({ frame }) => {
        setForm((f) => ({ ...f, shareFrame: frame }));
    }, { title: t('events.form.shareTitle'), shade: official ? undefined : SHARE_SHADE });
    const shareStart = fromFormFields(form.startDate, form.startTime);
    // In English, as the picture is (the server draws it).
    const english = i18n.getFixedT('en');

    const submit = async (e) => {
        e.preventDefault();
        setError('');
        const startDate = fromFormFields(form.startDate, form.startTime);
        const endDate = fromFormFields(form.endDate || (form.endTime ? form.startDate : ''), form.endTime);
        const description = (form.description || '').replace(/<p><br><\/p>/g, '').trim();
        if (!form.title.trim() || !description || !startDate) { setError(t('events.form.required')); return; }
        if (endDate && endDate < startDate) { setError(t('events.form.endBeforeStart')); return; }
        if (overAlready) { setError(t('events.form.reasons.already_over')); return; }
        if (repeat && form.repeatUntil && form.repeatUntil < form.startDate) { setError(t('events.form.reasons.repeat_until_before_start')); return; }
        const location = form.online ? '' : [form.locationName, form.locationAddress].map((s) => s.trim()).filter(Boolean).join(', ');
        const visibility = otherVisibility && form.visibility === 'PUBLIC' ? otherVisibility : form.visibility;
        const payload = {
            title: form.title.trim(),
            description,
            category: form.category,
            visibility,
            startDate,
            // On an edit, no end time is sent as none, so a cleared one goes.
            ...(endDate ? { endDate } : editing ? { endDate: null } : {}),
            // The last day it may be on, as a day ("2026-12-19"): the server counts it to its end.
            ...(proposal ? {} : { repeat, repeatUntil: repeat && form.repeatUntil ? form.repeatUntil : null }),
            isOnline: form.online,
            onlineUrl: form.online ? withHttps(form.onlineUrl) : '',
            location,
            locationName: form.online ? '' : form.locationName.trim(),
            locationAddress: form.online ? '' : form.locationAddress.trim(),
            locationMapUrl: form.online ? '' : withHttps(form.locationMapUrl),
            thumbnail: form.thumbnail, galleryPhotos: form.galleryPhotos, showHostedBy: form.showHostedBy,
            coverFrame: form.thumbnail ? form.coverFrame : '',
            thumbFrame: form.thumbnail ? form.thumbFrame : '',
            shareFrame: form.thumbnail ? form.shareFrame : '',
            ...(official ? { cardImage: form.cardImage, cardFrame: form.cardImage || form.thumbnail ? form.cardFrame : '' } : {}),
            ticketUrl: withHttps(form.ticketUrl),
            bitcoinUrl: withHttps(form.bitcoinUrl),
            priceLabel: form.priceLabel.trim(),
            hostListingId: form.hostListingId || null,
            partners: partnersPayload(partners),
            ...(visibility === 'PRIVATE' || visibility === 'INVITE_ONLY' ? { guestList: guests.map((g) => ({ name: g.name, userId: g.userId })) } : {}),
            ...(editing ? {} : { nostrPublish: 'bies' }),
        };
        if (!hostSide) for (const key of HOST_ONLY) delete payload[key];
        // Edited at its next date: a change that date can have of its own asks which dates it's for.
        if (atDate) {
            payload.occurrence = atDate.key;
            if (editScope(atDate.loaded, form) === 'ask') { setAsking(payload); return; }
            payload.scope = 'series';
        }
        await save(payload);
    };

    const save = async (payload) => {
        setSaving(true);
        try {
            const saved = editing ? await eventsApi.update(id, payload) : await eventsApi.create(payload);
            navigate(`/events/${saved.id || id}`, { replace: editing });
        } catch (err) {
            const reason = err?.data?.reason;
            setError((reason && t(`events.form.reasons.${reason}`, { defaultValue: '', count: err?.data?.max }))
                || err?.data?.details?.map((d) => `${d.field}: ${d.message}`).join(', ')
                || err?.message || t('events.form.failed'));
            setSaving(false);
        }
    };

    if (loading) return <main className="lk-page lke-page" role="status" aria-busy="true"><p className="lk-meta">{t('common.loading')}</p></main>;
    if (notYours) {
        return <main className="lk-page lke-page">
            <Empty icon={CalendarDays} title={t('events.form.notYours')} />
            <Btn block variant="secondary" to={id ? `/events/${id}` : '/events'}>{t('events.detail.back')}</Btn>
        </main>;
    }

    // The kind it was created as (the chooser's), or its category's.
    const kindLabel = chosen ? t('lke.kinds.' + chosen.id) : t(`events.kinds.${form.category}`, { defaultValue: '' });
    const draft = form.visibility === 'DRAFT';
    const field = (key, label, props = {}) => <Field label={label} id={'ef-' + key} value={form[key]} onChange={set(key)} {...props} />;
    const disclosure = (icon, label, children, { open, hint } = {}) => {
        const Icon = icon;
        return <details className="lke-extras" open={open}>
            <summary><Icon strokeWidth={STROKE} aria-hidden="true" /><span>{label}</span><small>{hint ?? t('lke.form.optional')}</small>
                <ChevronRight className="lke-chev" strokeWidth={STROKE} aria-hidden="true" /></summary>
            <div className="lke-drawer">{children}</div>
        </details>;
    };
    const startValue = form.startDate ? `${form.startDate}T${form.startTime || '19:00'}` : '';
    const endValue = form.endDate || form.endTime ? `${form.endDate || form.startDate}T${form.endTime || ''}` : '';

    return (
        <main className="lk-page lke-page lke-form">
            <PageTitle title={editing ? t('events.form.editTitle') : t('events.form.newTitle')} />
            {kindLabel && <div className="lke-tags"><Tag>{kindLabel}</Tag></div>}
            <form onSubmit={submit} noValidate>
                <div className="lke-fields">
                    <div>
                        <span className="lke-label">{t('events.form.cover')}</span>
                        {form.thumbnail
                            ? <PhotoCrops key={form.thumbnail} src={form.thumbnail} label={t('lkd.crop.title')}
                                crops={[
                                    // As the event's page shows the banner (17px round on a 351px-wide phone) and lists the square (10px on 77px).
                                    { key: 'banner', label: t('lkd.crop.banner'), hint: t('lke.form.cropBanner'), aspect: COVER_ASPECT.eventBanner, frame: form.coverFrame, radius: 17 / 351 },
                                    { key: 'thumb', label: t('lkd.crop.thumbnail'), hint: t('lke.form.cropThumbnail'), aspect: COVER_ASPECT.thumb, frame: form.thumbFrame, radius: 10 / 77 },
                                ]}
                                onChange={(frames) => setForm((f) => ({ ...f, coverFrame: frames.banner, thumbFrame: frames.thumb }))} />
                            : <label className="lke-cover-button">
                                <span className="lke-cover-pill">{uploading ? <Loader2 strokeWidth={STROKE} aria-hidden="true" /> : <Camera strokeWidth={STROKE} aria-hidden="true" />}
                                    {uploading ? t('events.form.uploading') : t('lke.form.addCover')}</span>
                                <input type="file" accept="image/*" hidden onChange={pickCover} disabled={uploading} />
                            </label>}
                        <input ref={coverInput} type="file" accept="image/*" hidden onChange={pickCover} disabled={uploading} />
                        {form.thumbnail && <div className="lke-cover-tools">
                            <Btn variant="secondary" className="lk-mini-action" icon={uploading ? Loader2 : Camera} onClick={() => coverInput.current?.click()} disabled={uploading}>
                                {uploading ? t('events.form.uploading') : t('lke.form.changeCover')}</Btn>
                            <Btn variant="secondary" className="lk-mini-action" icon={Trash2} onClick={() => setForm((f) => ({ ...f, thumbnail: '', coverFrame: '', thumbFrame: '', shareFrame: '', cardFrame: f.cardImage ? f.cardFrame : '' }))}>{t('events.form.removeCover')}</Btn>
                        </div>}
                    </div>
                    {disclosure(ImagePlus, t('lke.form.gallery'), <>
                        <p>{t('lke.form.galleryHint')}</p>
                        <div className="lke-strip">{form.galleryPhotos.map((url, index) => <span key={url + index} className="lke-thumb"><img alt="" src={getAssetUrl(url)} />
                            <button type="button" aria-label={t('lke.form.removePhoto', { n: index + 1 })} onClick={() => setForm((old) => ({ ...old, galleryPhotos: old.galleryPhotos.filter((_, i) => i !== index) }))}>
                                <X strokeWidth={STROKE} aria-hidden="true" /></button></span>)}</div>
                        {form.galleryPhotos.length < 6 && <label className="lke-add"><Plus strokeWidth={STROKE} aria-hidden="true" />{t('lke.form.addPhotos')}
                            <input type="file" accept="image/*" multiple hidden disabled={uploading} onChange={(e) => { const files = Array.from(e.target.files); e.target.value = ''; addGallery(files); }} /></label>}
                    </>, { open: form.galleryPhotos.length > 0 })}
                </div>

                {field('title', t('lke.form.name'), { maxLength: 200, placeholder: t('lke.form.namePlaceholder') })}
                <Field label={t('lke.form.start')} id="ef-start" type="datetime-local" value={startValue}
                    onChange={(e) => { const [date, time = ''] = e.target.value.split('T'); setStart('startDate')({ target: { value: date } }); setStart('startTime')({ target: { value: time.slice(0, 5) } }); }} />
                <p className="lk-hint">{atDate ? t('events.form.timeHintDate', { date: dateName }) : repeat ? t('events.form.timeHintRepeat') : t('events.form.timeHint')}</p>
                {startPassed && <p className="lke-error" role="status">{overAlready ? t('events.form.reasons.already_over') : t('events.form.startsPast')}</p>}
                {form.online
                    ? field('onlineUrl', t('events.form.onlineLink'), { inputMode: 'url', placeholder: 'https://zoom.us/j/…', readOnly: !hostSide })
                    : field('locationName', t('lke.form.location'), { maxLength: 200, placeholder: t('lke.form.locationPlaceholder') })}
                <Field label={t('lke.form.about')}>
                    <RichTextEditor value={form.description} onChange={set('description')} placeholder={t('lke.form.aboutPlaceholder')} />
                </Field>

                {hostSide && <label className="lke-host-switch">
                    <MemberAvatar person={user} />
                    <span><strong>{t('lke.form.showHost')}</strong><small id="ef-host-hint">{t('lke.form.showHostHint')}</small></span>
                    <Switch checked={form.showHostedBy} label={t('lke.form.showHost')} aria-describedby="ef-host-hint" onChange={(on) => setForm((old) => ({ ...old, showHostedBy: on }))} />
                </label>}

                {hostSide && (represented.length > 0 || form.hostListingId) && <Field label={t('events.form.hostAs')}>
                    <select id="ef-host" value={form.hostListingId} onChange={set('hostListingId')}>
                        <option value="">{t('events.form.me', { name: user?.profile?.name || user?.name || '' })}</option>
                        {hostChoices.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                </Field>}
                {hostListing?.isOfficial && <p className="lk-hint">{t('events.form.officialHint', { name: hostListing.name })}</p>}
                {(editing || !chosen) && <Field label={t('events.form.category')}>
                    <select id="ef-kind" value={form.category} onChange={set('category')}>
                        {KINDS.map((k) => <option key={k} value={k}>{t(`events.kinds.${k}`)}</option>)}
                    </select>
                </Field>}

                {hostSide && <Field label={t('events.form.visibility')}>
                    <span className="lke-choices" role="radiogroup" aria-label={t('events.form.visibility')}>
                        {VISIBILITIES.map((v) => <label key={v} className="lke-choice">
                            <input type="radio" name="visibility" value={v} checked={form.visibility === v} onChange={set('visibility')} />
                            <span><strong>{t(`events.form.visibilities.${v}`)}</strong></span>
                        </label>)}
                    </span>
                </Field>}
                {hostSide && (form.visibility === 'PRIVATE' || otherVisibility === 'INVITE_ONLY') && <Field label={t('events.form.guests')}>
                    <MemberSearchSelect value={guests} onChange={setGuests} />
                </Field>}

                <div className="lke-fields">
                    {disclosure(Clock, t('lke.form.timing'), <>
                        <Field label={t('lke.form.end')} id="ef-end" type="datetime-local" value={endValue} min={startValue || undefined}
                            onChange={(e) => { const [date, time = ''] = e.target.value.split('T'); setForm((f) => ({ ...f, endDate: date, endTime: time.slice(0, 5) })); }} />
                        {!proposal && <>
                            <Field label={t('events.form.repeats')}>
                                <select id="ef-repeat" value={repeat} onChange={set('repeat')} disabled={repeatOptions.length < 2}>
                                    {repeatOptions.map((r) => <option key={r || 'none'} value={r}>{repeatChoiceLabel(r, ruleDate, t, i18n.language)}</option>)}
                                </select>
                            </Field>
                            {repeat && <>
                                {field('repeatUntil', t('events.form.until'), { type: 'date', min: form.startDate || undefined, hint: t('events.form.untilHint') })}
                            </>}
                        </>}
                    </>, { open: !!(repeat || form.endTime) })}
                    {disclosure(MapPin, t('lke.form.place'), <>
                        <Seg label={t('events.form.where')} value={form.online ? 'online' : 'inPerson'}
                            onChange={(v) => hostSide && setForm((f) => ({ ...f, online: v === 'online' }))}
                            items={[['inPerson', t('events.form.inPerson')], ['online', t('events.form.online')]]} />
                        {form.online
                            ? <p>{t('events.form.onlineLinkHint')}</p>
                            : <>
                                {field('locationAddress', t('events.form.address'), { maxLength: 500 })}
                                {field('locationMapUrl', t('events.form.mapLink'), { inputMode: 'url', hint: t('events.form.mapLinkHint') })}
                            </>}
                    </>, { open: form.online })}
                    {hostSide && disclosure(Ticket, t('events.form.tickets'), <>
                        {field('ticketUrl', t('events.form.ticketLink'), { inputMode: 'url', placeholder: 'https://lu.ma/…' })}
                        <p>{t('events.form.ticketLinkHint')}</p>
                        {/* The store apps sell nothing in bitcoin (utils/storeBuild.js). */}
                        {!ticketsOnly() && <>
                            {field('bitcoinUrl', t('events.form.bitcoinLink'), { inputMode: 'url', placeholder: 'https://pretix.eu/…' })}
                            <p>{t('events.form.bitcoinLinkHint')}</p>
                        </>}
                        {field('priceLabel', t('events.form.price'), { maxLength: 40, placeholder: t('events.form.pricePlaceholder') })}
                    </>, { open: !!(form.ticketUrl || form.priceLabel) })}
                    {hostSide && disclosure(Users, t('events.form.partners'), <>
                        <p>{t('events.form.partnersHint')}</p>
                        <PartnerPicker value={partners} onChange={setPartners} exclude={{ userId: form.hostListingId ? '' : user?.id, listingId: form.hostListingId }} />
                    </>, { open: partners.length > 0 })}
                    {disclosure(Share2, t('events.form.share'), <>
                        {/* What WhatsApp and the like show when it's shared (server/src/services/shareCard.service.ts) */}
                        <p>{official ? t('events.form.shareHintOfficial') : t('events.form.shareHint')}</p>
                        <div className={`ef-share${official ? ' sq' : ''}`}>
                            <ShareCardPreview
                                format={shareFormat(official)}
                                label={official ? '' : proposed ? 'proposed' : 'community'}
                                title={form.title.trim() || t('events.form.sharePlaceholder')}
                                date={cardDate(shareStart)}
                                venue={form.online ? 'Online' : form.locationName.trim()}
                                extra={proposed ? `Goes ahead with ${proposed.min} people` : repeat ? repeatLabel(repeat, ruleDate, english, 'en') : ''}
                                cover={form.thumbnail}
                                frame={form.thumbnail ? form.shareFrame || form.coverFrame : ''}
                            />
                        </div>
                        {form.thumbnail
                            ? <div className="lke-cover-tools"><Btn variant="secondary" className="lk-mini-action" icon={Move} onClick={() => share.adjust(form.thumbnail, form.shareFrame || form.coverFrame)} disabled={uploading}>{t('coverPhoto.position')}</Btn></div>
                            : <p>{t('events.form.shareNoCover')}</p>}
                        {share.framer}
                    </>)}
                    {official && hostSide && disclosure(LayoutTemplate, t('events.form.card'), <>
                        {/* A BIES event's card at the top of Events: the cover positioned for
                            the card's shape, or a photo just for the card. BIES's team only. */}
                        <p>{t('events.form.cardHint')}</p>
                        {(form.cardImage || form.thumbnail) && <div className="ef-card">
                            <CoverPhoto src={form.cardImage || form.thumbnail} frame={form.cardFrame} focus={form.cardImage ? undefined : focusOf(parseFrame(form.coverFrame))} />
                            <span className="ef-card-shade" style={{ background: CARD_SHADE }} aria-hidden="true" />
                            <span className="ef-card-words" aria-hidden="true">
                                {form.startDate && <small>{whenShort(fromFormFields(form.startDate, form.startTime), i18n.language)}</small>}
                                <b>{form.title || t('lke.form.namePlaceholder')}</b>
                            </span>
                        </div>}
                        <div className="lke-cover-tools">
                            {(form.cardImage || form.thumbnail) && <Btn variant="secondary" className="lk-mini-action" icon={Move} onClick={() => card.adjust(form.cardImage || form.thumbnail, form.cardFrame)} disabled={uploading}>{t('coverPhoto.position')}</Btn>}
                            <label className="lk-btn lk-secondary lk-mini-action">{form.cardImage ? t('events.form.cardChange') : t('events.form.cardOwnPhoto')}
                                <input type="file" accept="image/*" hidden onChange={card.choose} disabled={uploading} /></label>
                            {form.cardImage && <Btn variant="secondary" className="lk-mini-action" onClick={() => setForm((f) => ({ ...f, cardImage: '', cardFrame: '' }))}>{t('events.form.cardUseCover')}</Btn>}
                        </div>
                        {card.framer}
                    </>)}
                    {!editing && disclosure(Download, t('events.form.importLabel'), <>
                        <p>{t('events.form.importHint')}</p>
                        <Field label={t('lke.form.importLink')} id="ef-import" inputMode="url" placeholder="https://lu.ma/…" value={importUrl} onChange={(e) => setImportUrl(e.target.value)} />
                        <Btn variant="secondary" icon={importing ? Loader2 : Link2} onClick={importFrom} disabled={importing || !importUrl.trim()}>{t('events.form.importButton')}</Btn>
                        {imported && <p role="status">{t('events.form.imported')}</p>}
                    </>, { hint: '' })}
                </div>
                {!hostSide && <p className="lk-hint">{t('events.form.hostOnly')}</p>}

                {error && <p className="lke-error" role="alert">{error}</p>}
                <Btn block type="submit" icon={saving ? Loader2 : CalendarPlus} disabled={saving || uploading}>
                    {saving ? t('events.form.saving') : editing ? t('lke.form.saveChanges') : draft ? t('lke.form.saveDraft') : t('events.form.create')}
                </Btn>
            </form>
            {asking && atDate && (
                <DateScopeSheet
                    title={scopeTitle(atDate.loaded.title, atDate.loaded.repeat, atDate.key, t, i18n.language)}
                    date={dateName}
                    onPick={(scope) => { const payload = { ...asking, scope }; setAsking(null); save(payload); }}
                    onClose={() => setAsking(null)}
                />
            )}
        </main>
    );
}
