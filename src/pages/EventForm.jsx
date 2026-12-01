import { getAssetUrl } from '../utils/assets';
import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ImagePlus, Loader2, Link2, AlertCircle, MapPin, Video, Move, Download, ChevronDown, ChevronUp } from 'lucide-react';
import { directoryApi, eventsApi, uploadApi } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { fromFormFields, toFormFields, whenShort } from '../utils/eventFormat';
import { startCheck } from '../components/events/eventRsvp';
import { dateChip, editScope, fitRepeat, repeatChoiceLabel, repeatChoices, repeatLabel, scopeTitle } from '../utils/eventRepeat';
import BackButton from '../components/BackButton';
import RichTextEditor from '../components/RichTextEditor';
import MemberSearchSelect from '../components/MemberSearchSelect';
import PartnerPicker from '../components/events/PartnerPicker';
import CoverPhoto from '../components/CoverPhoto';
import { useCoverFramer } from '../components/CoverFramer';
import DateScopeSheet from '../components/events/DateScopeSheet';
import ShareCardPreview from '../components/events/ShareCardPreview';
import { cardDate, SHARE_ASPECT, SHARE_SHADE, shareFormat } from '../utils/shareCard';
import { CARD_SHADE, COVER_ASPECT, focusOf, parseFrame } from '../utils/coverFrame';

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
    galleryPhotos: [], showHostedBy: true, hostListingId: '', thumbnail: '', coverFrame: '', shareFrame: '', cardImage: '', cardFrame: '', title: '', category: 'NETWORKING', description: '',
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
    const [form, setForm] = useState(EMPTY);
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
                hostListingId: e.hostListing?.id || '', thumbnail: e.thumbnail || '', coverFrame: e.coverFrame || '', shareFrame: e.shareFrame || '',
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
                ...(data.thumbnail && { thumbnail: data.thumbnail, coverFrame: '', shareFrame: '' }),
            }));
            setImported(true);
            setImportUrl('');
        } catch (err) {
            setError(err?.message || t('events.form.failed'));
        } finally {
            setImporting(false);
        }
    };

    // A new cover is positioned, then uploaded; the one there can be positioned again.
    const cover = useCoverFramer(COVER_ASPECT.event, async ({ file, frame }) => {
        if (!file) { setForm((f) => ({ ...f, coverFrame: frame })); return; }
        setUploading(true);
        setError('');
        try {
            const res = await uploadApi.media(file);
            // A card showing the cover starts centred on the new one, and so does its link preview.
            setForm((f) => ({ ...f, thumbnail: res.url, coverFrame: frame, shareFrame: '', cardFrame: f.cardImage ? f.cardFrame : '' }));
        } catch (err) {
            setError(err?.message || t('events.form.failed'));
        } finally {
            setUploading(false);
        }
    });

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

    if (loading) return <div className="container" style={{ padding: '4rem 1rem', textAlign: 'center' }}><Loader2 size={28} style={{ animation: 'spin 1s linear infinite' }} /></div>;
    if (notYours) {
        return (
            <div className="container" style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--color-gray-500)' }}>
                <BackButton fallback={id ? `/events/${id}` : '/events'} />
                <p>{t('events.form.notYours')}</p>
            </div>
        );
    }

    return (
        <form className="event-form container" onSubmit={submit} noValidate>
            <div className="ef-head">
                <BackButton fallback={editing ? `/events/${id}` : '/events'} />
                <h1>{editing ? t('events.form.editTitle') : t('events.form.newTitle')}</h1>
            </div>

            {!editing && (
                <section className={`ef-group ef-import${importOpen ? ' open' : ''}`}>
                    <button type="button" className="ef-import-toggle" aria-expanded={importOpen} aria-controls="ef-import-body" onClick={() => setImportOpen((o) => !o)}>
                        <Download size={18} aria-hidden="true" />
                        <span>{t('events.form.importLabel')}</span>
                        {importOpen ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
                    </button>
                    {importOpen && (
                        <div id="ef-import-body" className="ef-import-body">
                            <p className="ef-hint">{t('events.form.importHint')}</p>
                            <div className="ef-inline">
                                <span className="ef-input-icon"><Link2 size={16} aria-hidden="true" /></span>
                                <input id="ef-import" className="ef-input" inputMode="url" placeholder="https://lu.ma/…" aria-label={t('events.form.importLabel')} value={importUrl} onChange={(e) => setImportUrl(e.target.value)} />
                                <button type="button" className="ef-small-btn" onClick={importFrom} disabled={importing || !importUrl.trim()}>
                                    {importing ? <Loader2 size={16} className="ef-spin" /> : t('events.form.importButton')}
                                </button>
                            </div>
                            {imported && <p className="ef-ok">{t('events.form.imported')}</p>}
                        </div>
                    )}
                </section>
            )}

            {hostSide && (represented.length > 0 || form.hostListingId) && (
                <section className="ef-group">
                    <label className="ef-label" htmlFor="ef-host">{t('events.form.hostAs')}</label>
                    <select id="ef-host" className="ef-input" value={form.hostListingId} onChange={set('hostListingId')}>
                        <option value="">{t('events.form.me', { name: user?.profile?.name || user?.name || '' })}</option>
                        {hostChoices.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                    {hostListing?.isOfficial && <p className="ef-ok">{t('events.form.officialHint', { name: hostListing.name })}</p>}
                </section>
            )}

            <section className="ef-group">
                <span className="ef-label">{t('events.form.cover')}</span>
                {form.thumbnail ? (
                    <>
                        {/* As the event's page shows it, its buttons below so they hide none of it */}
                        <div className="ef-cover">
                            <CoverPhoto src={form.thumbnail} frame={form.coverFrame} />
                            {uploading && <span className="ef-cover-busy"><Loader2 size={22} className="ef-spin" /></span>}
                        </div>
                        <div className="ef-cover-tools">
                            <button type="button" className="ef-small-btn quiet" onClick={() => cover.adjust(form.thumbnail, form.coverFrame)} disabled={uploading}>
                                <Move size={14} aria-hidden="true" /> {t('coverPhoto.position')}
                            </button>
                            <label className="ef-small-btn">{t('events.form.changeCover')}<input type="file" accept="image/*" hidden onChange={cover.choose} disabled={uploading} /></label>
                            <button type="button" className="ef-small-btn quiet" onClick={() => setForm((f) => ({ ...f, thumbnail: '', coverFrame: '', shareFrame: '', cardFrame: f.cardImage ? f.cardFrame : '' }))}>{t('events.form.removeCover')}</button>
                        </div>
                    </>
                ) : (
                    <label className="ef-cover-empty">
                        {uploading ? <Loader2 size={22} className="ef-spin" /> : <ImagePlus size={22} />}
                        <span>{uploading ? t('events.form.uploading') : t('events.form.addCover')}</span>
                        <input type="file" accept="image/*" hidden onChange={cover.choose} disabled={uploading} />
                    </label>
                )}
                {cover.framer}
                <label className="ef-label" htmlFor="ef-title">{t('events.form.title')}</label>
                <input id="ef-title" className="ef-input" maxLength={200} placeholder={t('events.form.titlePlaceholder')} value={form.title} onChange={set('title')} />
                <fieldset className="luma-gallery-field"><legend>{t('opportunities.photos')}</legend>
                    <div className="luma-gallery">{form.galleryPhotos.map((url,index) => <button type="button" key={url+index} aria-label={t('common.remove') + ' ' + (index+1)} onClick={() => setForm(old => ({...old,galleryPhotos:old.galleryPhotos.filter((_,i)=>i!==index)}))}><img alt="" src={getAssetUrl(url)}/><span aria-hidden="true">×</span></button>)}</div>
                    {form.galleryPhotos.length < 6 && <input type="file" accept="image/*" multiple disabled={uploading} onChange={e => { const files=Array.from(e.target.files); e.target.value=''; addGallery(files); }}/>}
                </fieldset>
                {hostSide && <label className="luma-host-switch"><input type="checkbox" checked={form.showHostedBy} onChange={e=>setForm(old=>({...old,showHostedBy:e.target.checked}))}/>{t('luma.showHost')}</label>}
                <label className="ef-label" htmlFor="ef-kind">{t('events.form.category')}</label>
                <select id="ef-kind" className="ef-input" value={form.category} onChange={set('category')}>
                    {KINDS.map((k) => <option key={k} value={k}>{t(`events.kinds.${k}`)}</option>)}
                </select>
                <span className="ef-label">{t('events.form.description')}</span>
                <RichTextEditor value={form.description} onChange={set('description')} placeholder={t('events.form.descriptionPlaceholder')} />
            </section>

            <section className="ef-group">
                {/* What WhatsApp and the like show when it's shared (server/src/services/shareCard.service.ts) */}
                <span className="ef-label">{t('events.form.share')}</span>
                <p className="ef-hint">{official ? t('events.form.shareHintOfficial') : t('events.form.shareHint')}</p>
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
                {form.thumbnail ? (
                    <div className="ef-cover-tools">
                        <button type="button" className="ef-small-btn quiet" onClick={() => share.adjust(form.thumbnail, form.shareFrame || form.coverFrame)} disabled={uploading}>
                            <Move size={14} aria-hidden="true" /> {t('coverPhoto.position')}
                        </button>
                    </div>
                ) : <p className="ef-hint">{t('events.form.shareNoCover')}</p>}
                {share.framer}
            </section>

            {official && hostSide && (
                // A BIES event's card at the top of Events: the cover positioned for
                // the card's shape, or a photo just for the card. BIES's team only.
                <section className="ef-group">
                    <span className="ef-label">{t('events.form.card')}</span>
                    <p className="ef-hint">{t('events.form.cardHint')}</p>
                    {form.cardImage || form.thumbnail ? (
                        <>
                            <div className="ef-card">
                                <CoverPhoto
                                    src={form.cardImage || form.thumbnail}
                                    frame={form.cardFrame}
                                    focus={form.cardImage ? undefined : focusOf(parseFrame(form.coverFrame))}
                                />
                                <span className="ef-card-shade" style={{ background: CARD_SHADE }} aria-hidden="true" />
                                <span className="ef-card-words" aria-hidden="true">
                                    {form.startDate && <small>{whenShort(fromFormFields(form.startDate, form.startTime), i18n.language)}</small>}
                                    <b>{form.title || t('events.form.titlePlaceholder')}</b>
                                </span>
                                {uploading && <span className="ef-cover-busy"><Loader2 size={22} className="ef-spin" /></span>}
                            </div>
                            <div className="ef-cover-tools">
                                <button type="button" className="ef-small-btn quiet" onClick={() => card.adjust(form.cardImage || form.thumbnail, form.cardFrame)} disabled={uploading}>
                                    <Move size={14} aria-hidden="true" /> {t('coverPhoto.position')}
                                </button>
                                <label className="ef-small-btn">
                                    {form.cardImage ? t('events.form.cardChange') : t('events.form.cardOwnPhoto')}
                                    <input type="file" accept="image/*" hidden onChange={card.choose} disabled={uploading} />
                                </label>
                                {form.cardImage && (
                                    <button type="button" className="ef-small-btn quiet" onClick={() => setForm((f) => ({ ...f, cardImage: '', cardFrame: '' }))}>
                                        {t('events.form.cardUseCover')}
                                    </button>
                                )}
                            </div>
                        </>
                    ) : (
                        <label className="ef-cover-empty ef-card-empty">
                            {uploading ? <Loader2 size={22} className="ef-spin" /> : <ImagePlus size={22} />}
                            <span>{t('events.form.cardOwnPhoto')}</span>
                            <input type="file" accept="image/*" hidden onChange={card.choose} disabled={uploading} />
                        </label>
                    )}
                    {card.framer}
                </section>
            )}

            <section className="ef-group">
                <h2 className="ef-h">{t('events.form.when')}</h2>
                <div className="ef-two">
                    <div>
                        <label className="ef-label" htmlFor="ef-start">{t('events.form.starts')}</label>
                        <div className="ef-pair">
                            <input id="ef-start" type="date" className="ef-input" value={form.startDate} onChange={setStart('startDate')} />
                            <input type="time" className="ef-input" aria-label={t('events.form.starts')} value={form.startTime} onChange={setStart('startTime')} />
                        </div>
                    </div>
                    <div>
                        <label className="ef-label" htmlFor="ef-end">{t('events.form.ends')}</label>
                        <div className="ef-pair">
                            <input id="ef-end" type="date" className="ef-input" value={form.endDate} min={form.startDate || undefined} onChange={set('endDate')} />
                            <input type="time" className="ef-input" aria-label={t('events.form.ends')} value={form.endTime} onChange={set('endTime')} />
                        </div>
                    </div>
                </div>
                <p className="ef-hint">{atDate ? t('events.form.timeHintDate', { date: dateName }) : repeat ? t('events.form.timeHintRepeat') : t('events.form.timeHint')}</p>
                {startPassed && (
                    <p className="ef-warn" role="status">
                        <AlertCircle size={16} aria-hidden="true" />
                        <span>{overAlready ? t('events.form.reasons.already_over') : t('events.form.startsPast')}</span>
                    </p>
                )}
                {!proposal && (
                    <>
                        <label className="ef-label" htmlFor="ef-repeat">{t('events.form.repeats')}</label>
                        <select id="ef-repeat" className="ef-input" value={repeat} onChange={set('repeat')} disabled={repeatOptions.length < 2}>
                            {repeatOptions.map((r) => <option key={r || 'none'} value={r}>{repeatChoiceLabel(r, ruleDate, t, i18n.language)}</option>)}
                        </select>
                        {repeat && (
                            <>
                                <label className="ef-label" htmlFor="ef-until">{t('events.form.until')}</label>
                                <input id="ef-until" type="date" className="ef-input" value={form.repeatUntil} min={form.startDate || undefined} onChange={set('repeatUntil')} />
                                <p className="ef-hint">{t('events.form.untilHint')}</p>
                            </>
                        )}
                    </>
                )}
            </section>

            <section className="ef-group">
                <h2 className="ef-h">{t('events.form.where')}</h2>
                <div className="ef-seg" role="group" aria-label={t('events.form.where')}>
                    <button type="button" aria-pressed={!form.online} className={!form.online ? 'on' : ''} disabled={!hostSide} onClick={() => setForm((f) => ({ ...f, online: false }))}><MapPin size={15} /> {t('events.form.inPerson')}</button>
                    <button type="button" aria-pressed={form.online} className={form.online ? 'on' : ''} disabled={!hostSide} onClick={() => setForm((f) => ({ ...f, online: true }))}><Video size={15} /> {t('events.form.online')}</button>
                </div>
                {form.online ? (
                    <>
                        <label className="ef-label" htmlFor="ef-online">{t('events.form.onlineLink')}</label>
                        <input id="ef-online" className="ef-input" inputMode="url" placeholder="https://zoom.us/j/…" value={form.onlineUrl} onChange={set('onlineUrl')} readOnly={!hostSide} />
                        <p className="ef-hint">{t('events.form.onlineLinkHint')}</p>
                    </>
                ) : (
                    <>
                        <label className="ef-label" htmlFor="ef-venue">{t('events.form.venue')}</label>
                        <input id="ef-venue" className="ef-input" maxLength={200} placeholder={t('events.form.venuePlaceholder')} value={form.locationName} onChange={set('locationName')} />
                        <label className="ef-label" htmlFor="ef-address">{t('events.form.address')}</label>
                        <input id="ef-address" className="ef-input" maxLength={500} value={form.locationAddress} onChange={set('locationAddress')} />
                        <label className="ef-label" htmlFor="ef-map">{t('events.form.mapLink')}</label>
                        <input id="ef-map" className="ef-input" inputMode="url" value={form.locationMapUrl} onChange={set('locationMapUrl')} />
                        <p className="ef-hint">{t('events.form.mapLinkHint')}</p>
                    </>
                )}
            </section>

            {hostSide ? (
                <>
                    <section className="ef-group">
                        <h2 className="ef-h">{t('events.form.tickets')}</h2>
                        <label className="ef-label" htmlFor="ef-tickets">{t('events.form.ticketLink')}</label>
                        <input id="ef-tickets" className="ef-input" inputMode="url" placeholder="https://lu.ma/…" value={form.ticketUrl} onChange={set('ticketUrl')} />
                        <p className="ef-hint">{t('events.form.ticketLinkHint')}</p>
                        <label className="ef-label" htmlFor="ef-bitcoin">{t('events.form.bitcoinLink')}</label>
                        <input id="ef-bitcoin" className="ef-input" inputMode="url" placeholder="https://pretix.eu/…" value={form.bitcoinUrl} onChange={set('bitcoinUrl')} />
                        <p className="ef-hint">{t('events.form.bitcoinLinkHint')}</p>
                        <label className="ef-label" htmlFor="ef-price">{t('events.form.price')}</label>
                        <input id="ef-price" className="ef-input" maxLength={40} placeholder={t('events.form.pricePlaceholder')} value={form.priceLabel} onChange={set('priceLabel')} />
                    </section>

                    <section className="ef-group">
                        <h2 className="ef-h">{t('events.form.partners')}</h2>
                        <p className="ef-hint">{t('events.form.partnersHint')}</p>
                        <PartnerPicker value={partners} onChange={setPartners} exclude={{ userId: form.hostListingId ? '' : user?.id, listingId: form.hostListingId }} />
                    </section>

                    <section className="ef-group">
                        <h2 className="ef-h">{t('events.form.visibility')}</h2>
                        <div className="ef-choices">
                            {VISIBILITIES.map((v) => (
                                <label key={v} className={`ef-choice${form.visibility === v ? ' on' : ''}`}>
                                    <input type="radio" name="visibility" value={v} checked={form.visibility === v} onChange={set('visibility')} />
                                    {t(`events.form.visibilities.${v}`)}
                                </label>
                            ))}
                        </div>
                        {(form.visibility === 'PRIVATE' || otherVisibility === 'INVITE_ONLY') && (
                            <>
                                <span className="ef-label">{t('events.form.guests')}</span>
                                <MemberSearchSelect value={guests} onChange={setGuests} />
                            </>
                        )}
                    </section>
                </>
            ) : (
                <p className="ef-hint ef-host-only">{t('events.form.hostOnly')}</p>
            )}

            {error && <div className="ef-error" role="alert"><AlertCircle size={16} /> <span>{error}</span></div>}
            <button type="submit" className="ef-submit" disabled={saving || uploading}>
                {saving ? <><Loader2 size={18} className="ef-spin" /> {t('events.form.saving')}</> : editing ? t('events.form.save') : t('events.form.create')}
            </button>
            {asking && atDate && (
                <DateScopeSheet
                    title={scopeTitle(atDate.loaded.title, atDate.loaded.repeat, atDate.key, t, i18n.language)}
                    date={dateName}
                    onPick={(scope) => { const payload = { ...asking, scope }; setAsking(null); save(payload); }}
                    onClose={() => setAsking(null)}
                />
            )}

            <style jsx>{`
                .event-form { max-width: 640px; margin: 0 auto; padding-top: var(--page-top, 1.5rem); padding-bottom: 3rem; display: flex; flex-direction: column; gap: 14px; box-sizing: border-box; }
                .ef-head { display: flex; align-items: center; gap: 10px; }
                .ef-head h1 { margin: 0; font-family: var(--font-display); font-size: 1.8rem; color: var(--color-gray-900); }
                .ef-host-only { padding: 12px 14px; border-radius: 12px; background: var(--color-gray-100); }
                .ef-group { background: var(--color-surface); border: 1px solid var(--color-gray-200); border-radius: 16px; padding: 14px; display: flex; flex-direction: column; gap: 8px; }
                .ef-h { margin: 0; font-family: var(--font-display); font-size: 1.3rem; color: var(--color-gray-900); }
                .ef-import { padding-top: 6px; padding-bottom: 6px; }
                .ef-import.open { padding-bottom: 14px; }
                .ef-import-toggle {
                    display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; padding: 0; border: 0; background: none; cursor: pointer;
                    font: inherit; font-size: 0.95rem; font-weight: 600; color: var(--color-primary); text-align: left;
                }
                .ef-import-toggle span { flex: 1; min-width: 0; }
                .ef-import-toggle :global(svg:last-child) { color: var(--color-gray-400); }
                .ef-import-body { display: flex; flex-direction: column; gap: 8px; }
                .ef-label { font-size: 0.85rem; font-weight: 600; color: var(--color-gray-800); margin-top: 4px; }
                .ef-hint { margin: -2px 0 0; font-size: 0.8rem; color: var(--color-gray-500); }
                .ef-ok { margin: 0; font-size: 0.8rem; color: var(--color-success-text); font-weight: 600; }
                .ef-warn { display: flex; align-items: flex-start; gap: 8px; margin: 0; padding: 10px 12px; border-radius: 12px; background: var(--color-orange-tint); color: var(--color-orange-text); font-size: 0.85rem; line-height: 1.4; }
                .ef-warn :global(svg) { flex: none; margin-top: 1px; }
                .ef-input {
                    width: 100%; box-sizing: border-box; min-height: 44px; padding: 0 12px; border-radius: 12px;
                    border: 1px solid var(--color-gray-200); background: var(--color-surface); font: inherit; font-size: 0.95rem; color: inherit;
                }
                .ef-input:focus { outline: none; border-color: var(--color-primary); box-shadow: 0 0 0 3px rgba(0, 71, 171, 0.1); }
                /* iOS draws date and time boxes at their own width, past the card: fit them. */
                .ef-input[type='date'], .ef-input[type='time'] { -webkit-appearance: none; appearance: none; display: block; min-width: 0; max-width: 100%; height: 44px; line-height: 42px; text-align: left; }
                .ef-input::-webkit-date-and-time-value { text-align: left; margin: 0; }
                .ef-inline { display: flex; align-items: center; gap: 8px; position: relative; }
                .ef-inline .ef-input { padding-left: 34px; }
                .ef-input-icon { position: absolute; left: 12px; color: var(--color-gray-400); display: flex; }
                .ef-small-btn {
                    flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 40px; padding: 0 14px;
                    border-radius: var(--radius-full); border: 0; cursor: pointer; background: var(--color-primary); color: #FFFFFF; font-weight: 700; font-size: 0.85rem;
                }
                .ef-small-btn.quiet { background: rgba(255, 255, 255, 0.92); color: var(--color-gray-900); }
                .ef-small-btn:disabled { opacity: 0.5; cursor: default; }
                .ef-cover { position: relative; border-radius: 14px; clip-path: inset(0 round 14px); overflow: hidden; aspect-ratio: 16 / 10; background: var(--color-gray-100); }
                .ef-card { position: relative; width: 100%; max-width: 280px; aspect-ratio: 4 / 5; border-radius: 20px; clip-path: inset(0 round 20px); overflow: hidden; background: linear-gradient(135deg, var(--color-primary), #0A192F); }
                .ef-card-shade { position: absolute; top: 0; right: 0; bottom: 0; left: 0; }
                .ef-card-words { position: absolute; left: 14px; right: 14px; bottom: 14px; display: flex; flex-direction: column; gap: 4px; color: #FFFFFF; }
                .ef-card-words small { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; color: #FFD3BA; }
                .ef-card-words b { font-family: var(--font-display); font-size: 1.45rem; line-height: 1.05; overflow-wrap: anywhere; }
                .ef-card-empty { max-width: 280px; aspect-ratio: 4 / 5; }
                .ef-share { width: 100%; max-width: 420px; }
                .ef-share.sq { max-width: 320px; }
                .ef-cover-busy { position: absolute; top: 0; right: 0; bottom: 0; left: 0; display: flex; align-items: center; justify-content: center; background: rgba(255, 255, 255, 0.6); }
                .ef-cover-tools { display: flex; flex-wrap: wrap; gap: 8px; }
                .ef-cover-tools .ef-small-btn.quiet { border: 1px solid var(--color-gray-300); background: var(--color-surface); }
                .ef-cover-empty {
                    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; aspect-ratio: 16 / 10; cursor: pointer;
                    border: 1.5px dashed var(--color-gray-300); border-radius: 14px; color: var(--color-gray-500); font-size: 0.9rem; font-weight: 600;
                }
                .ef-two { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
                .ef-pair { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 8px; }
                .ef-seg { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 4px; border-radius: 12px; background: var(--color-gray-100); }
                .ef-seg button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 38px; border: 0; border-radius: 9px; background: none; cursor: pointer; font-weight: 600; color: var(--color-gray-500); }
                .ef-seg button.on { background: var(--color-surface); color: var(--color-gray-900); box-shadow: var(--shadow-sm); }
                .ef-seg button:disabled { cursor: default; }
                .ef-choices { display: flex; flex-direction: column; gap: 6px; }
                .ef-choice { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--color-gray-200); border-radius: 12px; cursor: pointer; font-size: 0.9rem; }
                .ef-choice.on { border-color: var(--color-primary); background: rgba(0, 71, 171, 0.05); }
                .ef-error { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; border-radius: 12px; background: #FEF2F2; color: #B91C1C; font-size: 0.9rem; }
                .ef-submit {
                    height: 52px; border: 0; border-radius: var(--radius-full); cursor: pointer;
                    background: var(--color-primary); color: #FFFFFF; font-size: 1rem; font-weight: 700;
                    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
                }
                .ef-submit:disabled { opacity: 0.7; cursor: default; }
                .event-form :global(.ef-spin) { animation: spin 1s linear infinite; }
                @media (min-width: 640px) { .ef-two { grid-template-columns: 1fr 1fr; } }
            `}</style>
        </form>
    );
}
