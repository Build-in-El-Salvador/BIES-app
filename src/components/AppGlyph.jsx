import { ticketsOnly } from '../utils/storeBuild';
import './AppGlyph.css';

const ORANGE = 'var(--color-secondary)';

// Two-tone icons from Michael's mockup: BIES blue (currentColor) and orange.
const CommunityIcon = () => (
    <svg viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="10.5" cy="17" r="4.5" fill={ORANGE} />
        <path d="M2.5 35c0-5.2 3.6-8.8 8-8.8 2.2 0 4.2.9 5.6 2.4-1.7 1.9-2.7 4.2-2.8 6.9V36H2.5z" fill={ORANGE} />
        <circle cx="37.5" cy="17" r="4.5" fill={ORANGE} />
        <path d="M45.5 35c0-5.2-3.6-8.8-8-8.8-2.2 0-4.2.9-5.6 2.4 1.7 1.9 2.7 4.2 2.8 6.9V36h10.8z" fill={ORANGE} />
        <circle cx="24" cy="14.5" r="6.5" fill="currentColor" />
        <path d="M12.5 37c0-7 5.1-12 11.5-12s11.5 5 11.5 12v1h-23z" fill="currentColor" />
    </svg>
);

const FarmIcon = () => (
    <svg viewBox="0 0 48 48" aria-hidden="true" fill="none">
        <path d="M22.6 24.5C22.2 15.4 16.4 9.6 7.5 9.4c.3 8.9 6.1 14.7 15.1 15.1z" fill="currentColor" />
        <path d="M25.4 24.5c.4-9.1 6.2-14.9 15.1-15.1-.3 8.9-6.1 14.7-15.1 15.1z" fill="currentColor" />
        <path d="M24 24v9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        <path d="M8 41c3.6-5.6 9.4-8.8 16-8.8S36.4 35.4 40 41" stroke={ORANGE} strokeWidth="3" strokeLinecap="round" />
        <path d="M14.5 43.5c2.5-3 5.8-4.6 9.5-4.6s7 1.6 9.5 4.6" stroke={ORANGE} strokeWidth="3" strokeLinecap="round" />
    </svg>
);

const BusinessIcon = () => (
    <svg viewBox="0 0 48 48" aria-hidden="true">
        <path d="M10 8h28l5 11H5z" fill={ORANGE} />
        <path d="M5 19a4.75 4.75 0 0 0 9.5 0 4.75 4.75 0 0 0 9.5 0 4.75 4.75 0 0 0 9.5 0 4.75 4.75 0 0 0 9.5 0z" fill={ORANGE} />
        <path d="M17 8.5l-2.5 14M24 8.5v14M31 8.5l2.5 14" stroke="#fff" strokeWidth="2.5" />
        <path d="M8 27h32v14H8z" fill="currentColor" />
        <path d="M12 30h9v11h-9zM25 30h11v6H25z" fill="#fff" />
    </svg>
);

// A briefcase with an orange spark: what members can do.
const TalentIcon = () => (
    <svg viewBox="0 0 48 48" aria-hidden="true" fill="none">
        <path d="M18 15v-3.5A2.5 2.5 0 0 1 20.5 9h7a2.5 2.5 0 0 1 2.5 2.5V15" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" />
        <rect x="5" y="15" width="38" height="25" rx="5" fill="currentColor" />
        <path d="M24 19.5l2 5.5 5.5 2-5.5 2-2 5.5-2-5.5-5.5-2 5.5-2z" fill={ORANGE} />
    </svg>
);

// A calendar page with an orange binding: what's coming up.
const EventsIcon = () => (
    <svg viewBox="0 0 48 48" aria-hidden="true" fill="none">
        <rect x="6" y="10" width="36" height="32" rx="6" fill="currentColor" />
        <path d="M6 18h36" stroke={ORANGE} strokeWidth="5" />
        <path d="M15 5.5v8M33 5.5v8" stroke={ORANGE} strokeWidth="3.5" strokeLinecap="round" />
        <rect x="13" y="25" width="7" height="6" rx="1.5" fill="#fff" />
        <rect x="24" y="25" width="7" height="6" rx="1.5" fill="#fff" opacity="0.55" />
        <rect x="13" y="33" width="7" height="5" rx="1.5" fill="#fff" opacity="0.55" />
    </svg>
);

const OpportunityIcon = () => (
    <svg viewBox="0 0 48 48" aria-hidden="true" fill="none">
        <path d="M24 13a10.5 10.5 0 0 0-6.4 18.8c1.3 1 2.1 2.5 2.1 4.2h8.6c0-1.7.8-3.2 2.1-4.2A10.5 10.5 0 0 0 24 13z" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" />
        <path d="M20 40.5h8M21.5 44.5h5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        <path d="M24 3.5v4M11.5 8.5l2.6 2.6M36.5 8.5l-2.6 2.6M5.5 21h4M38.5 21h4" stroke={ORANGE} strokeWidth="3" strokeLinecap="round" />
    </svg>
);

// Paired silhouettes keep the smaller app icons legible at a glance. The
// six original illustrations above are also used by the homepage cards.
const illustrations = {
    community: CommunityIcon, events: EventsIcon, farms: FarmIcon,
    trusted: BusinessIcon, talent: TalentIcon, opportunities: OpportunityIcon,
};

const artwork = {
    messages: <>
        <rect x="4" y="10" width="40" height="29" rx="6" />
        <path d="m6.5 13 15.2 10.8a4 4 0 0 0 4.6 0L41.5 13" fill="none" stroke={ORANGE} strokeWidth="3.8" strokeLinecap="round" />
    </>,
    members: <>
        <circle cx="33" cy="16" r="6" fill={ORANGE} /><path d="M25 36v-3a8.5 8.5 0 0 1 17 0v3z" fill={ORANGE} />
        <circle cx="18" cy="14" r="7" /><path d="M4 39v-3a14 14 0 0 1 28 0v3z" />
    </>,
    feed: <>
        <rect x="6" y="7" width="35" height="26" rx="8" /><path d="m11 29-1 12 13-10" />
        <path d="M14 16h18m-18 7h12" stroke="var(--color-surface)" strokeWidth="3" strokeLinecap="round" />
        <circle cx="38" cy="9" r="5.5" fill={ORANGE} />
    </>,
    profile: <>
        <path d="M7 41a17 17 0 0 1 34 0z" /><circle cx="24" cy="15" r="9" fill={ORANGE} />
    </>,
    wallet: <>
        <path d="m8 16 24-9c3-1 5 0 5 3v10H8z" fill={ORANGE} />
        <rect x="5" y="14" width="37" height="26" rx="5" />
        <rect x="29" y="22" width="15" height="10" rx="3" fill={ORANGE} />
        <circle cx="34" cy="27" r="1.8" fill="white" />
    </>,
    // The store apps' Tickets (utils/storeBuild.js): a ticket with an orange stub.
    tickets: <>
        <path d="M4 14a4 4 0 0 1 4-4h32a4 4 0 0 1 4 4v5.5a4.5 4.5 0 0 0 0 9V34a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-5.5a4.5 4.5 0 0 0 0-9z" />
        <path d="M31 13.5v3.5M31 22.25v3.5M31 31v3.5" stroke={ORANGE} strokeWidth="3.4" strokeLinecap="round" />
    </>,
    notifications: <>
        <path d="M9 34c0-2 4-5 4-9v-5a11 11 0 0 1 22 0v5c0 4 4 7 4 9v2H9z" />
        <circle cx="24" cy="8" r="3" fill={ORANGE} /><path d="M19 39h10a5 5 0 0 1-10 0z" fill={ORANGE} />
    </>,
    hub: <>
        <rect x="6" y="6" width="16" height="16" rx="4" /><rect x="26" y="6" width="16" height="16" rx="4" fill={ORANGE} />
        <rect x="6" y="26" width="16" height="16" rx="4" /><rect x="26" y="26" width="16" height="16" rx="4" />
    </>,
};

// Pastel fields from the homepage, with BIES blue and orange for the artwork.
const tints = {
    community: 'peach', events: 'lilac', farms: 'leaf', trusted: 'blue',
    talent: 'sky', opportunities: 'gold', messages: 'blue', members: 'sky', profile: 'peach',
    wallet: 'leaf', feed: 'lilac', notifications: 'gold', media: 'peach', courses: 'lilac',
    cowork: 'leaf', leaderboard: 'gold', dashboard: 'sky', news: 'blue', bounties: 'gold',
    feedback: 'sky', marketplace: 'peach',
};

export default function AppGlyph({ page }) {
    const id = page.id === 'wallet' && ticketsOnly() ? 'tickets' : page.id;
    const Illustration = illustrations[id];
    const Icon = page.icon;
    return <span aria-hidden="true" className={'app-glyph tint-' + (tints[page.id] || 'blue')}>
        {Illustration ? <Illustration /> : artwork[id]
            ? <svg viewBox="0 0 48 48" fill="currentColor">{artwork[id]}</svg>
            : <Icon className="app-line-icon" strokeWidth={2.2} />}
    </span>;
}
