import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CalendarDays, Camera, ChevronRight, Loader2, MessageCircle, Minus, Move, Pencil, Plus, SlidersHorizontal, Store, Trash2, UserPlus, Users, X } from 'lucide-react';
import { directoryApi, eventsApi, uploadApi } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { defaultDecideBy, endAfterMidnight, fromFormFields, invitesOpen, toFormFields } from '../utils/eventFormat';
import Avatar from '../components/Avatar';
import CoverPhoto from '../components/CoverPhoto';
import MemberSearchSelect from '../components/MemberSearchSelect';
import { useCoverFramer } from '../components/CoverFramer';
import PhotoCrops from '../components/PhotoCrops';
import { COVER_ASPECT } from '../utils/coverFrame';
import ShareCardPreview from '../components/events/ShareCardPreview';
import { cardDate, SHARE_ASPECT, SHARE_SHADE } from '../utils/shareCard';
import { Btn, Empty, Field, PageTitle, Row, STROKE, Tag, TileIcon } from '../design/kit';
import '../design/areas/events.css';

/**
 * Proposing a meetup (/events/propose, ?venue=<listing> from a business's
 * page; /events/propose/:id to edit one). What the plan is, when, where (a
 * business or farm on BIES, tagged: its address, map link and photo fill
 * in; or a place typed in, with a Google Maps link and a cover photo), how
 * many members it needs by when, and the most it can take, and members to
 * invite (each is told; only the proposer sees who). A place typed in can go
 * into the Business Directory afterwards, if the member likes.
 */

const MIN = 2;
const MAX = 50;
const HOUR = 3600_000;
const MAX_INVITES = 50; // as the server takes

const EMPTY = {
    category: 'MEETUP', title: '', about: '', startDate: '', startTime: '13:00', endTime: '',
    placeName: '', mapUrl: '', thumbnail: '', coverFrame: '', thumbFrame: '', shareFrame: '',
    minAttendees: 3, decideDate: '', decideTime: '12:00', maxAttendees: '', priceLabel: '',
};

const withHttps = (url) => { const u = (url || '').trim(); return u && !/^https?:\/\//i.test(u) ? `https://${u}` : u; };

export default function ProposeForm() {
    const { id } = useParams();
    const editing = !!id;
    const [params] = useSearchParams();
    const venueParam = params.get('venue');
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { user } = useAuth();
    const [form, setForm] = useState(EMPTY);
    const [venue, setVenue] = useState(null); // the business or farm on BIES it's at
    const [stage, setStage] = useState('proposed'); // editing one that's on: its number and deadline are settled
    const [decideTouched, setDecideTouched] = useState(editing);
    const [loading, setLoading] = useState(editing || !!venueParam);
    const [notYours, setNotYours] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState('');
    const [done, setDone] = useState(null); // { id, placeName }: proposed, at a place not on BIES
    // Editing: the place as it was, kept as it is unless the member changes it
    // (its business may be waiting for review, or down, and not shown).
    const [kept, setKept] = useState(null);
    // Businesses matching what's typed in Where.
    const [matches, setMatches] = useState([]);
    const [suggesting, setSuggesting] = useState(false);
    const whereRef = useRef(null);
    // Members to invite, as the picker's chips. Editing: who's invited and
    // hasn't answered; one taken off has their invite taken back. Only while
    // the meetup can still be joined.
    const [invitees, setInvitees] = useState([]);
    const invitedAtOpen = useRef([]);
    const [canInvite, setCanInvite] = useState(!editing);
    const [goingIds, setGoingIds] = useState([]); // editing: who's in already

    const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e?.target ? e.target.value : e }));

    /** Tag a business or farm: its name, address, map link and photo. */
    const tag = (listing) => {
        setVenue(listing);
        setSuggesting(false);
        setMatches([]);
        setForm((f) => ({
            ...f,
            placeName: listing.name,
            mapUrl: listing.mapUrl || '',
            thumbnail: listing.photo || '',
            coverFrame: listing.photo ? (listing.coverFrame || '') : '',
            thumbFrame: listing.photo ? (listing.thumbFrame || '') : '',
            shareFrame: '',
        }));
    };
    const untag = () => {
        setVenue(null);
        setKept(null); // a place the member is changing
        setForm((f) => ({ ...f, mapUrl: '', thumbnail: '', coverFrame: '', thumbFrame: '', shareFrame: '' }));
        requestAnimationFrame(() => whereRef.current?.focus());
    };

    useEffect(() => {
        if (editing) {
            eventsApi.get(id).then((e) => {
                if (!e.canDelete) { setNotYours(true); return; }
                const start = toFormFields(e.startDate);
                const end = toFormFields(e.endDate);
                const decide = toFormFields(e.decideBy);
                setForm({
                    category: e.category || 'MEETUP', title: e.title || '', about: e.description || '',
                    startDate: start.date, startTime: start.time, endTime: end.time,
                    placeName: e.venueListing?.name || e.locationName || '', mapUrl: e.locationMapUrl || '',
                    thumbnail: e.thumbnail || '', coverFrame: e.coverFrame || '', thumbFrame: e.thumbFrame || '', shareFrame: e.shareFrame || '',
                    minAttendees: e.minAttendees || 3, decideDate: decide.date, decideTime: decide.time || '12:00',
                    maxAttendees: e.maxAttendees ? String(e.maxAttendees) : '', priceLabel: e.priceLabel || '',
                });
                setVenue(e.venueListing || null);
                setKept({ venueListingId: e.venueListingId || e.venueListing?.id || null, placeName: e.venueListing?.name || e.locationName || '' });
                setStage(e.stage || 'proposed');
                setInvitees((e.invited || []).map((p) => ({ userId: p.id, name: p.name, avatar: p.avatar })));
                invitedAtOpen.current = (e.invited || []).map((p) => p.id);
                setCanInvite(Array.isArray(e.invited) && invitesOpen(e));
                setGoingIds((e.going || []).map((p) => p.id));
            }).catch((err) => (err?.status === 403 || err?.status === 404 ? setNotYours(true) : setLoadFailed(true)))
                .finally(() => setLoading(false));
            return;
        }
        if (venueParam) {
            directoryApi.get(venueParam)
                .then((res) => tag(res?.data || res))
                .catch(() => {})
                .finally(() => setLoading(false));
        }
    }, [editing, id, venueParam]);

    // Businesses and farms on BIES with a name like what's typed.
    const typed = form.placeName.trim();
    useEffect(() => {
        if (venue || !suggesting || typed.length < 2) { setMatches([]); return undefined; }
        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const res = await directoryApi.list({ search: typed, limit: 6 });
                if (!cancelled) setMatches(res?.data || []);
            } catch {
                if (!cancelled) setMatches([]);
            }
        }, 250);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [typed, venue, suggesting]);

    // Decide by noon the day before (or, starting sooner, a couple of hours
    // before), until the member picks another time.
    useEffect(() => {
        if (decideTouched || !form.startDate) return;
        const decide = defaultDecideBy(form.startDate, form.startTime);
        setForm((f) => ({ ...f, decideDate: decide.date, decideTime: decide.time || '12:00' }));
    }, [form.startDate, form.startTime, decideTouched]);

    // A cover for a place that isn't on BIES: uploaded whole, its banner and square cropped in the form.
    const coverInput = useRef(null);
    const pickCover = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setUploading(true);
        setError('');
        try {
            const res = await uploadApi.media(file);
            setForm((f) => ({ ...f, thumbnail: res.url, coverFrame: '', thumbFrame: '', shareFrame: '' }));
        } catch (err) {
            setError(err?.message || t('events.propose.failed'));
        } finally {
            setUploading(false);
        }
    };

    // Its link preview (what WhatsApp shows when it's shared): the wide card's photo side.
    const share = useCoverFramer(SHARE_ASPECT.wide, ({ frame }) => setForm((f) => ({ ...f, shareFrame: frame })),
        { title: t('events.form.shareTitle'), shade: SHARE_SHADE });

    const submit = async (e) => {
        e.preventDefault();
        setError('');
        const startDate = form.startTime ? fromFormFields(form.startDate, form.startTime) : null;
        const endDate = form.endTime && startDate ? endAfterMidnight(startDate, fromFormFields(form.startDate, form.endTime)) : '';
        const decideBy = form.decideTime ? fromFormFields(form.decideDate, form.decideTime) : null;
        if (!form.title.trim() || !startDate || !typed) { setError(t('events.propose.required')); return; }
        if (endDate && endDate <= startDate) { setError(t('events.propose.endBeforeStart')); return; }
        const open = stage === 'proposed';
        if (!editing && new Date(startDate).getTime() - Date.now() <= HOUR) { setError(t('events.propose.tooSoon')); return; }
        if (open && !decideBy) { setError(t('events.propose.reasons.decide_by_missing')); return; }
        // The same place as before: left as it is.
        const samePlace = !!kept && typed === kept.placeName && (venue?.id || kept.venueListingId) === kept.venueListingId;
        const max = parseInt(form.maxAttendees, 10);
        const payload = {
            title: form.title.trim(),
            description: form.about.trim(),
            category: form.category,
            startDate,
            // No end time: none (an edit clears the one there was).
            ...(endDate ? { endDate } : editing ? { endDate: null } : {}),
            isOnline: false,
            // A tagged place's full line comes from the business itself.
            ...(samePlace ? {} : {
                ...(venue ? {} : { location: typed }),
                locationName: typed,
                locationAddress: venue?.location || '',
                venueListingId: venue?.id || null,
            }),
            locationMapUrl: withHttps(form.mapUrl),
            thumbnail: form.thumbnail,
            coverFrame: form.thumbnail ? form.coverFrame : '',
            thumbFrame: form.thumbnail ? form.thumbFrame : '',
            shareFrame: form.thumbnail ? form.shareFrame : '',
            ...(open ? { minAttendees: form.minAttendees, decideBy } : {}),
            maxAttendees: Number.isFinite(max) && max > 0 ? max : null,
            priceLabel: form.priceLabel.trim(),
            // Everyone to invite (on an edit, everyone who should stay invited).
            // With the invites the form opened with: only those can be taken
            // back, not one sent from the meetup's page meanwhile.
            ...(canInvite ? { inviteeIds: invitees.map((g) => g.userId), ...(editing ? { inviteeIdsShown: invitedAtOpen.current } : {}) } : {}),
        };
        setSaving(true);
        try {
            if (editing) {
                await eventsApi.update(id, payload);
                navigate(`/events/${id}`, { replace: true });
                return;
            }
            const saved = await eventsApi.create(payload);
            // Somewhere not on BIES yet: offer to add it to the Business Directory.
            if (!venue) { setDone({ id: saved.id, placeName: typed }); setSaving(false); window.scrollTo(0, 0); return; }
            navigate(`/events/${saved.id}`, { replace: true });
        } catch (err) {
            const reason = err?.data?.reason;
            setError((reason && t(`events.propose.reasons.${reason}`, { count: err?.data?.max, defaultValue: '' })) || err?.message || t('events.propose.failed'));
            setSaving(false);
        }
    };

    if (loading) return <main className="lk-page lke-page" role="status" aria-busy="true"><p className="lk-meta">{t('common.loading')}</p></main>;
    if (loadFailed || notYours) {
        return <main className="lk-page lke-page">
            <Empty icon={CalendarDays} title={t(notYours ? 'events.propose.notYours' : 'events.propose.loadFailed')} />
            <Btn block variant="secondary" to={id ? `/events/${id}` : '/events'}>{t('events.detail.back')}</Btn>
        </main>;
    }

    if (done) {
        return <main className="lk-page lke-page lke-form">
            <PageTitle title={t('events.propose.doneTitle')} lede={t('events.propose.doneHint')} />
            <div className="lk-box lke-done">
                <TileIcon icon={Store} tone="sand" />
                <h2>{t('events.propose.addPlaceTitle', { name: done.placeName })}</h2>
                <p>{t('events.propose.addPlaceHint')}</p>
                <Btn block icon={Plus} onClick={() => navigate('/trusted/new', {
                    replace: true,
                    state: { fromEvent: { eventId: done.id, name: done.placeName, mapUrl: withHttps(form.mapUrl), photo: form.thumbnail, coverFrame: form.coverFrame, thumbFrame: form.thumbFrame } },
                })}>{t('events.propose.addPlace')}</Btn>
                <Btn block variant="secondary" onClick={() => navigate(`/events/${done.id}`, { replace: true })}>{t('events.propose.notNow')}</Btn>
            </div>
        </main>;
    }

    const showMatches = suggesting && !venue && typed.length >= 2;
    const disclosure = (icon, label, children, { open, hint } = {}) => {
        const Icon = icon;
        return <details className="lke-extras" open={open}>
            <summary><Icon strokeWidth={STROKE} aria-hidden="true" /><span>{label}</span><small>{hint ?? t('lke.form.optional')}</small>
                <ChevronRight className="lke-chev" strokeWidth={STROKE} aria-hidden="true" /></summary>
            <div className="lke-drawer">{children}</div>
        </details>;
    };
    const decideSummary = stage === 'proposed' && form.decideDate ? t('lke.propose.goesAheadSummary', { count: form.minAttendees, date: form.decideDate }) : '';

    return (
        <main className="lk-page lke-page lke-form">
            <PageTitle title={editing ? t('lke.propose.editTitle') : t('lke.kinds.proposal')} />
            <div className="lke-tags"><Tag>{t('lke.kinds.proposal')}</Tag></div>
            <form onSubmit={submit} noValidate>
                <Field label={t('lke.propose.type')}>
                    <select id="pf-category" value={form.category} onChange={set('category')}>
                        <option value="MEETUP">{t('lke.propose.general')}</option>
                    </select>
                </Field>
                <div className="lke-fields">
                    {disclosure(Camera, t('lke.propose.photos'), <>
                        <span className="lke-label">{t('events.propose.cover')}</span>
                        {venue ? <>
                            {form.thumbnail && <div className="lke-cover-button" aria-hidden="true"><CoverPhoto src={form.thumbnail} frame={form.coverFrame} /></div>}
                            <p>{t('events.propose.coverFromBusiness', { name: venue.name })}</p>
                        </> : <>
                            {form.thumbnail
                                ? <PhotoCrops key={form.thumbnail} src={form.thumbnail} label={t('lkd.crop.title')}
                                    crops={[
                                        // As the event's page shows the banner (17px round on a 351px-wide phone) and lists the square (10px on 56px).
                                        { key: 'banner', label: t('lkd.crop.banner'), hint: t('lke.form.cropBanner'), aspect: COVER_ASPECT.eventBanner, frame: form.coverFrame, radius: 17 / 351 },
                                        { key: 'thumb', label: t('lkd.crop.thumbnail'), hint: t('lke.form.cropThumbnail'), aspect: COVER_ASPECT.thumb, frame: form.thumbFrame, radius: 10 / 77 },
                                    ]}
                                    onChange={(frames) => setForm((f) => ({ ...f, coverFrame: frames.banner, thumbFrame: frames.thumb }))} />
                                : <label className="lke-cover-button">
                                    <span className="lke-cover-pill">{uploading ? <Loader2 strokeWidth={STROKE} aria-hidden="true" /> : <Camera strokeWidth={STROKE} aria-hidden="true" />}
                                        {uploading ? t('events.propose.uploading') : t('lke.form.addCover')}</span>
                                    <input type="file" accept="image/*" hidden onChange={pickCover} disabled={uploading} />
                                </label>}
                            <input ref={coverInput} type="file" accept="image/*" hidden onChange={pickCover} disabled={uploading} />
                            {form.thumbnail && <div className="lke-cover-tools">
                                <Btn variant="secondary" className="lk-mini-action" icon={uploading ? Loader2 : Camera} onClick={() => coverInput.current?.click()} disabled={uploading}>
                                    {uploading ? t('events.propose.uploading') : t('lke.form.changeCover')}</Btn>
                                <Btn variant="secondary" className="lk-mini-action" icon={Trash2} onClick={() => setForm((f) => ({ ...f, thumbnail: '', coverFrame: '', thumbFrame: '', shareFrame: '' }))} disabled={uploading}>{t('events.propose.removeCover')}</Btn>
                            </div>}
                        </>}
                        {/* What WhatsApp and the like show when it's shared (server/src/services/shareCard.service.ts) */}
                        <span className="lke-label">{t('events.form.share')}</span>
                        <p>{t('events.form.shareHint')}</p>
                        <div className="ef-share">
                            <ShareCardPreview
                                format="wide"
                                label={stage === 'proposed' ? 'proposed' : 'community'}
                                title={form.title.trim() || t('events.form.sharePlaceholder')}
                                date={form.startTime ? cardDate(fromFormFields(form.startDate, form.startTime)) : ''}
                                venue={typed}
                                extra={stage === 'proposed' ? `Goes ahead with ${form.minAttendees} people` : ''}
                                cover={form.thumbnail}
                                frame={form.thumbnail ? form.shareFrame || form.coverFrame : ''}
                            />
                        </div>
                        {form.thumbnail && <div className="lke-cover-tools">
                            <Btn variant="secondary" className="lk-mini-action" icon={Move} onClick={() => share.adjust(form.thumbnail, form.shareFrame || form.coverFrame)} disabled={uploading}>{t('coverPhoto.position')}</Btn>
                        </div>}
                        {share.framer}
                    </>, { open: !!form.thumbnail && !venue })}
                </div>

                <Field label={t('lke.propose.idea')} id="pf-title" maxLength={200} placeholder={t('lke.propose.ideaPlaceholder')} value={form.title} onChange={set('title')} />
                <Field label={t('lke.propose.day')} id="pf-date" type="date" value={form.startDate} onChange={set('startDate')} />
                <div className="lke-two">
                    <Field label={t('events.propose.starts')} id="pf-start" type="time" value={form.startTime} onChange={set('startTime')} />
                    <Field label={t('lke.propose.ends')} id="pf-end" type="time" value={form.endTime} onChange={set('endTime')} />
                </div>
                <p className="lk-hint">{t('events.propose.timeHint')}</p>

                {venue ? <Field label={t('lke.propose.location')}>
                    <span className="lk-row lke-venue">
                        <span className="lk-avatar lke-org" aria-hidden="true"><Avatar src={venue.logo || venue.photo} fallback={<Store strokeWidth={STROKE} />} /></span>
                        <span className="lk-rowtext"><strong>{venue.name}</strong>{venue.location && <small>{venue.location}</small>}</span>
                        <button type="button" className="lk-key" onClick={untag} aria-label={t('events.propose.change')}><X strokeWidth={STROKE} aria-hidden="true" /></button>
                    </span>
                </Field> : <>
                    <Field label={t('lke.propose.location')}>
                        <input
                            id="pf-where"
                            ref={whereRef}
                            maxLength={200}
                            autoComplete="off"
                            role="combobox"
                            aria-autocomplete="list"
                            aria-expanded={showMatches}
                            aria-controls="pf-matches"
                            placeholder={t('lke.form.locationPlaceholder')}
                            value={form.placeName}
                            onChange={(e) => { setSuggesting(true); set('placeName')(e); }}
                        />
                    </Field>
                    {showMatches && <div className="lk-groupbox lke-matches">
                        {matches.length > 0 && <p className="lk-hint" aria-hidden="true">{t('events.propose.inBusinesses')}</p>}
                        <div id="pf-matches" role="listbox" aria-label={t('events.propose.inBusinesses')}>
                            {matches.map((l) => <Row key={l.id} role="option" aria-selected="false" onClick={() => tag(l)} chevron={false}
                                lead={<span className="lk-avatar lke-org" aria-hidden="true"><Avatar src={l.logo || l.photo} fallback={<Store strokeWidth={STROKE} />} /></span>}
                                title={l.name} meta={[l.category && t(`directory.categories.${l.category}`, { defaultValue: '' }), l.location].filter(Boolean).join(' · ')} />)}
                            <Row role="option" aria-selected="false" onClick={() => setSuggesting(false)} chevron={false} icon={Pencil} tone="sand"
                                title={t('events.propose.useTyped', { name: typed })} meta={t('events.propose.useTypedHint')} />
                        </div>
                    </div>}
                    <p className="lk-hint">{t('events.propose.tagHint')}</p>
                </>}

                <Field label={t('lke.propose.about')} as="textarea" id="pf-about" rows={4} maxLength={5000} placeholder={t('lke.propose.aboutPlaceholder')} value={form.about} onChange={set('about')} />

                <div className="lke-fields">
                    {stage === 'proposed' && disclosure(Users, t('lke.propose.goesAhead'), <>
                        <span className="lke-label" id="pf-min-l">{t('events.propose.goesAheadIf')}</span>
                        <div className="lke-stepper" role="group" aria-labelledby="pf-min-l">
                            <Btn variant="secondary" aria-label={t('events.propose.fewer')} disabled={form.minAttendees <= MIN}
                                onClick={() => setForm((f) => ({ ...f, minAttendees: Math.max(MIN, f.minAttendees - 1) }))}><Minus strokeWidth={STROKE} aria-hidden="true" /></Btn>
                            <output aria-live="polite">{form.minAttendees}</output>
                            <Btn variant="secondary" aria-label={t('events.propose.more')} disabled={form.minAttendees >= MAX}
                                onClick={() => setForm((f) => ({ ...f, minAttendees: Math.min(MAX, f.minAttendees + 1) }))}><Plus strokeWidth={STROKE} aria-hidden="true" /></Btn>
                        </div>
                        <p>{t('events.propose.peopleIn')}</p>
                        <div className="lke-two">
                            <Field label={t('events.propose.decideBy')} id="pf-decide" type="date" value={form.decideDate} min={toFormFields(new Date()).date} max={form.startDate || undefined}
                                onChange={(e) => { setDecideTouched(true); set('decideDate')(e); }} />
                            <Field label={t('lke.propose.decideTime')} id="pf-decide-time" type="time" value={form.decideTime}
                                onChange={(e) => { setDecideTouched(true); set('decideTime')(e); }} />
                        </div>
                        <p>{t('events.propose.decideByHint')}</p>
                    </>, { hint: decideSummary })}
                    {disclosure(SlidersHorizontal, t('lke.propose.details'), <>
                        <Field label={t('events.propose.mapLink')} id="pf-map" inputMode="url" placeholder="https://maps.app.goo.gl/…" value={form.mapUrl} onChange={set('mapUrl')} />
                        <p>{venue?.mapUrl && form.mapUrl === venue.mapUrl ? t('events.propose.mapFromBusiness') : t('events.propose.mapLinkHint')}</p>
                        <Field label={t('events.propose.maxCapacity')} hint={t('events.propose.optional')} id="pf-max" type="number" inputMode="numeric" min={form.minAttendees} max={500}
                            placeholder={t('events.propose.maxCapacityPlaceholder')} value={form.maxAttendees} onChange={set('maxAttendees')} />
                        <p>{t('events.propose.maxCapacityHint')}</p>
                        <Field label={t('events.propose.cost')} id="pf-cost" maxLength={40} placeholder={t('events.propose.costPlaceholder')} value={form.priceLabel} onChange={set('priceLabel')} />
                    </>, { open: !!(form.maxAttendees || form.priceLabel) })}
                    {canInvite && disclosure(UserPlus, t('events.propose.invite'), <>
                        <MemberSearchSelect
                            value={invitees}
                            onChange={(list) => setInvitees(list.slice(0, MAX_INVITES))}
                            placeholder={t('events.propose.invitePlaceholder')}
                            taken={{
                                ...Object.fromEntries(goingIds.map((uid) => [uid, t('events.proposals.inLabel')])),
                                ...(user?.id ? { [user.id]: t('events.proposals.you') } : {}),
                            }}
                        />
                        <p>{t('events.propose.inviteHint')}</p>
                    </>, { open: invitees.length > 0 })}
                </div>

                {error && <p className="lke-error" role="alert">{error}</p>}
                <Btn block type="submit" icon={saving ? Loader2 : MessageCircle} disabled={saving || uploading}>
                    {saving ? t('events.propose.saving') : editing ? t('lke.form.saveChanges') : t('lke.propose.submit')}
                </Btn>
            </form>
        </main>
    );
}
