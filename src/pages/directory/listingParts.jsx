// The design study's listing page, in parts every listing kind shares
// (Services, Dining, Farms, Talents, Opportunities, Marketplace): the inset
// hero, the credit pill, the header, the ruled action icons, the trust card,
// the photo mosaic and team rows. Styles: design/areas/directory.css.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BadgeCheck, ChevronRight, Info, MapPin, Search, ThumbsDown, ThumbsUp, User, UserCheck } from 'lucide-react';
import { Action, Btn, Field, STROKE } from '../../design/kit';
import { BottomSheet, TopSheet } from '../../design/sheets';
import Avatar from '../../components/Avatar';
import CoverPhoto from '../../components/CoverPhoto';
import InitialAvatar from '../../components/InitialAvatar';
import { getAssetUrl } from '../../utils/assets';
import { trustPercent } from '../../components/directory/ListingReviews';
import { normalize } from '../discovery/memberCatalog';
import '../../design/areas/directory.css';

const cx = (...names) => names.filter(Boolean).join(' ');

// The study's section heading (F9), for the sections drawn by older parts.
export const sectionTitleStyle = {
    fontSize: 'clamp(17px, min(5vw, 21.5px), 22px)',
    fontWeight: 700,
    letterSpacing: '-0.045em',
    lineHeight: 1.13,
    margin: '20px 0 9px',
};


/** A member's photo in the study's disc, or their initials. */
export function MemberAvatar({ person, className }) {
    const profile = person?.profile || person || {};
    return <span className={cx('lk-avatar', className)} aria-hidden="true">
        <Avatar src={profile.avatar} fallback={<InitialAvatar name={profile.name} />} />
    </span>;
}

/**
 * The inset, rounded hero (35% of the width tall; `tall`: the study's cover,
 * 54%). `onOpen` makes the photo
 * a button that shows all of it; without a photo, the kind's icon.
 */
export function ListingHero({ photo, frame, alt, icon: Icon, onOpen, label, tall }) {
    const cls = cx('lkd-hero', tall && 'lkd-hero-tall');
    if (!photo) return <div className={cx(cls, 'lkd-hero-blank')} aria-hidden="true">{Icon && <Icon strokeWidth={STROKE} />}</div>;
    const picture = <CoverPhoto src={photo} frame={frame} alt={alt} focus="center 46%" />;
    return onOpen
        ? <button type="button" className={cls} onClick={onOpen} aria-label={label || alt}>{picture}</button>
        : <div className={cls}>{picture}</div>;
}

/** "Owner", "Posted by", "Offered by" or "Seller" and who, straddling the hero's edge. */
export function CreditPill({ role, person, name, to }) {
    const shown = name || person?.profile?.name || '';
    return <Action to={to} className="lkd-credit" aria-label={role + ' · ' + shown}>
        <span className="lkd-credit-text"><small>{role}</small><strong>{shown}</strong></span>
        <MemberAvatar person={person} />
    </Action>;
}

/**
 * The title block under the hero: the credit pill (or the kind's mark), the
 * title, a one-line lede, the place with a MapPin, then `children` (the
 * owner badge).
 */
export function PlaceHeader({ credit, mark: Mark, title, lede, place, placeIcon: PlaceIcon, children }) {
    return <div className={cx('lkd-place-header', credit && 'lkd-has-credit')}>
        {credit || (Mark && <span className="lkd-place-mark" aria-hidden="true"><Mark strokeWidth={STROKE} /></span>)}
        <h1 className="lk-title">{title}</h1>
        {lede && <p className="lk-lede">{lede}</p>}
        {place && <p className="lk-meta lkd-place">{PlaceIcon && <PlaceIcon strokeWidth={STROKE} aria-hidden="true" />}<span>{place}</span></p>}
        {children}
    </div>;
}

/**
 * The ruled row of round, tinted action icons. Each item: { key, label,
 * icon, tint ('contact' | 'location' | 'website' | 'socials' | 'plain'),
 * onClick | href | to, pressed }.
 */
export function ListingIcons({ items, label }) {
    if (!items.length) return null;
    return <div className="lkd-icons" role="group" aria-label={label}>
        {items.map(({ key, label: text, icon: Icon, tint = 'plain', onClick, href, to, pressed }) =>
            <Action key={key} className="lkd-icon-action" data-tint={tint} onClick={onClick} href={href} to={to}
                aria-pressed={pressed === undefined ? undefined : !!pressed}>
                <span className="lkd-icon"><Icon strokeWidth={STROKE} aria-hidden="true" /></span>
                <span>{text}</span>
            </Action>)}
    </div>;
}

/** "Member verified" or "Owner unverified", with what it means in a sheet. */
export function OwnerBadge({ verified }) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const Icon = verified ? UserCheck : User;
    return <div className="lkd-owner-status">
        <button type="button" className={cx('lkd-owner-badge', verified && 'lkd-verified')} onClick={() => setOpen(true)} aria-haspopup="dialog">
            <Icon strokeWidth={STROKE} aria-hidden="true" />{t(verified ? 'lkd.owner.verified' : 'lkd.owner.unverified')}
            <Info className="lkd-owner-info" strokeWidth={STROKE} aria-hidden="true" />
        </button>
        {open && <BottomSheet title={t(verified ? 'lkd.owner.verified' : 'lkd.owner.unverified')} onClose={() => setOpen(false)}>
            <p className="lkd-sheet-text">{t(verified ? 'lkd.owner.verifiedBody' : 'lkd.owner.unverifiedBody')}</p>
        </BottomSheet>}
    </div>;
}

/**
 * The BIES Trust Score card. BIES Trusted: the share of votes that are
 * upvotes as a ring. Before that: how far it is (upvotes net of downvotes,
 * as the server counts). `onVote(vote)` adds Upvote / Downvote; `myVote` is
 * the member's own (1 or -1), shown pressed.
 */
export function TrustCard({ listing, onVote, myVote }) {
    const { t } = useTranslation();
    const threshold = listing.trustedThreshold || 5;
    const up = listing.vouchCount ?? 0;
    const down = listing.downvoteCount ?? 0;
    const net = Math.max(0, listing.reputationScore ?? up - down);
    const trusted = !!listing.isCertified;
    const percent = trustPercent(up, down) ?? 0;
    const remaining = Math.max(1, threshold - net);
    return <section className="lkd-trust" aria-label={t('lkd.trust.title')}>
        <div className="lkd-trust-top">
            <h2>{t('lkd.trust.title')}</h2>
            {trusted && <span className="lkd-trust-badge"><BadgeCheck strokeWidth={STROKE} aria-hidden="true" /> {t('lkd.trust.trusted')}</span>}
        </div>
        {trusted
            ? <div className="lkd-trust-data">
                <div className="lkd-trust-meter" style={{ '--score': percent + '%' }}><strong>{percent}%</strong></div>
                <div><strong>{t('lkd.trust.positive')}</strong><small>{t('lkd.trust.upvotes', { count: up })} · {t('lkd.trust.downvotes', { count: down })}</small></div>
            </div>
            : <div className="lkd-trust-progress">
                <strong>{t('lkd.trust.progress', { count: net, threshold })}</strong>
                <progress value={Math.min(net, threshold)} max={threshold} aria-label={t('lkd.trust.progressLabel')} />
                <small>{t('lkd.trust.remaining', { count: remaining })}</small>
            </div>}
        {onVote && <div className="lkd-trust-votes" role="group" aria-label={t('lkd.trust.yourVote')}>
            <button type="button" aria-pressed={myVote === 1} onClick={() => onVote(1)}><ThumbsUp strokeWidth={STROKE} aria-hidden="true" />{t('lkd.trust.upvote')}</button>
            <button type="button" aria-pressed={myVote === -1} onClick={() => onVote(-1)}><ThumbsDown strokeWidth={STROKE} aria-hidden="true" />{t('lkd.trust.downvote')}</button>
        </div>}
        <details className="lkd-trust-explain">
            <summary>{t('lkd.trust.how')} <ChevronRight strokeWidth={STROKE} aria-hidden="true" /></summary>
            <p>{t('lkd.trust.howBody', { threshold })}</p>
        </details>
    </section>;
}

/** Up to three photos (1.4fr / 1fr), "+N" on the third; tapping opens the photo. */
export function PhotoMosaic({ photos, onOpen, label }) {
    const { t } = useTranslation();
    if (!photos.length) return null;
    const shown = photos.slice(0, 3);
    return <div className={'lkd-mosaic lkd-tiles-' + shown.length}>
        {shown.map((src, i) => {
            const more = i === 2 ? photos.length - 3 : 0;
            return <button key={src + i} type="button" onClick={() => onOpen?.(i)}
                aria-label={t('lkd.photos.open', { name: label, n: i + 1, count: photos.length })}>
                <img src={getAssetUrl(src)} alt="" loading="lazy" />
                {more > 0 && <span aria-hidden="true">+{more}</span>}
            </button>;
        })}
    </div>;
}

/**
 * A list's picture: the listing's photo (`frame`: its chosen square; else
 * `position`, the part to keep in view: utils/coverFrame.js squareOf), or a blank tile.
 */
export function ListArt({ photo, frame, position }) {
    return <span className="lk-art"><Avatar src={photo} frame={frame} position={position} fallback={<span className="lkd-art-blank" />} /></span>;
}

/**
 * The study's "Filter and sort" top sheet for a listing list: a location
 * (typed, or one of the list's places), its facets (`facet`: { label,
 * options: [[value, label]] } as `value.facet`, or `facets` with their own
 * `key`, or a function of the draft), the sort, and the app's own switches (`checks`: [{ key, label }]).
 * Nothing changes until "Show results". `value` is { place, facet, sort,
 * ...facets, ...checks }; `places: null` leaves the location out.
 */
export function BrowseFilterSheet({ value, places = [], facet, facets = [], sorts, checks = [], onApply, onClose }) {
    const { t } = useTranslation();
    const [draft, setDraft] = useState(value);
    const set = (changes) => setDraft((d) => ({ ...d, ...changes }));
    // Facets may follow the draft (a type's own kinds): pass a function of it.
    const selects = [...(facet ? [{ ...facet, key: 'facet' }] : []), ...(typeof facets === 'function' ? facets(draft) : facets)];
    const blank = { ...Object.fromEntries(Object.keys(value).map((k) => [k, typeof value[k] === 'boolean' ? false : ''])), place: '', sort: '' };
    const suggestions = (places || []).filter((p) => normalize(p).includes(normalize(draft.place))).slice(0, 6);
    return <TopSheet title={t('lkd.filters.title')} onClose={onClose}>
        <form className="lk-browse-filters" onSubmit={(e) => { e.preventDefault(); onApply(draft); }}>
            {places && <><label className="lk-filter-label">{t('lkd.filters.location')}
                <span className="lk-searchbox"><Search strokeWidth={STROKE} aria-hidden="true" />
                    <input type="search" value={draft.place} placeholder={t('lkd.filters.placeSearch')} autoComplete="off" enterKeyHint="search"
                        onChange={(e) => set({ place: e.target.value })} /></span>
            </label>
            <div className="lk-place-suggestions" role="group" aria-label={t('lkd.filters.suggested')}>{suggestions.map((p) =>
                <button type="button" key={p} aria-pressed={draft.place === p} onClick={() => set({ place: p })}>
                    <MapPin strokeWidth={STROKE} aria-hidden="true" /><span>{p}</span></button>)}</div></>}
            {selects.map((f) => <Field key={f.key} label={f.label}>
                <select value={draft[f.key] || ''} onChange={(e) => set({ [f.key]: e.target.value })}>
                    <option value="">{f.all || t('lkd.filters.all')}</option>
                    {f.options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
            </Field>)}
            <Field label={t('lkd.filters.sort')}>
                <select value={draft.sort} onChange={(e) => set({ sort: e.target.value })}>
                    {(typeof sorts === 'function' ? sorts(draft) : sorts).map(([v, label]) => <option key={v || 'usual'} value={v}>{label}</option>)}
                </select>
            </Field>
            {checks.map((c) => <label key={c.key} className="lkd-filter-check">
                <input type="checkbox" checked={!!draft[c.key]} onChange={(e) => set({ [c.key]: e.target.checked })} />{c.label}
            </label>)}
            <div className="lk-filter-actions">
                <Btn variant="secondary" onClick={() => setDraft(blank)}>{t('lkd.filters.reset')}</Btn>
                <Btn type="submit">{t('lkd.filters.apply')}</Btn>
            </div>
        </form>
    </TopSheet>;
}
