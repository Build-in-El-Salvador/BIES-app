import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    CalendarDays, CalendarPlus, CalendarCheck, MapPin, Bookmark, Video, Share, Check, MoreHorizontal, Edit3, Trash2,
    Flag, UserMinus, UserPlus, ChevronRight, ExternalLink, Lock, Loader2, User, Clock, Info, CheckCircle2, XCircle, Store, Ban, Repeat, Pencil, CalendarX, RotateCcw,
} from 'lucide-react';
import { discoveryApi, eventsApi } from '../services/api';
import { usePageActions } from '../design/chrome';
import { useAuth } from '../context/AuthContext';
import { useSatlantisWallet } from '../context/SatlantisWalletContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { useLightbox } from '../context/LightboxContext';
import { getAssetUrl } from '../utils/assets';
import { openExternal } from '../utils/openExternal';
import { publicUrl } from '../utils/publicUrl';
import { isNativePlatform } from '../utils/platform';
import { ticketsOnly } from '../utils/storeBuild';
import { hasCommunityAccess } from '../config/featureFlags';
import { isPlaceholderName } from '../utils/profileComplete';
import { bothTicketLinks, firstNameOf, fullDay, hostOf, invitesOpen, listingPath, needsStoreBilling, partnerPath, proposalNeeds, timeRange, whenShort } from '../utils/eventFormat';
import { dateChangeNotice, dateChip, repeatLabel, shortTime } from '../utils/eventRepeat';
import Avatar from '../components/Avatar';
import CoverPhoto from '../components/CoverPhoto';
import BackButton from '../components/BackButton';
import TranslatableText from '../components/TranslatableText';
import TicketPurchaseModal from '../components/TicketPurchaseModal';
import ModerationSheet from '../components/moderation/ModerationSheet';
import { useModerationDialogs } from '../components/moderation/useModerationDialogs';
import { BiesTag, PriceLine, TicketButton, namesText } from '../components/events/EventBits';
import { isOver, rsvpErrorText } from '../components/events/eventRsvp';
import InvitePill from '../components/events/InvitePill';
import InviteSheet from '../components/events/InviteSheet';
import biesLogo from '../assets/logo-icon.svg';
import '../components/moderation/Moderation.css';
import InitialAvatar from '../components/InitialAvatar';
import GuestEventDetail from './GuestEventDetail';

/**
 * An event, for members: its cover, when and where, who hosts it (a member
 * or a business, and co-hosts), its sponsors, what it's about and who's
 * going. Tickets are the host's page (Luma, pretix…), from a bar that stays
 * at the bottom; a free event with no ticket link has "I'm going" there.
 * A meetup a member proposed shows how many are in of how many it needs and
 * by when, with "I'm in" at the bottom, then "It's on" (or "Called off").
 * Its proposer can invite members (the ⋯ menu); a member invited sees
 * "Edwin invited you" until they answer. Only the proposer sees who's invited.
 * Where it is can be a business or farm on BIES: its card links to its page.
 * A repeating event shows how it repeats, its next date and the three after
 * it; "I'm going" is for its next date, and starts again after it. When the
 * next date is different (its own time or place), a notice says how; a
 * date called off shows crossed out. Its host side calls off one date (or
 * brings it back) from the ⋯ menu. Once it's all over it shows as ended, at
 * its last date, with nothing to answer.
 * Signed out, the route shows the shared preview instead (SharePreview).
 */

const pad = (n) => String(n).padStart(2, '0');
const icsDate = (d) => { const x = new Date(d); return `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}T${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}00Z`; };
const placeOf = (e) => (e.isOnline ? 'Online' : [e.locationName, e.locationAddress].filter(Boolean).join(', ') || e.location || '');
const plain = (html) => (html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/** Save it to a calendar: an .ics file on the web, Google Calendar in the phone app. */
function addToCalendar(event) {
    const end = event.endDate || new Date(new Date(event.startDate).getTime() + 2 * 3600_000).toISOString();
    const url = event.source === 'satlantis' ? event.ticketUrl : publicUrl(`/events/${event.id}`);
    if (isNativePlatform()) {
        const q = new URLSearchParams({
            action: 'TEMPLATE', text: event.title, dates: `${icsDate(event.startDate)}/${icsDate(end)}`,
            details: `${plain(event.description).slice(0, 500)}\n\n${url}`, location: placeOf(event),
        });
        openExternal(`https://calendar.google.com/calendar/render?${q}`);
        return;
    }
    const esc = (s) => String(s).replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
    const ics = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BIES//Events//EN', 'BEGIN:VEVENT',
        `UID:${event.id}@buildinelsalvador.com`, `DTSTAMP:${icsDate(new Date())}`,
        `DTSTART:${icsDate(event.startDate)}`, `DTEND:${icsDate(end)}`,
        `SUMMARY:${esc(event.title)}`, `DESCRIPTION:${esc(`${plain(event.description).slice(0, 500)}\n\n${url}`)}`,
        `LOCATION:${esc(placeOf(event))}`, `URL:${url}`, 'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
    a.download = `${event.title.replace(/[^\w-]+/g, '-').slice(0, 60) || 'event'}.ics`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const EventDetail = () => {
    const { id } = useParams();
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const location = useLocation();
    const navigate = useNavigate();
    const { user } = useAuth();
    const { flags, serverFlags } = useFeatureFlags();
    const memberWallet = useSatlantisWallet();
    const lightbox = useLightbox();
    const preview = location.state?.preview?.id === id ? location.state.preview : null;
    const [event, setEvent] = useState(preview);
    const [loadError, setLoadError] = useState(false);
    const [missing, setMissing] = useState(false);
    const [going, setGoing] = useState(null); // after a tap; null: as loaded
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState(false);
    const [menu, setMenu] = useState(false);
    const [sheet, setSheet] = useState(null); // 'delete' | 'callOff' | 'invite' | 'callOffDate'
    const [notice, setNotice] = useState('');
    // "I'm going" didn't save (full, offline…): said beside the button, for a while.
    const [rsvpError, setRsvpError] = useState('');
    useEffect(() => {
        if (!rsvpError) return undefined;
        const timer = setTimeout(() => setRsvpError(''), 6000);
        return () => clearTimeout(timer);
    }, [rsvpError]);
    const [ticket, setTicket] = useState(null);
    const [buying, setBuying] = useState(false);
    const [bookmark, setBookmark] = useState(null);
    const [savingBookmark, setSavingBookmark] = useState(false);
    useEffect(() => {
        if (!hasCommunityAccess(user) || (user.role === 'ATTENDEE' && !user.communityAccess) || !event?.id) return;
        let current = true;
        discoveryApi.state([{kind:'event',id:event.id}]).then(({items}) => {
            const item = items?.['event:' + event.id];
            if (current) setBookmark(item ? Boolean(item.saved) : null);
        }).catch(() => {});
        return () => { current = false; };
    }, [user?.id, user?.role, user?.communityAccess, event?.id]);
    async function saveEvent() {
        if (savingBookmark || bookmark === null) return;
        setSavingBookmark(true);
        try {
            await discoveryApi.mark('event', event.id, 'saved', !bookmark);
            setBookmark(!bookmark);
        } catch { setNotice(t('common.error')); }
        finally { setSavingBookmark(false); }
    }
    const menuButton = useRef(null);
    const { dialogs, openReport, openBlock } = useModerationDialogs({ onBlocked: () => navigate('/events') });

    const load = useCallback(async () => {
        try {
            setLoadError(false);
            const full = await eventsApi.get(id);
            setEvent(full);
            setMissing(false);
        } catch (err) {
            if (err?.status === 404 || err?.status === 403) setMissing(true);
            else setLoadError(true);
        }
    }, [id]);
    useEffect(() => { load(); }, [load]);

    // Sats tickets only while the wallet is on (the zaps switch), and never
    // in the store apps, whose wallet is Tickets only (storeBuild.js).
    const restrictedCheckout = needsStoreBilling(event, isNativePlatform());
    const satsTickets = event?.priceSats > 0 && !ticketsOnly() && serverFlags.zaps !== false && (flags.zaps || (memberWallet && flags.wallet !== false));
    useEffect(() => {
        if (!satsTickets || !event?.id) return;
        eventsApi.myEventTickets(event.id)
            .then((res) => setTicket((res?.data || res || []).find?.((tk) => tk.status === 'PAID') || null))
            .catch(() => {});
    }, [satsTickets, event?.id]);

    // The app bar's "…" (design study F5): this event's actions. Share and
    // Report are set further down, once the event is known (pageMore).
    const pageMore = useRef({});
    const canReportEvent = !!event && !event.canEdit && hasCommunityAccess(user) && (user.role !== 'ATTENDEE' || user.communityAccess);
    usePageActions(event && !missing ? {
        title: t('lk.actions.event'),
        context: true,
        tiles: [
            bookmark !== null && { id: 'save', label: t(bookmark ? 'lk.actions.unsaveEvent' : 'lk.actions.saveEvent'), icon: Bookmark, onClick: saveEvent },
            flags.events !== false && { id: 'yourEvents', label: t('lk.actions.yourEvents'), icon: CalendarDays, to: '/events?tab=going' },
        ].filter(Boolean),
        commands: [
            { id: 'share', label: t('lk.actions.shareEvent'), icon: Share, onClick: () => pageMore.current.share?.() },
            canReportEvent && { id: 'report', label: t('events.detail.report'), icon: Flag, report: true, onClick: () => pageMore.current.report?.() },
        ].filter(Boolean),
    } : null);

    if (missing) {
        return (
            <div className="container ev-missing">
                <BackButton fallback="/events" label={t('events.detail.back')} />
                <CalendarDays size={32} aria-hidden="true" />
                <h1>{t('events.detail.notFound')}</h1>
                <p>{t('events.detail.notFoundHint')}</p>
                <Link to="/events" className="ev-missing-link">{t('events.detail.back')}</Link>
                <style jsx>{`
                    .ev-missing { padding: 2rem 1rem 4rem; display: flex; flex-direction: column; align-items: center; gap: 10px; text-align: center; color: var(--color-gray-500); }
                    .ev-missing h1 { margin: 0; font-family: var(--font-display); color: var(--color-gray-900); }
                    .ev-missing :global(.ev-missing-link) { color: var(--color-primary); font-weight: 600; }
                `}</style>
            </div>
        );
    }
    if (!event && loadError) return <div className="container" role="status">
        <BackButton fallback="/events" label={t('events.detail.back')} />
        <p>{t('events.page.loadError')}</p>
        <button className="btn btn-primary" onClick={load}>{t('events.page.retry')}</button>
    </div>;
    if (!event) {
        return <div className="container" style={{ padding: '4rem 1rem', textAlign: 'center' }}><Loader2 size={28} style={{ animation: 'spin 1s linear infinite' }} /></div>;
    }

    const host = hostOf(event);
    // Report and Block are about the member who created it (a business's
    // event too): "Block Ana Pérez", never "Block Sunday Hike".
    const hostMember = { userId: event.hostId };
    const hostMemberName = isPlaceholderName(event.host?.profile?.name) ? '' : event.host.profile.name.trim();
    // Not on an official BIES event: its host is BIES (an admin posted it).
    const canBlockHost = !!event.hostId && event.hostId !== user?.id && !event.isOfficial;
    const partners = event.partners || [];
    const cohosts = partners.filter((p) => p.role === 'COHOST');
    const sponsors = partners.filter((p) => p.role === 'SPONSOR');
    const isGoing = going ?? event.rsvpStatus === 'GOING';
    const goingPeople = (event.going || []).filter((p) => p.id !== user?.id);
    const goingCount = Math.max(0, (event.goingCount || 0) - (event.rsvpStatus === 'GOING' ? 1 : 0)) + (isGoing ? 1 : 0);
    const kind = event.category ? t(`events.kinds.${event.category}`, { defaultValue: '' }) : '';
    const sections = (event.customSections || []).filter((s) => s && (s.body || s.content || s.imageUrl || s.images?.length));
    const isFull = 'canEdit' in event; // the card from the list is shown until the full event loads
    const hasTickets = !!(event.ticketUrl || event.bitcoinUrl);
    // Repeating: shown at its next date, which "going" is for. Once it's all
    // over (no dates ahead), at its last date, as ended: nothing to answer.
    const repeatText = repeatLabel(event.repeat, event.firstStartDate || event.startDate, t, lang);
    // (It shows its next date while it has one, so the date it shows is over only then.)
    const shownOver = isOver(event);
    const seriesOver = !!repeatText && shownOver;
    // A one-off that's over: nothing to answer either (saying "I'm going"
    // would still post it to the Feed).
    const oneOffOver = !repeatText && shownOver;
    // With tickets sold elsewhere, members still say they're going here.
    const rsvpRow = hasTickets && isFull && !seriesOver && !oneOffOver;

    const rsvp = async (next) => {
        setGoing(next);
        setBusy(true);
        setNotice('');
        setRsvpError('');
        try {
            const res = next ? await eventsApi.rsvp(event.id, 'GOING') : await eventsApi.cancelRsvp(event.id);
            // That made a proposal's number: it's on.
            if (res?.confirmed) { await load(); setGoing(null); }
        } catch (err) {
            setGoing(!next);
            // On a proposal, say why (called off, full…).
            const reason = err?.data?.reason;
            if (event.stage) setNotice(t(`events.proposals.errors.${reason}`, { defaultValue: t('events.proposals.errors.generic') }));
            // Otherwise beside the button: the server's reason (full…), or ours (offline…).
            else setRsvpError(rsvpErrorText(err, t('events.detail.rsvpFailed')));
            if (reason === 'called_off') load();
        } finally {
            setBusy(false);
        }
    };
    // An invite to a meetup: "Can't make it". The answer stays, so the
    // invite is closed and they aren't invited to it again.
    const decline = async () => {
        setBusy(true);
        setNotice('');
        try {
            await eventsApi.rsvp(event.id, 'NOT_GOING');
            await load();
        } catch (err) {
            setNotice(t(`events.proposals.errors.${err?.data?.reason}`, { defaultValue: t('events.proposals.errors.generic') }));
        } finally {
            setBusy(false);
        }
    };
    const share = async () => {
        const url = event.source === 'satlantis' ? event.ticketUrl : publicUrl(`/events/${event.id}`);
        try {
            if (navigator.share) { await navigator.share({ title: event.title, url }); return; }
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch { /* cancelled */ }
    };
    pageMore.current = {
        share,
        report: () => openReport({ type: 'event', id: event.id }, { name: hostMemberName, blockTarget: canBlockHost ? hostMember : undefined }),
    };
    const closeMenu = () => { setMenu(false); menuButton.current?.focus({ preventScroll: true }); };
    const takeNameOff = async () => {
        closeMenu();
        try {
            await Promise.all((event.myPartnerIds || []).map((pid) => eventsApi.removePartner(event.id, pid)));
            setNotice(t('events.detail.nameOff'));
            load();
        } catch { /* stays as it was */ }
    };
    const callOff = async () => {
        setBusy(true);
        try {
            await eventsApi.callOff(event.id);
            await load();
        } catch {
            setNotice(t('events.proposals.errors.generic'));
        } finally {
            setBusy(false);
            setSheet(null);
        }
    };
    // One date of a repeating event (its key), called off or brought back; the members going to it are told.
    const setDateOff = async (key, off) => {
        setBusy(true);
        setNotice('');
        try {
            await (off ? eventsApi.callOffDate(event.id, key) : eventsApi.restoreDate(event.id, key));
            await load();
            setGoing(null); // its next date may be another one now
            setNotice(t(off ? 'events.dates.calledOffNotice' : 'events.dates.restoredNotice', { date: dateChip(key, lang) }));
        } catch {
            setNotice(t('events.dates.failed'));
        } finally {
            setBusy(false);
            setSheet(null);
        }
    };
    const remove = async () => {
        setBusy(true);
        try {
            await eventsApi.delete(event.id);
            navigate('/events', { replace: true });
        } catch {
            setBusy(false);
            setSheet(null);
        }
    };
    const canReport = !event.canEdit && hasCommunityAccess(user) && (user.role !== 'ATTENDEE' || user.communityAccess);
    const hasMenu = (isFull || event.source === 'satlantis') &&
        (event.canEdit || event.canDelete || event.myPartnerIds?.length > 0 || canReport);
    // A proposed meetup: where it stands. The tagged business or farm, as it is now.
    const stage = event.stage || null;
    const proposed = stage === 'proposed';
    const needs = proposed ? proposalNeeds({ ...event, goingCount }) : 0;
    const venue = event.venueListing || null;
    const mine = !!user && event.hostId === user.id;
    const closed = proposed && !!event.decideBy && new Date(event.decideBy).getTime() < Date.now();
    // Invited and not answered (nor tapped here yet): who invited me.
    const invitedBy = going === null && !isGoing && stage !== 'calledOff' ? event.myInvite?.by || null : null;
    // "You and Edwin Rivas are in": named as many as are shown.
    const inList = [...(isGoing ? [t('events.proposals.you')] : []), ...goingPeople.map((p) => p.profile?.name).filter((n) => n && !isPlaceholderName(n))];
    const inLine = inList.length === 1 && isGoing ? t('events.proposals.firstIn')
        : inList.length ? t('events.proposals.whoIn', { names: namesText(inList, t), count: inList.length }) : '';
    // Called off by its proposer: once it was on, or before the deadline (the deadline itself is the other way).
    const byProposer = !!event.confirmedAt || (event.calledOffAt && event.decideBy && new Date(event.calledOffAt) < new Date(event.decideBy));
    const started = new Date(event.startDate).getTime() <= Date.now();
    // Repeating: shown at its next date, which "going" is for (none once it's all over).
    const nextDay = repeatText && !seriesOver ? dateChip(event.startDate, lang) : '';
    // Its dates (a called-off one too, until it passes); just this one while the page loads.
    const dates = !repeatText || seriesOver ? []
        : event.upcomingDates?.length ? event.upcomingDates
            : [{ key: event.occurrence || event.startDate, startDate: event.startDate, changed: !!event.dateChanged, calledOff: false }];
    const nextIndex = dates.findIndex((d) => !d.calledOff);
    const calledOff = dates.filter((d) => d.calledOff);
    // A date is named by its usual day ("Sat 7 Nov"), even when it's moved.
    const keyDay = repeatText && event.occurrence ? dateChip(event.occurrence, lang) : '';
    // The When line is how it repeats, at its usual time: the next date's own time is in its notice.
    const usualStart = keyDay ? event.occurrence : event.startDate;
    const usualEnd = !keyDay ? event.endDate
        : event.firstEndDate ? new Date(new Date(event.occurrence).getTime() + (new Date(event.firstEndDate) - new Date(event.firstStartDate))).toISOString() : null;
    const changeNotice = keyDay ? dateChangeNotice(event.dateChange, t, lang) : null;
    const mapUrl = event.locationMapUrl || venue?.mapUrl || (event.locationAddress || event.locationName
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([event.locationName, event.locationAddress].filter(Boolean).join(', '))}`
        : '');

    // A signed-out visitor: the design study's public event page.
    if (!user && event.source === 'satlantis') return <GuestEventDetail event={event} share={share} copied={copied} restricted={restrictedCheckout} kind={kind} />;

    const eventActions = <>
                            {bookmark !== null && <button type="button" className="luma-event-icon" aria-label={t('luma.save')} aria-pressed={bookmark} disabled={savingBookmark} onClick={saveEvent}><Bookmark size={19} fill={bookmark ? 'currentColor' : 'none'}/></button>}
                            <button type="button" className="luma-event-icon" onClick={share} aria-label={t('events.detail.share')}>{copied ? <Check size={19}/> : <Share size={19}/>}</button>
    </>;
    return (
        <div className="event-page">
            {dialogs}
            <div className="ev-hero-wrap">
                <div className={`ev-hero${event.thumbnail ? '' : ' empty'}`}>
                    {event.thumbnail && (
                        <button type="button" className="ev-hero-photo" onClick={() => lightbox.open(getAssetUrl(event.thumbnail))} aria-label={event.title}>
                            <CoverPhoto src={event.thumbnail} frame={event.coverFrame} />
                        </button>
                    )}
                    <BackButton fallback="/events" overlay label={t('events.detail.back')} />
                    {event.isOfficial && <span className="ev-hero-tag"><BiesTag /></span>}
                    {proposed && <span className="ev-hero-tag"><span className="ev-proposed-tag">{t('events.proposals.tagNeeds', { count: needs })}</span></span>}
                </div>
                <div className="ev-hero-tools">

                    {hasMenu && (
                        <button ref={menuButton} type="button" className="ev-tool" aria-label={t('events.detail.more')} aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
                            <MoreHorizontal size={20} />
                        </button>
                    )}
                    {hasMenu && menu && (
                        <>
                            <div className="ev-menu-backdrop" onClick={() => setMenu(false)} />
                            <div className="ev-menu" role="menu">
                                {event.canEdit && stage !== 'calledOff' && (
                                    <button type="button" role="menuitem" onClick={() => { setMenu(false); navigate(stage && event.canDelete ? `/events/propose/${event.id}` : `/events/edit/${event.id}`); }}>
                                        <Edit3 size={16} /> {t('events.detail.edit')}
                                    </button>
                                )}
                                {event.canDelete && keyDay && !started && (
                                    <button type="button" role="menuitem" onClick={() => { closeMenu(); setSheet('callOffDate'); }}>
                                        <CalendarX size={16} /> {t('events.dates.callOff', { date: keyDay })}
                                    </button>
                                )}
                                {event.canDelete && calledOff.filter((d) => new Date(d.startDate).getTime() > Date.now()).map((d) => (
                                    <button key={d.key} type="button" role="menuitem" disabled={busy} onClick={() => { closeMenu(); setDateOff(d.key, false); }}>
                                        <RotateCcw size={16} /> {t('events.dates.restore', { date: dateChip(d.key, lang) })}
                                    </button>
                                ))}
                                {mine && invitesOpen(event) && (
                                    <button type="button" role="menuitem" onClick={() => { closeMenu(); setSheet('invite'); }}>
                                        <UserPlus size={16} /> {t('events.proposals.inviteMembers')}
                                    </button>
                                )}
                                {event.canDelete && (stage === 'proposed' || stage === 'on') && !started && (
                                    <button type="button" role="menuitem" onClick={() => { closeMenu(); setSheet('callOff'); }}>
                                        <Ban size={16} /> {t('events.proposals.callOff')}
                                    </button>
                                )}
                                {event.myPartnerIds?.length > 0 && (
                                    <button type="button" role="menuitem" onClick={takeNameOff}><UserMinus size={16} /> {t('events.detail.takeNameOff')}</button>
                                )}
                                {event.canDelete && (
                                    <button type="button" role="menuitem" className="danger" onClick={() => { closeMenu(); setSheet('delete'); }}><Trash2 size={16} /> {t('events.detail.delete')}</button>
                                )}
                                {canReport && (
                                    <button type="button" role="menuitem" onClick={() => { closeMenu(); openReport({ type: 'event', id: event.id }, { name: hostMemberName, blockTarget: canBlockHost ? hostMember : undefined }); }}>
                                        <Flag size={16} /> {t('events.detail.report')}
                                    </button>
                                )}
                                {canReport && canBlockHost && (
                                    <button type="button" role="menuitem" className="danger" onClick={() => { closeMenu(); openBlock(hostMember, { name: hostMemberName }); }}>
                                        <Ban size={16} /> {t('events.detail.blockHost')}
                                    </button>
                                )}
                            </div>
                        </>
                    )}
                </div>
            </div>

            <div className="ev-body">
                {notice && <p className="ev-notice" role="status">{notice}</p>}
                {changeNotice && (
                    <p className="ev-notice ev-date-notice">
                        <Pencil size={15} aria-hidden="true" />
                        <span>{changeNotice.lead}{changeNotice.usual && ` ${changeNotice.usual}`}</span>
                    </p>
                )}
                {event.canEdit && (event.visibility === 'DRAFT' || event.visibility === 'PRIVATE') && (
                    <p className="ev-notice"><Lock size={15} aria-hidden="true" /> {event.visibility === 'DRAFT' ? t('events.detail.draft') : t('events.detail.private')}</p>
                )}
                {/* Over (a series: all of it): opened from an old link, it still looks like one that's on otherwise. */}
                {shownOver && stage !== 'calledOff' && (
                    <p className="ev-notice ended" role="status" data-testid="event-ended"><CalendarCheck size={15} aria-hidden="true" /> {t('events.detail.ended')}</p>
                )}
                {stage === 'on' && (
                    <div className="ev-stage on" role="status">
                        <CheckCircle2 size={22} aria-hidden="true" />
                        <span><b>{t('events.proposals.itsOn')}</b>{t('events.proposals.itsOnHint')}</span>
                    </div>
                )}
                {stage === 'calledOff' && (
                    <div className="ev-stage off" role="status">
                        <XCircle size={22} aria-hidden="true" />
                        <span><b>{t('events.proposals.calledOff')}</b>{byProposer ? t('events.proposals.calledOffByHost') : t('events.proposals.calledOffHint', { when: whenShort(event.decideBy, lang) })}</span>
                    </div>
                )}
                <div className="ev-head">
                    {/* Once it's on, there's no "Are you in?" to say it by. */}
                    {invitedBy && !proposed && <InvitePill by={invitedBy} />}
                    {stage ? <p className="ev-kind">{t('events.proposals.kind')}</p> : kind && <p className="ev-kind">{kind}</p>}
                    <h1 className="ev-title">{event.title}</h1>
                </div>

                {proposed && (
                    <div className="ev-proposal">
                        <div className="ev-proposal-top">
                            <b>{t('events.proposals.progress', { going: goingCount, min: event.minAttendees })}</b>
                            {needs > 0 && <span>{t('events.proposals.needs', { count: needs })}</span>}
                        </div>
                        <div className="ev-proposal-track" aria-hidden="true"><span style={{ width: `${Math.min(100, (goingCount / (event.minAttendees || 1)) * 100)}%` }} /></div>
                        {(goingPeople.length > 0 || isGoing) && (
                            <div className="ev-proposal-who">
                                <span className="ev-going-pile">
                                    {goingPeople.slice(0, 4).map((p) => (
                                        <span key={p.id} className="ev-going-face"><Avatar src={p.profile?.avatar} size={28} fallback={<InitialAvatar name={p.profile?.name} />} /></span>
                                    ))}
                                </span>
                                {inLine && <span>{inLine}</span>}
                            </div>
                        )}
                        <p className="ev-proposal-deadline">
                            <Clock size={16} aria-hidden="true" />
                            <span><b>{t('events.proposals.decideBy', { when: whenShort(event.decideBy, lang) })}</b> {t('events.proposals.decideByHint', { min: event.minAttendees })}</span>
                        </p>
                        {event.maxAttendees > 0 && <p className="ev-proposal-max">{t('events.proposals.upTo', { count: event.maxAttendees })}</p>}
                    </div>
                )}

                <div className="ev-facts">
                    <div className={`ev-fact${repeatText ? ' repeats' : ''}`}>
                        <span className="ev-fact-icon">{repeatText ? <Repeat size={19} aria-hidden="true" /> : <CalendarDays size={19} aria-hidden="true" />}</span>
                        <span className="ev-fact-text">
                            <b>{repeatText || fullDay(event.startDate, lang)}</b>
                            <span>{timeRange(usualStart, usualEnd, lang)}</span>
                        </span>
                        <button type="button" className="ev-fact-link" onClick={() => addToCalendar(event)}>
                            <CalendarPlus size={15} aria-hidden="true" /> {t('events.detail.addToCalendar')}
                        </button>
                        {dates.length > 0 && (
                            // Its next date (with its own time when it has one), then the ones after it; one called off crossed out.
                            <ul className="ev-dates">
                                {dates.map((d, i) => (
                                    <li key={d.key} className={i === nextIndex ? 'next' : d.calledOff ? 'off' : ''}>
                                        {i === nextIndex
                                            ? [t('events.repeat.next'), dateChip(d.startDate, lang), ...(d.changed ? [shortTime(d.startDate, lang)] : [])].join(' · ')
                                            : dateChip(d.calledOff ? d.key : d.startDate, lang, { weekday: false })}
                                    </li>
                                ))}
                            </ul>
                        )}
                        {calledOff.map((d) => (
                            <p key={d.key} className="ev-date-off">{t('events.dates.noEventOn', { title: event.title, date: dateChip(d.key, lang) })}</p>
                        ))}
                        {seriesOver && (
                            // All over: its last date.
                            <ul className="ev-dates">
                                <li data-testid="series-ended">{`${t('events.repeat.ended')} · ${dateChip(event.startDate, lang)}`}</li>
                            </ul>
                        )}
                    </div>
                    {event.isOnline ? (
                        <div className="ev-fact">
                            <span className="ev-fact-icon"><Video size={19} aria-hidden="true" /></span>
                            <span className="ev-fact-text"><b>{t('events.detail.online')}</b></span>
                            {event.onlineUrl && (
                                <button type="button" className="ev-fact-link" onClick={() => openExternal(event.onlineUrl)}>{t('events.detail.joinLink')} <ExternalLink size={13} aria-hidden="true" /></button>
                            )}
                        </div>
                    ) : (venue || event.locationName || event.locationAddress || event.location) && (
                        <div className="ev-fact">
                            <span className="ev-fact-icon"><MapPin size={19} aria-hidden="true" /></span>
                            <span className="ev-fact-text">
                                <b>{venue?.name || event.locationName || event.location}</b>
                                {(venue ? venue.location : event.locationAddress) && <span>{venue ? venue.location : event.locationAddress}</span>}
                            </span>
                            {mapUrl && <button type="button" className="ev-fact-link" onClick={() => openExternal(mapUrl)}>{t('events.detail.map')}</button>}
                        </div>
                    )}
                </div>

                {venue && (
                    <section aria-labelledby="ev-where">
                        <h2 id="ev-where" className="ev-h">{t('events.proposals.where')}</h2>
                        <Link to={listingPath(venue)} className="ev-venue">
                            <span className="ev-venue-photo"><Avatar src={venue.photo || venue.logo} size={64} fallback={<Store size={22} />} /></span>
                            <span className="ev-venue-text">
                                <b>{venue.name}</b>
                                <span>{[venue.category && t(`directory.categories.${venue.category}`, { defaultValue: '' }), venue.pricing].filter(Boolean).join(' · ')}</span>
                                {venue.location && <span>{venue.location}</span>}
                            </span>
                            <ChevronRight size={18} className="pr-go" />
                        </Link>
                    </section>
                )}

                {event.showHostedBy !== false && <section className="ev-people" aria-labelledby="ev-hosts">
                    <h2 id="ev-hosts" className="ev-h">{stage ? t('events.proposals.proposedBy') : t('events.detail.hostedBy')}</h2>
                    <div className="ev-person-list">
                        <PersonRow
                            to={host.path}
                            image={host.isOfficial ? biesLogo : host.image}
                            round={host.kind === 'member'}
                            name={isPlaceholderName(host.name) ? t('directory.ownership.aMember') : host.name}
                            sub={host.isOfficial ? t('events.card.biesEvent') : host.kind === 'listing' ? t('events.detail.business') : t('events.detail.member')}
                        />
                        {cohosts.map((p) => (
                            <PersonRow
                                key={p.id}
                                to={partnerPath(p)}
                                href={p.kind === 'other' ? p.url : ''}
                                image={p.image}
                                round={p.kind === 'member'}
                                name={p.name}
                                sub={t('events.detail.cohost')}
                            />
                        ))}
                    </div>
                </section>}

                {sponsors.length > 0 && (
                    <section aria-labelledby="ev-sponsors">
                        <h2 id="ev-sponsors" className="ev-h">{t('events.detail.sponsoredBy')}</h2>
                        <ul className="ev-sponsors">
                            {sponsors.map((p) => <li key={p.id}><SponsorTile partner={p} /></li>)}
                        </ul>
                    </section>
                )}

                {event.description && (
                    <TranslatableText
                        title={t('events.detail.about')}
                        titleStyle={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: 'var(--color-gray-500)' }}
                        text={event.description}
                        // A member's meetup: plain text, as typed (its line breaks kept).
                        isHtml={!stage}
                        className={stage ? 'ev-about ev-about-text' : 'ev-about rich-text-content'}
                    />
                )}

                {Array.isArray(event.galleryPhotos) && event.galleryPhotos.length > 0 && <section><h2 className="ev-h">{t('opportunities.photos')}</h2><div className="luma-gallery">{event.galleryPhotos.map((url,i) => <button key={url+i} aria-label={t('opportunities.photos') + ' ' + (i+1)} onClick={() => lightbox.open(getAssetUrl(url))}><img alt="" src={getAssetUrl(url)}/></button>)}</div></section>}
                {sections.map((s, i) => (
                    <section key={i} className="ev-section">
                        {s.title && <h2 className="ev-h">{s.title}</h2>}
                        {(s.body || s.content) && <TranslatableText text={s.body || s.content} isHtml className="rich-text-content" />}
                        {[s.imageUrl, ...(s.images || [])].filter(Boolean).length > 0 && (
                            <div className="ev-photos">
                                {[s.imageUrl, ...(s.images || [])].filter(Boolean).map((src, j) => (
                                    <button key={j} type="button" onClick={() => lightbox.open(getAssetUrl(src))}><img src={getAssetUrl(src)} alt="" /></button>
                                ))}
                            </div>
                        )}
                    </section>
                ))}

                {stage && (
                    <p className="ev-not-bies"><Info size={15} aria-hidden="true" /> {t('events.proposals.notBies')}</p>
                )}

                {!proposed && stage !== 'calledOff' && (goingCount > 0 || rsvpRow) && (
                    <div className={`ev-going${rsvpRow ? ' rsvp' : ''}`}>
                        {goingPeople.length > 0 && (
                            <span className="ev-going-pile">
                                {goingPeople.slice(0, 3).map((p) => (
                                    <span key={p.id} className="ev-going-face"><Avatar src={p.profile?.avatar} size={28} fallback={<InitialAvatar name={p.profile?.name} />} /></span>
                                ))}
                            </span>
                        )}
                        {rsvpRow ? (
                            <span className="ev-going-text">
                                <b>{nextDay
                                    ? (isGoing ? t('events.detail.youreGoingOn', { date: nextDay }) : t('events.detail.rsvpAskOn', { date: nextDay }))
                                    : (isGoing ? t('events.detail.youreGoing') : t('events.detail.rsvpAsk'))}</b>
                                <small>{goingCount > 0 ? t('events.detail.going', { count: goingCount }) : t('events.detail.rsvpHint')}</small>
                            </span>
                        ) : (
                            <span className="ev-going-text">{nextDay ? t('events.detail.goingOn', { count: goingCount, date: nextDay }) : t('events.detail.going', { count: goingCount })}</span>
                        )}
                        {rsvpRow && (
                            <button type="button" className={`ev-going-btn${isGoing ? ' on' : ''}`} aria-pressed={isGoing} disabled={busy} onClick={() => rsvp(!isGoing)}>
                                {isGoing && <Check size={15} aria-hidden="true" />} {isGoing ? t('events.card.going') : t('events.detail.imGoing')}
                            </button>
                        )}
                    </div>
                )}
                {rsvpRow && rsvpError && <p className="ev-notice ev-rsvp-error" role="alert">{rsvpError}</p>}
            </div>

            {stage !== 'calledOff' && !seriesOver && !oneOffOver && (
            <div className={`ev-bar${!proposed && !satsTickets && bothTicketLinks(event) ? ' two' : ''}`}>
                {/* "I'm going" (a free event's, below) didn't save: said just above the bar. */}
                {!rsvpRow && rsvpError && <p className="ev-notice ev-rsvp-error ev-bar-error" role="alert">{rsvpError}</p>}
                {proposed ? (
                    <>
                        <span className="ev-bar-who">
                            {invitedBy && !closed && (
                                <span className="ev-bar-face" aria-hidden="true">
                                    <Avatar src={invitedBy.avatar} size={36} fallback={<InitialAvatar name={invitedBy.name} />} />
                                </span>
                            )}
                            <span className="ev-bar-text">
                                <b>
                                    {mine ? t('events.proposals.youProposed') : isGoing ? t('events.proposals.youreIn') : closed ? t('events.proposals.joinClosed')
                                        : invitedBy ? t('events.proposals.invitedYouAsk', { name: firstNameOf(invitedBy.name) || t('directory.ownership.aMember') })
                                            : t('events.proposals.areYouIn')}
                                </b>
                                <small>{t('events.proposals.goesAheadWhen', { count: needs })}</small>
                                {invitedBy && !closed && (
                                    <button type="button" className="ev-decline" onClick={decline} disabled={busy} data-testid="invite-decline">
                                        {t('events.proposals.cantMakeIt')}
                                    </button>
                                )}
                            </span>
                        </span>
                        <div className="luma-ticket-actions">
                        {mine ? (
                            // Whoever proposed it is in already: they bring people, by
                            // invite while it can still take them, else a shared link.
                            invitesOpen(event) ? (
                                <button type="button" className="ev-in on" onClick={() => setSheet('invite')}>
                                    <UserPlus size={16} aria-hidden="true" /> {t('events.proposals.inviteMembers')}
                                </button>
                            ) : (
                                <button type="button" className="ev-in on" onClick={share}>
                                    <Share size={16} aria-hidden="true" /> {t('events.detail.share')}
                                </button>
                            )
                        ) : (
                            <button type="button" className={`ev-in${isGoing ? ' on' : ''}`} aria-pressed={isGoing} disabled={busy || !isFull || (closed && !isGoing)} onClick={() => rsvp(!isGoing)}>
                                {isGoing && <Check size={16} aria-hidden="true" />} {isGoing ? t('events.proposals.in') : t('events.proposals.imIn')}
                            </button>
                        )}
                            {!(mine && !invitesOpen(event)) && eventActions}
                        </div>
                    </>
                ) : restrictedCheckout ? (
                    <>
                        <span className="ev-bar-text">{t(ticket ? 'events.detail.ticketBought' : 'luma.onlineCheckoutUnavailable')}</span>
                        <div className="luma-ticket-actions">{eventActions}</div>
                    </>
                ) : satsTickets ? (
                    <>
                        <PriceLine event={{ ...event, priceLabel: `${Number(event.priceSats).toLocaleString()} sats`, ticketUrl: '', bitcoinUrl: '' }} />
                        <div className="luma-ticket-actions">{ticket
                            ? <span className="ev-have"><Check size={16} /> {t('events.detail.ticketBought')}</span>
                            : <button type="button" className="ev-buy" onClick={() => setBuying(true)}>{t('events.detail.buySats', { sats: Number(event.priceSats).toLocaleString() })}</button>}{eventActions}</div>
                    </>
                ) : (
                    <>
                        {/* A repeating free event: which date "I'm going" is for. */}
                        <PriceLine
                            event={event}
                            note={nextDay && !hasTickets ? (isGoing ? t('events.detail.youreGoingOn', { date: nextDay }) : t('events.detail.rsvpAskOn', { date: nextDay })) : ''}
                        />
                        <div className="luma-ticket-actions">
                            {event.source === 'satlantis'
                                ? <button type="button" className="luma-buy" onClick={() => setSheet('providerTickets')}>{t('luma.tickets')}</button>
                                : <TicketButton event={event} size="lg" going={isGoing} onGoing={rsvp} busy={busy} />}
                            {eventActions}
                        </div>
                    </>
                )}
            </div>
            )}

            {(stage === 'calledOff' || seriesOver || oneOffOver) && <button className="luma-event-icon" type="button" onClick={share} aria-label={t('events.detail.share')}><Share size={18}/></button>}
                {event.source === 'satlantis' && !restrictedCheckout && <a className="luma-powered" href={event.ticketUrl} target="_blank" rel="noopener noreferrer">{t('luma.powered')} <ExternalLink size={12}/></a>}
            {sheet === 'providerTickets' && !restrictedCheckout && event.source === 'satlantis' && /^satlantis-[1-9]\d*$/.test(event.id) && <ModerationSheet title={t('luma.checkout')} onClose={() => setSheet(null)}>
                <iframe className="luma-ticket-frame" title={t('luma.checkout')} src={'https://www.satlantis.io/embed/events/' + event.id.slice('satlantis-'.length) + '/tickets'} allow="payment" referrerPolicy="strict-origin-when-cross-origin"/>
                <a className="luma-powered" href={event.ticketUrl} target="_blank" rel="noopener noreferrer">{t('luma.openEvent')} <ExternalLink size={14}/></a>
            </ModerationSheet>}
            {buying && !restrictedCheckout && (
                <TicketPurchaseModal
                    open
                    onClose={() => setBuying(false)}
                    event={{ id: event.id, title: event.title, priceSats: event.priceSats }}
                    onPurchased={(tk) => { setTicket(tk); setBuying(false); setGoing(true); }}
                />
            )}
            {sheet === 'callOffDate' && (
                <ModerationSheet title={t('events.dates.callOffTitle', { date: keyDay })} onClose={() => setSheet(null)}>
                    <p className="mod-muted">{t('events.dates.callOffConfirm', { title: event.title, date: keyDay })}</p>
                    <div className="mod-actions">
                        <button type="button" className="mod-button secondary" onClick={() => setSheet(null)}>{t('events.dates.keep')}</button>
                        <button type="button" className="mod-button danger" onClick={() => setDateOff(event.occurrence, true)} disabled={busy}>
                            {busy && <Loader2 size={18} className="mod-spin" />} {t('events.dates.callOffYes')}
                        </button>
                    </div>
                </ModerationSheet>
            )}
            {sheet === 'callOff' && (
                <ModerationSheet title={t('events.proposals.callOff')} onClose={() => setSheet(null)}>
                    <p className="mod-muted">{t('events.proposals.callOffConfirm')}</p>
                    <div className="mod-actions">
                        <button type="button" className="mod-button secondary" onClick={() => setSheet(null)}>{t('events.proposals.keep')}</button>
                        <button type="button" className="mod-button danger" onClick={callOff} disabled={busy}>
                            {busy && <Loader2 size={18} className="mod-spin" />} {t('events.proposals.callOff')}
                        </button>
                    </div>
                </ModerationSheet>
            )}
            {sheet === 'invite' && (
                <InviteSheet
                    event={event}
                    me={user?.id}
                    onClose={() => setSheet(null)}
                    onSent={(count) => {
                        setSheet(null);
                        setNotice(count ? t('events.proposals.invitesSent', { count }) : t('events.proposals.invitesNone'));
                        load();
                    }}
                />
            )}
            {sheet === 'delete' && (
                <ModerationSheet title={t('events.detail.delete')} onClose={() => setSheet(null)}>
                    <p className="mod-muted">{t('events.detail.deleteConfirm')}</p>
                    <div className="mod-actions">
                        <button type="button" className="mod-button secondary" onClick={() => setSheet(null)}>{t('events.detail.cancel')}</button>
                        <button type="button" className="mod-button danger" onClick={remove} disabled={busy}>
                            {busy && <Loader2 size={18} className="mod-spin" />} {t('events.detail.deleteYes')}
                        </button>
                    </div>
                </ModerationSheet>
            )}

            <style jsx>{`
                .event-page { padding-bottom: 1rem; }
                .ev-hero-wrap { position: relative; max-width: 760px; margin: 0 auto; }
                .ev-hero { position: relative; aspect-ratio: 16 / 10; max-height: 52vh; overflow: hidden; background: var(--color-gray-100); }
                .ev-hero.empty { background: linear-gradient(135deg, rgba(0, 71, 171, 0.18), rgba(255, 91, 0, 0.12)); }
                .ev-hero-photo { position: absolute; inset: 0; border: 0; padding: 0; background: none; cursor: zoom-in; }
                .ev-hero :global(.bies-back) { position: absolute; left: 12px; top: 12px; z-index: 2; }
                .ev-hero-tag { position: absolute; left: 12px; bottom: 12px; z-index: 2; }
                .ev-proposed-tag { display: inline-flex; align-items: center; height: 28px; padding: 0 12px; border-radius: var(--radius-full); background: rgba(255, 255, 255, 0.96); color: var(--color-orange-text); font-size: 0.8rem; font-weight: 700; }
                .ev-stage { display: flex; gap: 12px; align-items: flex-start; padding: 14px; border-radius: 16px; font-size: 0.9rem; line-height: 1.4; }
                .ev-stage :global(svg) { flex: none; margin-top: 1px; }
                .ev-stage b { display: block; font-size: 1.05rem; }
                .ev-stage.on { background: var(--color-success-bg, #ECFDF5); border: 1px solid #A7F3D0; color: #065F46; }
                .ev-stage.off { background: var(--color-gray-100); border: 1px solid var(--color-gray-200); color: var(--color-gray-700); }
                .ev-proposal { display: flex; flex-direction: column; gap: 10px; padding: 16px; border-radius: 16px; background: var(--color-surface); border: 1px solid var(--color-gray-200); }
                .ev-proposal-top { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
                .ev-proposal-top b { font-family: var(--font-display); font-size: 1.7rem; line-height: 1; color: var(--color-gray-900); }
                .ev-proposal-top span { font-size: 0.875rem; font-weight: 700; color: var(--color-orange-text); }
                .ev-proposal-track { height: 8px; border-radius: 999px; background: var(--color-gray-100); overflow: hidden; }
                .ev-proposal-track span { display: block; height: 100%; border-radius: 999px; background: var(--color-secondary); }
                .ev-proposal-who { display: flex; align-items: center; gap: 10px; font-size: 0.875rem; color: var(--color-gray-500); }
                .ev-proposal-deadline { margin: 0; display: flex; gap: 8px; align-items: flex-start; padding-top: 10px; border-top: 1px solid var(--color-gray-200); font-size: 0.85rem; color: var(--color-gray-500); }
                .ev-proposal-deadline :global(svg) { flex: none; margin-top: 2px; }
                .ev-proposal-deadline b { color: var(--color-gray-900); }
                .ev-proposal-max { margin: 0; font-size: 0.85rem; color: var(--color-gray-500); }
                .ev-body :global(.ev-venue) {
                    display: flex; align-items: center; gap: 12px; padding: 12px; text-decoration: none; color: inherit;
                    background: var(--color-surface); border: 1px solid var(--color-gray-200); border-radius: 16px;
                }
                .ev-venue-photo { width: 64px; height: 64px; border-radius: 14px; overflow: hidden; flex: none; background: var(--color-gray-100); display: flex; align-items: center; justify-content: center; color: var(--color-gray-400); }
                .ev-venue-photo :global(img) { width: 100%; height: 100%; object-fit: cover; display: block; }
                .ev-venue-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
                .ev-venue-text b { font-family: var(--font-display); font-size: 1.2rem; line-height: 1.1; color: var(--color-gray-900); }
                .ev-venue-text span { font-size: 0.82rem; color: var(--color-gray-500); }
                .ev-not-bies { margin: 0; display: flex; align-items: center; gap: 8px; font-size: 0.82rem; color: var(--color-gray-500); }
                .ev-head { display: flex; flex-direction: column; gap: 8px; }
                .ev-head .ev-kind { margin-bottom: -4px; }
                .ev-bar-who { display: flex; align-items: center; gap: 10px; min-width: 0; }
                .ev-bar-face { width: 36px; height: 36px; border-radius: 50%; overflow: hidden; flex: none; background: var(--color-orange-tint); border: 1px solid rgba(255, 91, 0, 0.3); box-sizing: border-box; display: flex; align-items: center; justify-content: center; }
                .ev-bar-face :global(img) { width: 100%; height: 100%; object-fit: cover; display: block; }
                .ev-bar-text { display: flex; flex-direction: column; min-width: 0; }
                .ev-bar-text b { font-size: 0.95rem; color: var(--color-gray-900); }
                .ev-bar-text small { font-size: 0.8rem; color: var(--color-gray-500); }
                .ev-decline { align-self: flex-start; margin-top: 2px; padding: 4px 0; min-height: 0; border: 0; background: none; font-size: 0.82rem; font-weight: 600; color: var(--color-primary); cursor: pointer; }
                .ev-decline:disabled { opacity: 0.6; }
                .ev-in {
                    flex: none; display: inline-flex; align-items: center; gap: 6px; height: 48px; padding: 0 24px; border-radius: var(--radius-full); cursor: pointer;
                    border: 1.5px solid var(--color-primary); background: var(--color-primary); color: #FFFFFF; font-size: 0.95rem; font-weight: 700;
                }
                .ev-in.on { background: var(--color-surface); color: var(--color-primary); }
                .ev-in:disabled { opacity: 0.7; cursor: default; }
                .ev-hero-tools { position: absolute; right: 12px; bottom: 12px; z-index: 5; display: flex; gap: 8px; align-items: center; }
                .ev-tool {
                    width: 40px; height: 40px; border-radius: 50%; border: 0; cursor: pointer;
                    display: flex; align-items: center; justify-content: center;
                    background: rgba(255, 255, 255, 0.95); color: #0F172A; box-shadow: 0 1px 4px rgba(15, 23, 42, 0.2);
                }
                .ev-menu-backdrop { position: fixed; inset: 0; z-index: 4; }
                .ev-menu {
                    position: absolute; right: 0; top: 46px; z-index: 6; min-width: 220px; padding: 6px;
                    background: var(--color-surface); border: 1px solid var(--color-gray-200); border-radius: var(--radius-lg); box-shadow: var(--shadow-lg);
                    display: flex; flex-direction: column;
                }
                .ev-menu button {
                    display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 0; background: none; cursor: pointer;
                    border-radius: var(--radius-md); font-size: 0.9rem; color: var(--color-gray-800); text-align: left;
                }
                .ev-menu button:hover { background: var(--color-gray-100); }
                .ev-menu button.danger { color: #DC2626; }
                .ev-body { max-width: 760px; margin: 0 auto; padding: 1.25rem 1rem 0; display: flex; flex-direction: column; gap: 18px; }
                .ev-notice { margin: 0; display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: var(--radius-md); background: var(--color-orange-tint); color: var(--color-orange-text); font-size: 0.875rem; }
                .ev-notice.ended { background: var(--color-gray-100); color: var(--color-gray-700); }
                .ev-kind { margin: 0 0 4px; font-size: 0.85rem; font-weight: 600; color: var(--color-primary); }
                .ev-title { margin: 0; font-family: var(--font-display); font-size: 2rem; line-height: 1.05; color: var(--color-gray-900); text-wrap: balance; overflow-wrap: anywhere; }
                .ev-facts { background: var(--color-surface); border: 1px solid var(--color-gray-200); border-radius: 16px; padding: 4px 14px; }
                .ev-fact { display: flex; gap: 12px; align-items: center; padding: 12px 0; }
                .ev-fact + .ev-fact { border-top: 1px solid var(--color-gray-200); }
                .ev-fact-icon { width: 40px; height: 40px; border-radius: 12px; background: var(--color-orange-tint); color: var(--color-secondary); display: flex; align-items: center; justify-content: center; flex: none; }
                .ev-fact-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
                .ev-fact-text b { font-size: 0.95rem; color: var(--color-gray-900); }
                .ev-fact-text span { font-size: 0.85rem; color: var(--color-gray-500); }
                .ev-fact-link { display: inline-flex; align-items: center; gap: 4px; border: 0; background: none; cursor: pointer; color: var(--color-primary); font-weight: 600; font-size: 0.85rem; white-space: nowrap; padding: 6px 0; }
                /* A repeating event's dates, under its time, lined up with the words. */
                .ev-fact.repeats { flex-wrap: wrap; row-gap: 10px; }
                .ev-dates { flex-basis: 100%; list-style: none; margin: 0; padding: 0 0 0 52px; display: flex; flex-wrap: wrap; gap: 6px; }
                .ev-dates li {
                    display: inline-flex; align-items: center; height: 28px; padding: 0 10px; border-radius: var(--radius-full);
                    border: 1px solid var(--color-gray-200); background: var(--color-surface); color: var(--color-gray-700);
                    font-size: 0.8rem; font-weight: 600; white-space: nowrap;
                }
                .ev-dates li.next { border-color: var(--color-primary); background: var(--color-blue-tint); color: var(--color-primary); }
                .ev-dates li.off { color: var(--color-gray-400); text-decoration: line-through; }
                .ev-date-off { flex-basis: 100%; margin: -4px 0 0; padding-left: 52px; font-size: 0.8rem; color: var(--color-gray-500); }
                .ev-date-notice { align-items: flex-start; line-height: 1.4; }
                .ev-date-notice :global(svg) { flex: none; margin-top: 2px; }
                .ev-h { margin: 0 0 8px; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; color: var(--color-gray-500); }
                .ev-person-list { display: flex; flex-direction: column; gap: 8px; }
                .ev-sponsors { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
                .ev-body :global(.ev-about) { margin: 0; }
                .ev-body :global(.ev-about-text) { white-space: pre-line; overflow-wrap: anywhere; color: var(--color-gray-700); line-height: 1.6; }
                .ev-photos { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 8px; margin-top: 8px; }
                .ev-photos button { border: 0; padding: 0; border-radius: 12px; overflow: hidden; aspect-ratio: 1; cursor: zoom-in; background: var(--color-gray-100); }
                .ev-photos img { width: 100%; height: 100%; object-fit: cover; display: block; }
                .ev-going { display: flex; align-items: center; gap: 10px; font-size: 0.875rem; color: var(--color-gray-500); flex-wrap: wrap; }
                .ev-going-pile { display: flex; }
                .ev-going-face { width: 28px; height: 28px; border-radius: 50%; overflow: hidden; margin-left: -8px; border: 2px solid var(--color-surface); background: var(--color-gray-100); display: inline-flex; align-items: center; justify-content: center; color: var(--color-gray-400); }
                .ev-going-face:first-child { margin-left: 0; }
                .ev-going-face :global(img) { width: 100%; height: 100%; object-fit: cover; }
                .ev-going-text { flex: 1; min-width: 0; }
                .ev-going.rsvp { flex-wrap: nowrap; padding: 12px 14px; border: 1px solid var(--color-gray-200); border-radius: 16px; background: var(--color-surface); }
                .ev-going.rsvp .ev-going-text { display: flex; flex-direction: column; gap: 2px; }
                .ev-going.rsvp .ev-going-text b { font-size: 0.95rem; font-weight: 700; color: var(--color-gray-900); }
                .ev-going.rsvp .ev-going-text small { font-size: 0.8rem; line-height: 1.35; color: var(--color-gray-500); }
                .ev-going-btn { flex-shrink: 0; }
                .ev-going-btn {
                    display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 14px; border-radius: var(--radius-full); cursor: pointer;
                    border: 1.5px solid var(--color-primary); background: var(--color-surface); color: var(--color-primary); font-weight: 700; font-size: 0.85rem;
                }
                .ev-going-btn.on { background: var(--color-primary); color: #FFFFFF; }
                /* Stays at the foot of the screen while the page scrolls, above the
                   bottom tabs on a phone (66px and the safe area). */
                .ev-bar {
                    position: sticky; bottom: 0; z-index: 30; max-width: 760px; margin: 24px auto 0;
                    display: flex; align-items: center; justify-content: space-between; gap: 12px;
                    padding: 12px 16px 14px; box-sizing: border-box;
                    background: var(--color-surface); border-top: 1px solid var(--color-gray-200); box-shadow: 0 -4px 16px rgba(15, 23, 42, 0.06);
                }
                .ev-bar.two { flex-direction: column; align-items: stretch; gap: 10px; }
                /* Over the page, just above the bar, without moving what's in it. */
                .ev-bar-error { position: absolute; left: 12px; right: 12px; bottom: calc(100% + 8px); box-shadow: 0 4px 16px rgba(15, 23, 42, 0.12); }
                @media (max-width: 768px) {
                    .ev-bar { bottom: calc(66px + env(safe-area-inset-bottom, 0px)); }
                }
                .ev-buy { height: 48px; padding: 0 20px; border: 0; border-radius: var(--radius-full); background: #F7931A; color: #FFFFFF; font-weight: 700; cursor: pointer; }
                .ev-have { display: inline-flex; align-items: center; gap: 6px; font-weight: 700; color: var(--color-success-text); }
                @media (min-width: 769px) {
                    .ev-hero-wrap { padding-top: 1.5rem; }
                    .ev-hero { border-radius: 20px; clip-path: inset(0 round 20px); }
                    .ev-bar { border: 1px solid var(--color-gray-200); border-radius: 16px 16px 0 0; }
                }
            `}</style>
        </div>
    );
};

/** A host or co-host: a member, a business, or someone not on BIES (their link). */
function PersonRow({ to, href, image, round, name, sub }) {
    const { t } = useTranslation();
    const inner = (
        <>
            <span className={`pr-photo${round ? '' : ' square'}`}>
                <Avatar src={image} size={40} fallback={round ? <InitialAvatar name={name} /> : <span className="pr-initial">{(name || '?')[0].toUpperCase()}</span>} />
            </span>
            <span className="pr-text"><b>{name || t('directory.ownership.aMember')}</b><span>{sub}</span></span>
            {(to || href) && (href ? <ExternalLink size={16} className="pr-go" /> : <ChevronRight size={18} className="pr-go" />)}
            <style jsx>{`
                .pr-photo { width: 40px; height: 40px; border-radius: 50%; overflow: hidden; flex: none; background: var(--color-gray-100); display: flex; align-items: center; justify-content: center; }
                .pr-photo.square { border-radius: 11px; }
                .pr-photo :global(img) { width: 100%; height: 100%; object-fit: cover; display: block; }
                .pr-initial { font-weight: 700; color: var(--color-primary); }
                .pr-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
                .pr-text b { font-size: 0.95rem; color: var(--color-gray-900); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
                .pr-text span { font-size: 0.8rem; color: var(--color-gray-500); }
                :global(.pr-go) { color: var(--color-gray-400); flex: none; }
                :global(.ev-person) {
                    display: flex; align-items: center; gap: 12px; padding: 10px 12px; text-decoration: none; color: inherit; text-align: left; width: 100%;
                    background: var(--color-surface); border: 1px solid var(--color-gray-200); border-radius: 14px; font: inherit; cursor: pointer;
                }
            `}</style>
        </>
    );
    if (to) return <Link to={to} className="ev-person">{inner}</Link>;
    if (href) return <button type="button" className="ev-person" onClick={() => openExternal(href)}>{inner}</button>;
    return <div className="ev-person">{inner}</div>;
}

/** A sponsor as a logo tile; it opens their page, or their website. */
function SponsorTile({ partner }) {
    const to = partnerPath(partner);
    const inner = (
        <>
            <span className={`st-logo${partner.kind === 'member' ? ' round' : ''}`}>
                <Avatar src={partner.image} size={44} fallback={partner.kind === 'member' ? <InitialAvatar name={partner.name} /> : <span className="st-initial">{(partner.name || '?').slice(0, 2).toUpperCase()}</span>} />
            </span>
            <span className="st-name">{partner.name}</span>
            <style jsx>{`
                .st-logo { width: 44px; height: 44px; border-radius: 12px; overflow: hidden; background: var(--color-gray-100); display: flex; align-items: center; justify-content: center; }
                .st-logo.round { border-radius: 50%; }
                .st-logo :global(img) { width: 100%; height: 100%; object-fit: cover; display: block; }
                .st-initial { font-size: 0.8rem; font-weight: 700; color: var(--color-primary); }
                .st-name { font-size: 0.8rem; font-weight: 600; line-height: 1.25; color: var(--color-gray-900); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
                :global(.ev-sponsor) {
                    display: flex; flex-direction: column; align-items: center; gap: 6px; text-align: center; padding: 12px 8px; height: 100%;
                    background: var(--color-surface); border: 1px solid var(--color-gray-200); border-radius: 14px; text-decoration: none; color: inherit; width: 100%; font: inherit; cursor: pointer;
                }
            `}</style>
        </>
    );
    if (to) return <Link to={to} className="ev-sponsor">{inner}</Link>;
    if (partner.url) return <button type="button" className="ev-sponsor" onClick={() => openExternal(partner.url)}>{inner}</button>;
    return <div className="ev-sponsor">{inner}</div>;
}

export default EventDetail;
