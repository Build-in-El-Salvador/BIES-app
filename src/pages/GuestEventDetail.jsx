import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Calendar, Check, MapPin, Share, Ticket, Users, Video } from 'lucide-react';
import { useLightbox } from '../context/LightboxContext';
import { getAssetUrl } from '../utils/assets';
import { openExternal } from '../utils/openExternal';
import { ticketsOnly } from '../utils/storeBuild';
import { dayLine, timeOf, EVENT_TIME_ZONE } from '../utils/eventFormat';
import CoverPhoto from '../components/CoverPhoto';
import TranslatableText from '../components/TranslatableText';
import { Btn, PageTitle, SectionHead, STROKE, Tag } from '../design/kit';
import { BottomSheet } from '../design/sheets';
import '../design/areas/wallet.css';

/**
 * A Satlantis event for a signed-out visitor (the design study's guestEvent):
 * the cover, the title with its tag, three facts, Get tickets and Share,
 * About the event, and where the calendar comes from. Members get the full
 * event page (EventDetail).
 */
export default function GuestEventDetail({ event, share, copied, restricted, kind }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const lightbox = useLightbox();
    const [tickets, setTickets] = useState(false);
    const when = [dayLine(event.startDate, lang), timeOf(event.startDate, lang), EVENT_TIME_ZONE.replaceAll('_', ' ')].join(' · ');
    const place = event.isOnline ? t('events.detail.online') : event.locationName || event.locationAddress || event.location;
    const host = event.host?.profile?.name;
    const tag = event.isOfficial ? t('events.card.biesEvent') : kind;
    // Satlantis's checkout opens in a sheet on the website; the store apps open
    // its page in the in-app browser instead (utils/storeBuild.js).
    const embeddable = !ticketsOnly() && /^satlantis-[1-9]\d*$/.test(event.id);
    return <main className="lk-page wa-page wa-event">
        {event.thumbnail && <button type="button" className="wa-cover" onClick={() => lightbox.open(getAssetUrl(event.thumbnail))} aria-label={event.title}>
            <CoverPhoto src={event.thumbnail} frame={event.coverFrame} />
        </button>}
        <PageTitle title={event.title} />
        {tag && <div className="lk-over"><Tag>{tag}</Tag></div>}
        <div className="wa-event-info">
            <span className="lk-meta"><Calendar strokeWidth={STROKE} aria-hidden="true" />{when}</span>
            {place && <span className="lk-meta">{event.isOnline ? <Video strokeWidth={STROKE} aria-hidden="true" /> : <MapPin strokeWidth={STROKE} aria-hidden="true" />}{place}</span>}
            {host && <span className="lk-meta"><Users strokeWidth={STROKE} aria-hidden="true" />{t('wa.event.hostedBy', { name: host })}</span>}
        </div>
        <div className="lk-actions wa-event-actions">
            {/* A paid online event in the store apps: no ticket line at all (App Review 3.1.1). */}
            {!restricted && <Btn className="wa-event-ticket" icon={Ticket} onClick={() => (embeddable ? setTickets(true) : openExternal(event.ticketUrl))}>{t('luma.tickets')}</Btn>}
            <Btn variant="secondary" className="wa-event-icon" onClick={share} aria-label={t('events.detail.share')} title={t('events.detail.share')}>
                {copied ? <Check strokeWidth={STROKE} aria-hidden="true" /> : <Share strokeWidth={STROKE} aria-hidden="true" />}</Btn>
        </div>
        {event.description && <>
            <SectionHead title={t('wa.event.about')} />
            <TranslatableText text={event.description} isHtml className="wa-event-about" />
        </>}
        {event.ticketUrl && !restricted && <footer className="wa-event-attribution">
            <a href={event.ticketUrl} target="_blank" rel="noopener noreferrer">{t('luma.powered')}<ArrowUpRight strokeWidth={STROKE} aria-hidden="true" /></a>
        </footer>}
        {tickets && <BottomSheet title={t('luma.checkout')} onClose={() => setTickets(false)}>
            <iframe className="luma-ticket-frame" title={t('luma.checkout')} src={'https://www.satlantis.io/embed/events/' + event.id.slice('satlantis-'.length) + '/tickets'}
                allow="payment" referrerPolicy="strict-origin-when-cross-origin" />
            <Btn block variant="secondary" href={event.ticketUrl} target="_blank" rel="noopener noreferrer">{t('luma.openEvent')}<ArrowUpRight strokeWidth={STROKE} aria-hidden="true" /></Btn>
        </BottomSheet>}
    </main>;
}
