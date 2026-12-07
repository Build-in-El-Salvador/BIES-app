import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    ArrowUpRight, Ban, Bitcoin, Bookmark, BookmarkCheck, Calendar, CalendarDays, CalendarPlus, CalendarX, Check, CheckCircle2, Clock,
    Edit, Flag, Info, Lock, MapPin, Pencil, Repeat, RotateCcw, Share, Ticket, Trash2, UserMinus, UserPlus, Users, Video, XCircle,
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
import { dayLine, EVENT_TIME_ZONE, firstNameOf, hostOf, invitesOpen, listingPath, needsStoreBilling, partnerPath, proposalNeeds, timeOf, whenShort } from '../utils/eventFormat';
import { dateChangeNotice, dateChip, repeatLabel } from '../utils/eventRepeat';
import Avatar from '../components/Avatar';
import CoverPhoto from '../components/CoverPhoto';
import TranslatableText from '../components/TranslatableText';
import TicketPurchaseModal from '../components/TicketPurchaseModal';
import { useModerationDialogs } from '../components/moderation/useModerationDialogs';
import { namesText } from '../components/events/EventBits';
import { isOver, rsvpErrorText } from '../components/events/eventRsvp';
import InviteSheet from '../components/events/InviteSheet';
import InitialAvatar from '../components/InitialAvatar';
import { ArtCard, Btn, Empty, Row, SectionHead, STROKE, Tag } from '../design/kit';
import { BottomSheet } from '../design/sheets';
import { CreditPill, MemberAvatar, sectionTitleStyle } from './directory/listingParts';
import GuestEventDetail from './GuestEventDetail';
import '../design/areas/events.css';

/**
 * An event, for members (the design study's event page): its cover with the
 * host's credit pill, the title and its tags, when and where, Get tickets
 * (or I'm going / I'm in) with Save and Share, About the event, who's going
 * (the attendee list), co-hosts and sponsors. Its other actions are in the
 * app bar's "…" sheet: add to calendar, the map, edit, call off, invite,
 * delete, report.
 * A meetup a member proposed shows how many are in of how many it needs and
 * by when, with "I'm in", then "It's on" (or "Called off"). Its proposer can
 * invite members; a member invited sees "Edwin invited you" until they
 * answer. Where it is can be a business or farm on BIES: its card links to
 * its page. A repeating event shows how it repeats, its next date and the
 * three after it; "I'm going" is for its next date. When the next date is
 * different (its own time or place), a notice says how; a date called off
 * shows crossed out. Once it's all over it shows as ended, at its last date,
 * with nothing to answer.
 * Signed out, a Satlantis event is the public page (GuestEventDetail), and
 * a member's event the shared preview (SharePreview).
 */

const pad = (n) => String(n).padStart(2, '0');
const icsDate = (d) => { const x = new Date(d); return `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}T${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}00Z`; };
const placeOf = (e) => (e.isOnline ? 'Online' : [e.locationName, e.locationAddress].filter(Boolean).join(', ') || e.location || '');
const plain = (html) => (html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const cx = (...names) => names.filter(Boolean).join(' ');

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

/** A few faces of who's going. */
export function Faces({ people, max = 3 }) {
    return <span className="lke-faces" aria-hidden="true">
        {people.slice(0, max).map((p) => <MemberAvatar key={p.id} person={p} />)}
    </span>;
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
    const [sheet, setSheet] = useState(null); // 'delete' | 'callOff' | 'invite' | 'callOffDate'
    const [notice, setNotice] = useState('');
    // "I'm going" didn't save (full, offline…): said under the button, for a while.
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
    const member = hasCommunityAccess(user) && (user.role !== 'ATTENDEE' || user.communityAccess);
    useEffect(() => {
        if (!member || !event?.id) return;
        let current = true;
        discoveryApi.state([{kind:'event',id:event.id}]).then(({items}) => {
            const item = items?.['event:' + event.id];
            if (current) setBookmark(item ? Boolean(item.saved) : null);
        }).catch(() => {});
        return () => { current = false; };
    }, [user?.id, member, event?.id]);
    async function saveEvent() {
        if (savingBookmark || bookmark === null) return;
        setSavingBookmark(true);
        try {
            await discoveryApi.mark('event', event.id, 'saved', !bookmark);
            setBookmark(!bookmark);
        } catch { setNotice(t('lke.event.saveFailed')); }
        finally { setSavingBookmark(false); }
    }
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

    // The app bar's "…" (design study F5): this event's actions, set further
    // down once the event is known (pageMore), read when the sheet opens.
    const pageMore = useRef({ tiles: [], commands: [] });
    usePageActions(event && !missing ? {
        title: t('lk.actions.event'),
        context: true,
        get tiles() { return pageMore.current.tiles; },
        get commands() { return pageMore.current.commands; },
    } : null);

    if (missing) {
        return <main className="lk-page lke-page">
            <Empty icon={CalendarDays} title={t('events.detail.notFound')}>{t('events.detail.notFoundHint')}</Empty>
            <Btn block icon={Calendar} to="/events">{t('events.detail.back')}</Btn>
        </main>;
    }
    if (!event && loadError) return <main className="lk-page lke-page" role="status">
        <Empty icon={CalendarDays} title={t('events.page.loadError')} />
        <Btn block onClick={load}>{t('events.page.retry')}</Btn>
    </main>;
    if (!event) return <main className="lk-page lke-page" role="status" aria-busy="true"><p className="lk-meta">{t('common.loading')}</p></main>;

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
    // The store apps sell nothing in bitcoin (utils/storeBuild.js): no host's bitcoin link there.
    const bitcoinUrl = ticketsOnly() ? '' : event.bitcoinUrl;
    const hasTickets = !!(event.ticketUrl || bitcoinUrl);
    // Repeating: shown at its next date, which "going" is for. Once it's all
    // over (no dates ahead), at its last date, as ended: nothing to answer.
    const repeatText = repeatLabel(event.repeat, event.firstStartDate || event.startDate, t, lang);
    // (It shows its next date while it has one, so the date it shows is over only then.)
    const shownOver = isOver(event);
    const seriesOver = !!repeatText && shownOver;
    // A one-off that's over: nothing to answer either (saying "I'm going"
    // would still post it to the Feed).
    const oneOffOver = !repeatText && shownOver;
    const satlantis = event.source === 'satlantis';
    // With tickets sold elsewhere, members still say they're going here.
    const rsvpRow = hasTickets && isFull && !seriesOver && !oneOffOver && !satlantis;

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
            // Otherwise under the button: the server's reason (full…), or ours (offline…).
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
        const url = satlantis ? event.ticketUrl : publicUrl(`/events/${event.id}`);
        try {
            if (navigator.share) { await navigator.share({ title: event.title, url }); return; }
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch { /* cancelled */ }
    };
    const takeNameOff = async () => {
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
    const canReport = !event.canEdit && member;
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
    const changeNotice = keyDay ? dateChangeNotice(event.dateChange, t, lang) : null;
    const mapUrl = event.locationMapUrl || venue?.mapUrl || (event.locationAddress || event.locationName
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([event.locationName, event.locationAddress].filter(Boolean).join(', '))}`
        : '');
    const ended = stage === 'calledOff' || seriesOver || oneOffOver;
    const report = () => openReport({ type: 'event', id: event.id }, { name: hostMemberName, blockTarget: canBlockHost ? hostMember : undefined });
    const editPath = stage && event.canDelete ? `/events/propose/${event.id}` : `/events/edit/${event.id}`;

    // The "…" sheet: Save and Your events as tiles, then this event's commands.
    pageMore.current = {
        tiles: [
            bookmark !== null && { id: 'save', label: t(bookmark ? 'lk.actions.unsaveEvent' : 'lk.actions.saveEvent'), icon: Bookmark, onClick: saveEvent },
            member && flags.events !== false && { id: 'yourEvents', label: t('lk.actions.yourEvents'), icon: CalendarDays, to: '/events/my' },
        ].filter(Boolean),
        commands: [
            { id: 'share', label: t('lk.actions.shareEvent'), icon: Share, onClick: share },
            !ended && { id: 'calendar', label: t('events.detail.addToCalendar'), icon: CalendarPlus, onClick: () => addToCalendar(event) },
            !event.isOnline && mapUrl && { id: 'map', label: t('lke.event.openMap'), icon: MapPin, onClick: () => openExternal(mapUrl) },
            event.isOnline && event.onlineUrl && { id: 'join', label: t('events.detail.joinLink'), icon: Video, onClick: () => openExternal(event.onlineUrl) },
            event.canEdit && stage !== 'calledOff' && { id: 'edit', label: t(stage ? 'lke.event.editProposal' : 'lke.event.edit'), icon: Edit, to: editPath },
            event.canDelete && keyDay && !started && { id: 'callOffDate', label: t('events.dates.callOff', { date: keyDay }), icon: CalendarX, onClick: () => setSheet('callOffDate') },
            ...(event.canDelete ? calledOff.filter((d) => new Date(d.startDate).getTime() > Date.now()).map((d) => (
                { id: 'restore-' + d.key, label: t('events.dates.restore', { date: dateChip(d.key, lang) }), icon: RotateCcw, onClick: () => setDateOff(d.key, false) })) : []),
            mine && invitesOpen(event) && { id: 'invite', label: t('events.proposals.inviteMembers'), icon: UserPlus, onClick: () => setSheet('invite') },
            event.canDelete && (stage === 'proposed' || stage === 'on') && !started && { id: 'callOff', label: t('events.proposals.callOff'), icon: Ban, onClick: () => setSheet('callOff') },
            event.myPartnerIds?.length > 0 && { id: 'nameOff', label: t('events.detail.takeNameOff'), icon: UserMinus, onClick: takeNameOff },
            event.canDelete && { id: 'delete', label: t('events.detail.delete'), icon: Trash2, onClick: () => setSheet('delete') },
            canReport && (isFull || satlantis) && { id: 'report', label: t('events.detail.report'), icon: Flag, report: true, onClick: report },
            canReport && isFull && canBlockHost && { id: 'block', label: t('events.detail.blockHost'), icon: Ban, report: true, onClick: () => openBlock(hostMember, { name: hostMemberName }) },
        ].filter(Boolean),
    };

    // A signed-out visitor: the design study's public event page.
    if (!user && satlantis) return <GuestEventDetail event={event} share={share} copied={copied} restricted={restrictedCheckout} kind={kind} />;

    // The host's credit on the cover's edge: BIES's calendar opens its host
    // page; a member opens their profile; a business or farm its listing.
    const hostName = isPlaceholderName(host.name) ? t('directory.ownership.aMember') : host.name;
    const creditRole = t(stage ? 'events.proposals.proposedBy' : 'lke.event.hostedBy');
    const orgMark = <span className="lk-avatar lke-org" aria-hidden="true">{host.image ? <img src={getAssetUrl(host.image)} alt="" /> : <Users strokeWidth={STROKE} />}</span>;
    const credit = event.showHostedBy === false ? null
        : satlantis
            ? <Link to={`/events/${encodeURIComponent(event.id)}/host`} state={{ preview: event }} className="lkd-credit" aria-label={t('lke.event.hostCredit', { name: hostName })}>
                <span className="lkd-credit-text"><small>{creditRole}</small><strong>{hostName}</strong></span>{orgMark}
            </Link>
            : host.kind === 'listing'
                ? <Link to={host.path} className="lkd-credit" aria-label={creditRole + ' · ' + hostName}>
                    <span className="lkd-credit-text"><small>{creditRole}</small><strong>{hostName}</strong></span>{orgMark}
                </Link>
                : <CreditPill role={creditRole} name={hostName} person={{ profile: { name: host.name, avatar: host.image } }} to={host.path} />;

    const when = repeatText
        ? [repeatText, timeOf(usualStart, lang)].join(' · ')
        : [dayLine(event.startDate, lang), timeOf(event.startDate, lang), satlantis && EVENT_TIME_ZONE.replaceAll('_', ' ')].filter(Boolean).join(' · ');
    const place = venue ? [venue.name, venue.location].filter(Boolean).join(', ')
        : [...new Set([event.locationName, event.locationAddress].filter(Boolean))].join(', ') || event.location;
    const saveKey = bookmark !== null && <Btn variant="secondary" className="lke-icon" aria-pressed={bookmark} disabled={savingBookmark} onClick={saveEvent}
        aria-label={t('lk.actions.saveEvent')} title={t(bookmark ? 'lke.event.unsave' : 'lk.actions.saveEvent')}>
        {bookmark ? <BookmarkCheck strokeWidth={STROKE} aria-hidden="true" /> : <Bookmark strokeWidth={STROKE} aria-hidden="true" />}</Btn>;
    const shareKey = <Btn variant="secondary" className="lke-icon" onClick={share} aria-label={t('lk.actions.shareEvent')} title={t('lk.actions.shareEvent')}>
        {copied ? <Check strokeWidth={STROKE} aria-hidden="true" /> : <Share strokeWidth={STROKE} aria-hidden="true" />}</Btn>;
    const openTickets = () => navigate(`/events/${encodeURIComponent(event.id)}/tickets`, { state: { preview: event } });
    const bitcoinLabel = t(isNativePlatform() ? 'events.card.ticketsBitcoin' : 'events.card.payWithBitcoin');

    // What the row's main button is: tickets, "I'm going", "I'm in", or nothing once it's over.
    let main = null;
    if (ended) main = stage !== 'calledOff' && <Tag>{t('lke.event.ended')}</Tag>;
    else if (proposed) main = mine
        ? (invitesOpen(event) && <Btn className="lke-ticket lke-wide" icon={UserPlus} onClick={() => setSheet('invite')}>{t('events.proposals.inviteMembers')}</Btn>)
        : <Btn className="lke-ticket lke-wide" icon={isGoing ? Check : undefined} variant={isGoing ? 'secondary' : 'primary'} aria-pressed={isGoing}
            disabled={busy || !isFull || (closed && !isGoing)} onClick={() => rsvp(!isGoing)}>{isGoing ? t('events.proposals.in') : t('events.proposals.imIn')}</Btn>;
    else if (restrictedCheckout) main = null;
    else if (satsTickets) main = ticket
        ? <Tag tone="good">{t('events.detail.ticketBought')}</Tag>
        : <Btn className="lke-ticket" icon={Ticket} onClick={() => setBuying(true)}>{t('events.detail.buySats', { sats: Number(event.priceSats).toLocaleString() })}</Btn>;
    // The store apps open Satlantis's page in the in-app browser, as for other hosts, not its embedded checkout.
    else if (satlantis && !(ticketsOnly() && event.ticketUrl)) main = <Btn className="lke-ticket" icon={Ticket} onClick={openTickets}>{t('luma.tickets')}</Btn>;
    else if (event.ticketUrl) main = <Btn className="lke-ticket" icon={Ticket} onClick={() => openExternal(event.ticketUrl)}>{t('luma.tickets')}</Btn>;
    else if (bitcoinUrl) main = <Btn className="lke-ticket" icon={Bitcoin} onClick={() => openExternal(bitcoinUrl)}>{bitcoinLabel}</Btn>;
    else if (isFull) main = <Btn className="lke-ticket" icon={isGoing ? Check : undefined} variant={isGoing ? 'secondary' : 'primary'} aria-pressed={isGoing} disabled={busy}
        onClick={() => rsvp(!isGoing)}>{isGoing ? t('events.card.going') : t('events.detail.imGoing')}</Btn>;
    const status = stage === 'on' ? { icon: CheckCircle2, good: true, title: t('events.proposals.itsOn'), body: t('events.proposals.itsOnHint') }
        : stage === 'calledOff' ? { icon: XCircle, title: t('events.proposals.calledOff'), body: byProposer ? t('events.proposals.calledOffByHost') : t('events.proposals.calledOffHint', { when: whenShort(event.decideBy, lang) }) }
            : null;
    const StatusIcon = status?.icon;
    const attendeesPath = `/events/${encodeURIComponent(event.id)}/attendees`;
    // Who's going opens the attendee list (members, on BIES's own events).
    const showGoing = member && isFull && !satlantis && goingCount > 0 && !proposed && stage !== 'calledOff';
    const inviter = invitedBy ? firstNameOf(invitedBy.name) || t('directory.ownership.aMember') : '';

    return (
        <main className="lk-page lke-page lke-event">
            {dialogs}
            {event.thumbnail
                ? <button type="button" className="lke-art" onClick={() => lightbox.open(getAssetUrl(event.thumbnail))} aria-label={t('lke.event.viewCover', { title: event.title })}>
                    <CoverPhoto src={event.thumbnail} frame={event.coverFrame} />
                </button>
                : <div className="lke-art lke-art-blank" aria-hidden="true"><CalendarDays strokeWidth={STROKE} /></div>}
            <div className={cx('lkd-place-header lke-heading', credit && 'lkd-has-credit')}>
                {credit}
                <h1 className="lk-title">{event.title}</h1>
                {(stage || kind) && <div className="lke-tags">
                    {stage ? <Tag tone="warm">{proposed ? t('events.proposals.tagNeeds', { count: needs }) : t('lke.event.proposal')}</Tag> : <Tag>{kind}</Tag>}
                </div>}
                {event.isOfficial && <div className="lke-tags"><Tag tone="good">{t('lk.discovery.officialEvent')}</Tag></div>}
                {invitedBy && <p className="lke-invite"><MemberAvatar person={{ profile: invitedBy }} />{t('events.proposals.invitedYou', { name: inviter })}</p>}
            </div>

            {notice && <p className="lke-notice" role="status"><Info strokeWidth={STROKE} aria-hidden="true" /><span>{notice}</span></p>}
            {changeNotice && <p className="lke-notice"><Pencil strokeWidth={STROKE} aria-hidden="true" /><span>{changeNotice.lead}{changeNotice.usual && ` ${changeNotice.usual}`}</span></p>}
            {status && <div className={cx('lke-notice', status.good && 'lke-good')} role="status">
                <StatusIcon strokeWidth={STROKE} aria-hidden="true" /><span><strong>{status.title}</strong>{status.body}</span>
            </div>}
            {/* Over (a series: all of it): opened from an old link, it still looks like one that's on otherwise. */}
            {shownOver && stage !== 'calledOff' && <p className="lke-notice" role="status" data-testid="event-ended"><CalendarDays strokeWidth={STROKE} aria-hidden="true" /><span>{t('events.detail.ended')}</span></p>}

            <div className="lke-info">
                <span className="lk-meta">{repeatText ? <Repeat strokeWidth={STROKE} aria-hidden="true" /> : <Calendar strokeWidth={STROKE} aria-hidden="true" />}<span>{when}</span></span>
                {dates.length > 0 && <div className="lke-dates">
                    {/* Its next date, then the ones after it; one called off crossed out. */}
                    {dates.map((d, i) => <span key={d.key} className={cx('lk-tag', i === nextIndex && 'lk-good', d.calledOff && 'lke-off')}>
                        {i === nextIndex ? [t('events.repeat.next'), dateChip(d.startDate, lang)].join(' · ') : dateChip(d.calledOff ? d.key : d.startDate, lang, { weekday: false })}
                    </span>)}
                </div>}
                {calledOff.map((d) => <p key={d.key} className="lke-dates-note">{t('events.dates.noEventOn', { title: event.title, date: dateChip(d.key, lang) })}</p>)}
                {seriesOver && <p className="lke-dates-note" data-testid="series-ended">{`${t('events.repeat.ended')} · ${dateChip(event.startDate, lang)}`}</p>}
                {event.isOnline
                    ? <span className="lk-meta"><Video strokeWidth={STROKE} aria-hidden="true" /><span>{t('events.detail.online')}</span></span>
                    : place && (mapUrl
                        ? <a className="lk-meta" href={mapUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => { e.preventDefault(); openExternal(mapUrl); }}>
                            <MapPin strokeWidth={STROKE} aria-hidden="true" /><span>{place}</span></a>
                        : <span className="lk-meta"><MapPin strokeWidth={STROKE} aria-hidden="true" /><span>{place}</span></span>)}
            </div>
            {event.canEdit && (event.visibility === 'DRAFT' || event.visibility === 'PRIVATE') && (
                <p className="lk-hint"><Lock strokeWidth={STROKE} aria-hidden="true" /> {event.visibility === 'DRAFT' ? t('events.detail.draft') : t('events.detail.private')}</p>
            )}

            {proposed && <div className="lk-box lke-proposal">
                <div className="lke-proposal-top">
                    <strong>{t('events.proposals.progress', { going: goingCount, min: event.minAttendees })}</strong>
                    {needs > 0 && <span>{t('events.proposals.needs', { count: needs })}</span>}
                </div>
                <div className="lke-track" aria-hidden="true"><span style={{ width: `${Math.min(100, (goingCount / (event.minAttendees || 1)) * 100)}%` }} /></div>
                {inLine && (member && goingCount > 0
                    ? <Link className="lk-meta" to={attendeesPath} state={{ preview: event }}><Faces people={goingPeople} max={4} /><span>{inLine}</span></Link>
                    : <span className="lk-meta"><Faces people={goingPeople} max={4} /><span>{inLine}</span></span>)}
                <span className="lk-meta"><Clock strokeWidth={STROKE} aria-hidden="true" />
                    <span><strong>{t('events.proposals.decideBy', { when: whenShort(event.decideBy, lang) })}</strong> {t('events.proposals.decideByHint', { min: event.minAttendees })}</span></span>
                {event.maxAttendees > 0 && <span className="lk-meta">{t('events.proposals.upTo', { count: event.maxAttendees })}</span>}
            </div>}

            <div className="lk-actions lke-actions" role="group" aria-label={t('lk.actions.event')}>
                {main}{!ended && saveKey}{shareKey}
            </div>
            {/* A paid online event in the store apps has no ticket line, only a ticket already held (App Review 3.1.1). */}
            {restrictedCheckout && !ended && ticket && <p className="lke-actions-note">{t('events.detail.ticketBought')}</p>}
            {proposed && <p className="lke-actions-note">
                {mine ? t('events.proposals.youProposed') : isGoing ? t('events.proposals.youreIn') : closed ? t('events.proposals.joinClosed')
                    : invitedBy ? t('events.proposals.invitedYouAsk', { name: inviter }) : t('events.proposals.areYouIn')}
                {' · '}{t('events.proposals.goesAheadWhen', { count: needs })}
                {invitedBy && !closed && <><br /><button type="button" className="lke-decline" onClick={decline} disabled={busy} data-testid="invite-decline">{t('events.proposals.cantMakeIt')}</button></>}
            </p>}
            {event.ticketUrl && bitcoinUrl && !ended && !satsTickets && !restrictedCheckout && (
                <Btn block variant="secondary" icon={Bitcoin} onClick={() => openExternal(bitcoinUrl)}>{bitcoinLabel}</Btn>
            )}
            {!rsvpRow && rsvpError && <p className="lke-error" role="alert">{rsvpError}</p>}

            {/* Tickets are sold elsewhere: members still say they're going here. */}
            {rsvpRow && <div className="lk-row lke-going">
                {goingPeople.length > 0 && <Faces people={goingPeople} />}
                <span className="lk-rowtext">
                    <strong>{nextDay
                        ? (isGoing ? t('events.detail.youreGoingOn', { date: nextDay }) : t('events.detail.rsvpAskOn', { date: nextDay }))
                        : (isGoing ? t('events.detail.youreGoing') : t('events.detail.rsvpAsk'))}</strong>
                    <small>{goingCount > 0 ? t('events.detail.going', { count: goingCount }) : t('events.detail.rsvpHint')}</small>
                </span>
                <span className="lke-going-end">
                    <Btn variant={isGoing ? 'secondary' : 'primary'} icon={isGoing ? Check : undefined} aria-pressed={isGoing} disabled={busy} onClick={() => rsvp(!isGoing)}>
                        {isGoing ? t('events.card.going') : t('events.detail.imGoing')}</Btn>
                </span>
            </div>}
            {rsvpRow && rsvpError && <p className="lke-error" role="alert">{rsvpError}</p>}

            {venue && <>
                <SectionHead title={t('events.proposals.where')} />
                <ArtCard to={listingPath(venue)} pic={venue.photo || venue.logo ? getAssetUrl(venue.photo || venue.logo) : ''} title={venue.name}
                    meta={[venue.category && t(`directory.categories.${venue.category}`, { defaultValue: '' }), venue.pricing, venue.location].filter(Boolean).join(' · ')} />
            </>}

            {event.description && (
                <TranslatableText
                    title={t(stage ? 'lke.event.idea' : 'lke.event.about')}
                    titleStyle={sectionTitleStyle}
                    text={event.description}
                    // A member's meetup: plain text, as typed (its line breaks kept).
                    isHtml={!stage}
                    className={stage ? 'lke-about lke-about-text' : 'lke-about rich-text-content'}
                />
            )}

            {Array.isArray(event.galleryPhotos) && event.galleryPhotos.length > 0 && <>
                <SectionHead title={t('lke.event.photos')} />
                <div className="lke-gallery">{event.galleryPhotos.map((url, i) => <button key={url + i} type="button" aria-label={t('lke.event.photo', { n: i + 1 })}
                    onClick={() => lightbox.open(getAssetUrl(url))}><img alt="" src={getAssetUrl(url)} /></button>)}</div>
            </>}
            {sections.map((s, i) => (
                <section key={i}>
                    {s.title && <SectionHead title={s.title} />}
                    {(s.body || s.content) && <TranslatableText text={s.body || s.content} isHtml className="lke-about rich-text-content" />}
                    {[s.imageUrl, ...(s.images || [])].filter(Boolean).length > 0 && (
                        <div className="lke-gallery lke-wrap">
                            {[s.imageUrl, ...(s.images || [])].filter(Boolean).map((src, j) => (
                                <button key={j} type="button" aria-label={t('lke.event.photo', { n: j + 1 })} onClick={() => lightbox.open(getAssetUrl(src))}><img src={getAssetUrl(src)} alt="" /></button>
                            ))}
                        </div>
                    )}
                </section>
            ))}

            {showGoing && <>
                <SectionHead title={t('lke.event.going')} />
                <Row className="lke-going" to={attendeesPath} state={{ preview: event }} lead={goingPeople.length > 0 ? <Faces people={goingPeople} /> : undefined}
                    title={nextDay ? t('events.detail.goingOn', { count: goingCount, date: nextDay }) : t('events.detail.going', { count: goingCount })} />
            </>}

            {event.showHostedBy !== false && cohosts.length > 0 && <>
                <SectionHead title={t('lke.event.cohosts')} />
                <div className="lk-list">{cohosts.map((p) => {
                    const to = partnerPath(p);
                    const lead = <span className={cx('lk-avatar', p.kind !== 'member' && 'lke-org')} aria-hidden="true">
                        <Avatar src={p.image} fallback={p.kind === 'member' ? <InitialAvatar name={p.name} /> : <Users strokeWidth={STROKE} />} /></span>;
                    return <Row key={p.id} to={to || undefined} onClick={!to && p.url ? () => openExternal(p.url) : undefined} lead={lead}
                        title={p.name} meta={t('events.detail.cohost')}
                        end={!to && p.url ? <ArrowUpRight className="lk-arrow" strokeWidth={STROKE} aria-hidden="true" /> : undefined} />;
                })}</div>
            </>}

            {sponsors.length > 0 && <>
                <SectionHead title={t('events.detail.sponsoredBy')} />
                <ul className="lke-sponsors">{sponsors.map((p) => <li key={p.id}><SponsorTile partner={p} /></li>)}</ul>
            </>}

            {stage && <p className="lk-hint"><Info strokeWidth={STROKE} aria-hidden="true" /> {t('events.proposals.notBies')}</p>}

            {/* A member's own event: edit it, or go to the events they host. */}
            {!satlantis && event.canEdit && stage !== 'calledOff' && <>
                <Btn block variant="secondary" icon={Edit} to={editPath}>{t(stage ? 'lke.event.editProposal' : 'lke.event.edit')}</Btn>
                {flags.events !== false && <Btn block variant="secondary" icon={Calendar} to="/events/my?tab=hosting">{t('lk.actions.yourEvents')}</Btn>}
            </>}

            {satlantis && event.ticketUrl && !restrictedCheckout && <footer className="lke-attribution">
                <a href={event.ticketUrl} target="_blank" rel="noopener noreferrer">{t('luma.powered')}<ArrowUpRight strokeWidth={STROKE} aria-hidden="true" /></a>
            </footer>}

            {buying && !restrictedCheckout && (
                <TicketPurchaseModal
                    open
                    onClose={() => setBuying(false)}
                    event={{ id: event.id, title: event.title, priceSats: event.priceSats }}
                    onPurchased={(tk) => { setTicket(tk); setBuying(false); setGoing(true); }}
                />
            )}
            {sheet === 'callOffDate' && <Confirm title={t('events.dates.callOffTitle', { date: keyDay })} body={t('events.dates.callOffConfirm', { title: event.title, date: keyDay })}
                yes={t('events.dates.callOffYes')} no={t('events.dates.keep')} busy={busy} onYes={() => setDateOff(event.occurrence, true)} onClose={() => setSheet(null)} />}
            {sheet === 'callOff' && <Confirm title={t('events.proposals.callOff')} body={t('events.proposals.callOffConfirm')}
                yes={t('events.proposals.callOff')} no={t('events.proposals.keep')} busy={busy} onYes={callOff} onClose={() => setSheet(null)} />}
            {sheet === 'delete' && <Confirm title={t('events.detail.delete')} body={t('events.detail.deleteConfirm')}
                yes={t('events.detail.deleteYes')} no={t('events.detail.cancel')} busy={busy} onYes={remove} onClose={() => setSheet(null)} />}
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
        </main>
    );
};

/** A confirmation from the "…" sheet: a bottom sheet with the danger action, then Keep. */
function Confirm({ title, body, yes, no, busy, onYes, onClose }) {
    return <BottomSheet title={title} onClose={onClose}>
        <div className="lke-confirm">
            <p>{body}</p>
            <Btn block variant="danger" disabled={busy} onClick={onYes}>{yes}</Btn>
            <Btn block variant="secondary" onClick={onClose}>{no}</Btn>
        </div>
    </BottomSheet>;
}

/** A sponsor as a logo tile; it opens their page, or their website. */
function SponsorTile({ partner }) {
    const to = partnerPath(partner);
    const inner = <>
        <span className={cx('lk-avatar', partner.kind === 'member' && 'lke-round')} aria-hidden="true">
            <Avatar src={partner.image} fallback={partner.kind === 'member' ? <InitialAvatar name={partner.name} /> : (partner.name || '?').slice(0, 2).toUpperCase()} />
        </span>
        <span>{partner.name}</span>
    </>;
    if (to) return <Link to={to} className="lke-sponsor">{inner}</Link>;
    if (partner.url) return <button type="button" className="lke-sponsor" onClick={() => openExternal(partner.url)}>{inner}</button>;
    return <div className="lke-sponsor">{inner}</div>;
}

export default EventDetail;
