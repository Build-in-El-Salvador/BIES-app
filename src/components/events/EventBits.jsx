import { useTranslation } from 'react-i18next';
import { ExternalLink, Check, Bitcoin, Repeat, Pencil } from 'lucide-react';
import Avatar from '../Avatar';
import { openExternal } from '../../utils/openExternal';
import { isNativePlatform } from '../../utils/platform';
import { useFeature } from '../../context/FeatureFlagsContext';
import { bothTicketLinks, hostOf, isFree, ticketProvider } from '../../utils/eventFormat';
import { repeatLabel } from '../../utils/eventRepeat';
import { isPlaceholderName } from '../../utils/profileComplete';
import biesLogo from '../../assets/logo-icon.svg';
import InitialAvatar from '../InitialAvatar';

/**
 * Small pieces an event shows wherever it's listed: the BIES tag, how it
 * repeats, who's behind it (faces and names), its price and where tickets
 * are, and the ticket button (or "I'm going" for a free event with no
 * ticket link).
 */

export function BiesTag({ className = '' }) {
    const { t } = useTranslation();
    return (
        <span className={`ev-bies-tag ${className}`}>
            <img src={biesLogo} alt="" />
            {t('events.card.biesEvent')}
            <style jsx>{`
                .ev-bies-tag {
                    display: inline-flex; align-items: center; gap: 5px;
                    height: 26px; padding: 0 10px 0 4px; border-radius: var(--radius-full);
                    background: rgba(255, 255, 255, 0.95); color: var(--color-primary);
                    font-size: 0.84rem; font-weight: 700; letter-spacing: 0.02em;
                }
                .ev-bies-tag img { width: 18px; height: 18px; }
            `}</style>
        </span>
    );
}

/**
 * How a repeating event repeats, under its next date: "↻ Every other
 * Saturday". When that date is different from usual (its own time or
 * place, shown above it), "✎ Changed for this date" instead. Nothing for a
 * one-off. On a dark card, --ev-repeat-color and --ev-changed-color.
 */
export function RepeatLine({ event, className = '' }) {
    const { t, i18n } = useTranslation();
    const label = repeatLabel(event.repeat, event.firstStartDate || event.startDate, t, i18n.language);
    if (!label) return null;
    const changed = !!event.dateChanged;
    return (
        <span className={`ev-repeat${changed ? ' changed' : ''} ${className}`}>
            {changed ? <Pencil size={13} aria-hidden="true" /> : <Repeat size={13} aria-hidden="true" />}
            <span className="ev-repeat-text">{changed ? t('events.dates.changedForDate') : label}</span>
            <style jsx>{`
                .ev-repeat { display: inline-flex; align-items: center; gap: 5px; min-width: 0; font-size: 0.89rem; font-weight: 600; line-height: 1.3; color: var(--ev-repeat-color, var(--color-primary)); }
                .ev-repeat.changed { color: var(--ev-changed-color, var(--color-orange-text)); }
                .ev-repeat :global(svg) { flex-shrink: 0; }
                .ev-repeat-text { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            `}</style>
        </span>
    );
}

const nameOf = (p) => (isPlaceholderName(p.name) ? '' : (p.name || '').trim());

/** "A", "A and B", "A and 2 more". */
export function namesText(names, t) {
    const list = names.filter(Boolean);
    if (list.length === 0) return '';
    if (list.length === 1) return list[0];
    if (list.length === 2) return t('events.card.two', { a: list[0], b: list[1] });
    return t('events.card.more', { a: list[0], count: list.length - 1 });
}

/** One face: a member's photo, a business's logo, BIES's mark. */
function Face({ image, name, round = true }) {
    const initial = (name || '?').trim()[0]?.toUpperCase() || '?';
    return (
        <span className={`ev-face${round ? '' : ' square'}`}>
            <Avatar src={image} size={24} fallback={round ? <InitialAvatar name={name} /> : <span className="ev-face-initial">{initial}</span>} />
            <style jsx>{`
                .ev-face {
                    width: 24px; height: 24px; border-radius: 50%; overflow: hidden; flex-shrink: 0;
                    margin-left: -8px; border: 2px solid var(--ev-face-ring, var(--color-surface));
                    background: var(--color-gray-100); display: inline-flex; align-items: center; justify-content: center;
                }
                .ev-face.square { border-radius: 7px; }
                .ev-face:first-child { margin-left: 0; }
                .ev-face :global(img) { width: 100%; height: 100%; object-fit: cover; display: block; }
                .ev-face-initial { font-size: 0.74rem; font-weight: 700; color: var(--color-primary); }
            `}</style>
        </span>
    );
}

/**
 * Who's behind it, in one line with up to three faces: a BIES event names
 * its sponsors (or co-hosts); anyone else's, its host and co-hosts.
 */
export function WhoLine({ event, className = '' }) {
    const { t } = useTranslation();
    const host = hostOf(event);
    const partners = event.partners || [];
    const cohosts = partners.filter((p) => p.role === 'COHOST');
    const sponsors = partners.filter((p) => p.role === 'SPONSOR');
    const faces = [
        { name: host.name, image: host.isOfficial ? biesLogo : host.image, round: host.kind === 'member' },
        ...cohosts.map((p) => ({ name: p.name, image: p.image, round: p.kind === 'member' })),
        ...sponsors.map((p) => ({ name: p.name, image: p.image, round: p.kind === 'member' })),
    ].slice(0, 3);
    let text;
    if (host.isOfficial) {
        text = sponsors.length ? t('events.card.sponsoredBy', { names: namesText(sponsors.map(nameOf), t) })
            : cohosts.length ? t('events.card.with', { names: namesText(cohosts.map(nameOf), t) })
                : t('events.card.by', { names: 'BIES' });
    } else {
        const names = namesText([host.name, ...cohosts.map(nameOf)], t) || t('events.card.aMember');
        text = sponsors.length
            ? t('events.card.bySponsored', { names, sponsors: namesText(sponsors.map(nameOf), t) })
            : t('events.card.by', { names });
    }
    return (
        <span className={`ev-who ${className}`}>
            <span className="ev-pile">{faces.map((f, i) => <Face key={i} {...f} />)}</span>
            <span className="ev-who-text">{text}</span>
            <style jsx>{`
                .ev-who { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 0.89rem; line-height: 1.3; color: var(--ev-who-color, var(--color-gray-500)); }
                .ev-pile { display: flex; flex-shrink: 0; }
                .ev-who-text { min-width: 0; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
            `}</style>
        </span>
    );
}

/**
 * "From $25 / Tickets on Luma", "Free / RSVP in the app"; `note` in place of
 * the second line. A paid event with no ticket link is paid for in the app
 * with zaps on; otherwise at the event.
 */
export function PriceLine({ event, className = '', note = '' }) {
    const { t } = useTranslation();
    const zapsOn = useFeature('zaps');
    const label = (event.priceLabel || '').trim() || (isFree(event) ? t('events.card.free') : '');
    const link = event.ticketUrl || event.bitcoinUrl;
    const where = link ? t('events.card.ticketsOn', { provider: ticketProvider(link) })
        : isFree(event) ? t('events.card.rsvpInApp') : zapsOn ? t('events.card.inTheApp') : t('events.card.payAtEvent');
    return (
        <span className={`ev-price ${className}`}>
            {label && <b>{label}</b>}
            <small>{note || where}</small>
            <style jsx>{`
                .ev-price { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
                .ev-price b { font-size: 0.99rem; font-weight: 700; color: var(--ev-price-color, var(--color-gray-900)); }
                .ev-price small { font-size: 0.84rem; color: var(--ev-price-sub, var(--color-gray-500)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            `}</style>
        </span>
    );
}

/**
 * The ticket buttons: "Get tickets" opens the host's ticket page in the
 * browser, and "Pay with Bitcoin" beside it their bitcoin page when they
 * gave one (until the app takes payments itself); in the store app it's
 * "Tickets (bitcoin)", tickets on the host's page like the other. With
 * neither, "I'm going" (onGoing toggles it).
 */
export function TicketButton({ event, going, onGoing, busy = false, size = 'md' }) {
    const { t } = useTranslation();
    const tickets = !!(event.ticketUrl || event.bitcoinUrl);
    if (!tickets && !onGoing) return null;
    const open = (url) => (e) => {
        e.preventDefault();
        e.stopPropagation();
        openExternal(url);
    };
    const toggle = (e) => {
        e.preventDefault();
        e.stopPropagation();
        onGoing(!going);
    };
    const icon = size === 'lg' ? 16 : 14;
    return (
        <span className={`ev-tix-stack${bothTicketLinks(event) ? ' pair' : ''}`}>
            {event.ticketUrl && (
                <button type="button" className={`ev-tix ${size}`} onClick={open(event.ticketUrl)}>
                    {t('events.card.getTickets')} <ExternalLink size={icon} aria-hidden="true" />
                </button>
            )}
            {event.bitcoinUrl && (
                <button type="button" className={`ev-tix btc ${size}`} onClick={open(event.bitcoinUrl)}>
                    <Bitcoin size={icon + 2} aria-hidden="true" /> {isNativePlatform() ? t('events.card.ticketsBitcoin') : t('events.card.payWithBitcoin')}
                </button>
            )}
            {!tickets && (
                <button type="button" className={`ev-tix going ${size}${going ? ' on' : ''}`} aria-pressed={!!going} disabled={busy} onClick={toggle}>
                    {going && <Check size={size === 'lg' ? 17 : 15} aria-hidden="true" />}
                    {going ? t('events.card.going') : t('events.card.imGoing')}
                </button>
            )}
            <style jsx>{`
                .ev-tix-stack { position: relative; z-index: 2; display: inline-flex; flex-direction: column; align-items: stretch; gap: 8px; flex-shrink: 0; }
                /* Side by side when both fit (each as wide as the other where it can),
                   else Pay with Bitcoin drops under Get tickets. */
                .ev-tix-stack.pair { flex-direction: row; flex-wrap: wrap; width: 100%; }
                .ev-tix-stack.pair .ev-tix { flex: 1 1 0; min-width: max-content; padding: 0 12px; }
                .ev-tix {
                    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
                    height: 38px; padding: 0 16px; border-radius: var(--radius-full); border: 0; cursor: pointer;
                    background: var(--color-secondary); color: #FFFFFF;
                    font-size: 0.97rem; font-weight: 700; white-space: nowrap;
                }
                .ev-tix:hover { background: var(--color-secondary-dark); }
                .ev-tix :global(svg) { flex-shrink: 0; }
                .ev-tix.lg { height: 48px; padding: 0 22px; font-size: 1.01rem; }
                .ev-tix.btc { background: #FFFFFF; color: #1A1A1A; border: 1.5px solid #F7931A; }
                .ev-tix.btc:hover { background: #FFF6EB; }
                .ev-tix.btc :global(svg) { color: #F7931A; }
                .ev-tix.going.on, .ev-tix.going.on:hover { background: var(--color-surface); color: var(--color-primary); border: 1.5px solid var(--color-primary); }
                .ev-tix:disabled { opacity: 0.7; cursor: default; }
            `}</style>
        </span>
    );
}
