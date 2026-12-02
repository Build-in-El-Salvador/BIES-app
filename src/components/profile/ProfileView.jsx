import { Children, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { nip19 } from 'nostr-tools';
import {
    Briefcase, Store, Leaf, Rocket, MapPin, Globe, Twitter, Linkedin, Instagram, Link2, User, ImageOff, Plus, CalendarDays, Edit,
} from 'lucide-react';
import { profilesApi, directoryApi, talentApi } from '../../services/api';
import { useFeature, useFeatureFlags } from '../../context/FeatureFlagsContext';
import { listingSection } from '../../design/sections';
import { useLightbox } from '../../context/LightboxContext';
import { parseNoteContent } from '../../utils/noteUtils';
import { getAssetUrl } from '../../utils/assets';
import { isPlaceholderName } from '../../utils/profileComplete';
import { joinedDate } from '../../utils/joinedDate';
import { sectionHasContent } from '../../utils/profileSections';
import { asOthersSeeIt, customLinksOf, instagramLink, rolesOf } from '../../utils/profileFields';
import Feed from '../../pages/Feed';
import ProfileSection from '../ProfileSection';
import CoverPhoto from '../CoverPhoto';
import AlbumsBlock, { useAlbums } from '../albums/AlbumsBlock';
import TalentSummary from '../talent/TalentSummary';
import { MAX_TALENTS } from '../talent/talentOptions';
import DirectoryListingCard from '../directory/DirectoryListingCard';
import { runsListing, worksAt } from '../directory/listingRoles';
import { saveSwipePreview } from '../../utils/swipeMotion';
import useVisitState from '../../hooks/useVisitState';
import { cachedList, rememberList } from '../../utils/listCache';
import { joinPages, listOf } from '../../utils/listRequests';
import VerifiedTick from '../VerifiedTick';
import InitialAvatar from '../InitialAvatar';
import { Btn } from '../../design/kit';
import '../../design/areas/events.css';

// One row: four on a phone, eight on a wide screen (the CSS hides the rest).
const NETWORK_SHOWN = 8;
// Recommendations come a page at a time (the server's most is 50).
const RECOMMENDATIONS_PAGE = 20;

function isSafeUrl(url) {
    try {
        const { protocol } = new URL(url);
        return protocol === 'http:' || protocol === 'https:';
    } catch {
        return false;
    }
}

// The albums heading, as .pv-h2 (styled-jsx doesn't reach another component's h2).
const H2 = { fontFamily: 'var(--font-sans)', fontSize: '1.15rem', fontWeight: 700, color: 'var(--color-gray-900)' };

const listingPath = (l) => `${l.type === 'FARM' ? '/farms' : '/trusted'}/${l.id}`;
const sameName = (a, b) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A member's profile, laid out like Facebook's: the cover against the top
 * bar, the photo with the name and follower counts beside it, the bio, the
 * buttons, then All / Photos / Talent / Recommendations. All has their
 * details (role, the BIES businesses they run and work at, projects, place,
 * links, when they joined), their
 * Network, and their posts in the BIES feed, as the Feed shows them (likes,
 * reposts, replies); Photos has the pictures from those posts; Talent has
 * what they offer to do, with their proof of work (BIES Talents), when
 * they've listed any; Recommendations has the businesses and farms they
 * vouch for, their newest first, when they vouch for any.
 * Used by your own profile (Profile) and everyone else's (PublicProfile).
 *
 * @param {object}    profile      GET /profiles/:id or /profiles/me
 * @param {object}    nostrProfile their kind 0, for a missing photo or cover
 * @param {boolean}   isOwn
 * @param {ReactNode} bio          the bio as the page wants it shown (e.g. translatable)
 * @param {ReactNode} actions      the buttons under the bio (.pv-btn)
 * @param {boolean}   showBack     (unused: the app bar has the back key)
 * @param {ReactNode} children     page-specific panels, after the Network
 */
const ProfileView = ({ profile, nostrProfile, isOwn, bio, actions, showBack, children }) => {
    const { t, i18n } = useTranslation();
    const lightbox = useLightbox();
    const projectsEnabled = useFeature('projects');
    const talentEnabled = useFeature('talent');
    const directoriesEnabled = useFeature('directories');
    // A business, farm, dining or health place shows (and links) only while
    // its own section is on: Services, Farms, Dining, Health (design/sections.js).
    const { flags } = useFeatureFlags();
    const listingOn = (l) => !!listingSection(l, (flag) => flags[flag] !== false);
    const userId = profile.user?.id || profile.userId;
    // The tab open, as Back brings it back (hooks/useVisitState.js).
    const [tab, setTab] = useVisitState('profile.tab', 'all');
    const [followers, setFollowers] = useState({ list: [], total: 0 });
    const [following, setFollowing] = useState({ list: [], total: 0 });
    const [listings, setListings] = useState([]); // the businesses and farms they run
    const [teamListings, setTeamListings] = useState([]); // the ones they say they work at
    const [talents, setTalents] = useState([]);
    // As far as "Show more" went, kept for Back (utils/listCache.js).
    const recommendationsKey = `recommended-by:${userId}`;
    const [recommendations, setRecommendations] = useState(() => cachedList(recommendationsKey) || { list: [], total: 0, page: 0, loading: false });
    const [posts, setPosts] = useState({ list: [], loading: true });
    const pubkey = useMemo(() => {
        if (profile.user?.nostrPubkey) return profile.user.nostrPubkey;
        try {
            const decoded = profile.nostrNpub ? nip19.decode(profile.nostrNpub) : null;
            return decoded?.type === 'npub' ? decoded.data : null;
        } catch { return null; }
    }, [profile.user?.nostrPubkey, profile.nostrNpub]);
    // Their posts in the BIES feed, unless they turned them off (Settings → Privacy).
    const feedEnabled = useFeature('feed');
    const membersEnabled = useFeature('members');
    const showPosts = feedEnabled && !!pubkey && profile.nostrFeedMode !== 'off';

    // Another member's profile in the same page (from their network): none
    // of the last one's people or businesses meanwhile, and its answers,
    // when they come late, are dropped (cancelled).
    // "Runs" and "Works at" come from the server as their profile's
    // details do (Settings → Privacy), and "Works at" only for businesses
    // they said they work at themselves, not a team someone put them on.
    useEffect(() => {
        setFollowers({ list: [], total: 0 });
        setFollowing({ list: [], total: 0 });
        setListings([]);
        setTeamListings([]);
        if (!userId) return undefined;
        let cancelled = false;
        const page = (res) => ({ list: res?.data || [], total: res?.pagination?.total ?? (res?.data || []).length, hidden: !!res?.hidden });
        profilesApi.getFollowers(userId, { limit: 50 }).then((res) => { if (!cancelled) setFollowers(page(res)); }).catch(() => {});
        profilesApi.getFollowing(userId, { limit: 50 }).then((res) => { if (!cancelled) setFollowing(page(res)); }).catch(() => {});
        if (directoriesEnabled) {
            directoryApi.list({ runBy: userId, limit: 20 })
                .then((res) => { if (!cancelled) setListings(res?.data || []); })
                .catch(() => {});
            directoryApi.list({ worksAt: userId, limit: 20 })
                .then((res) => { if (!cancelled) setTeamListings(res?.data || []); })
                .catch(() => {});
        }
        return () => { cancelled = true; };
    }, [userId, directoriesEnabled]);

    // What they offer to do (BIES Talents).
    useEffect(() => {
        setTalents([]);
        if (!userId || !talentEnabled) return undefined;
        let cancelled = false;
        talentApi.list({ userId, limit: 20 })
            .then((res) => { if (!cancelled) setTalents(res?.data || []); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [userId, talentEnabled]);

    // The businesses and farms they recommend (vouch for), newest first.
    // Shown before: at once, and as many pages as were shown are asked
    // again, so Back finds its place in them.
    useEffect(() => {
        const kept = cachedList(recommendationsKey);
        setRecommendations(kept || { list: [], total: 0, page: 0, loading: false });
        if (!userId || !directoriesEnabled) return undefined;
        let cancelled = false;
        const upTo = kept?.page || 1;
        Promise.all(Array.from({ length: upTo }, (_, i) => directoryApi.recommendedBy(userId, { page: i + 1, limit: RECOMMENDATIONS_PAGE })))
            .then((answers) => {
                const next = { list: joinPages(answers.map(listOf)), total: answers[0]?.pagination?.total ?? 0, page: upTo, loading: false };
                rememberList(recommendationsKey, next);
                if (!cancelled) setRecommendations(next);
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [userId, directoriesEnabled]);

    const moreRecommendations = () => {
        const page = recommendations.page + 1;
        setRecommendations((r) => ({ ...r, loading: true }));
        directoryApi.recommendedBy(userId, { page, limit: RECOMMENDATIONS_PAGE })
            .then((res) => setRecommendations((r) => {
                const next = { list: joinPages([r.list, listOf(res)]), total: res?.pagination?.total ?? r.total, page, loading: false };
                rememberList(recommendationsKey, next);
                return next;
            }))
            .catch(() => setRecommendations((r) => ({ ...r, loading: false })));
    };

    // Their network: everyone they're connected to, either way; people who
    // follow each other first, as close as BIES gets to Facebook friends.
    const network = useMemo(() => {
        const followerIds = new Set(followers.list.map((p) => p.id));
        const people = new Map();
        for (const p of following.list) people.set(p.id, { ...p, mutual: followerIds.has(p.id) });
        for (const p of followers.list) if (!people.has(p.id)) people.set(p.id, { ...p, mutual: false });
        return [...people.values()].sort((a, b) => Number(b.mutual) - Number(a.mutual));
    }, [followers.list, following.list]);

    // Kept to themselves (Settings → Privacy: Network): the counts, no one listed.
    const networkHidden = !isOwn && (followers.hidden || following.hidden);
    const albums = useAlbums({ userId });

    // The businesses and farms they run (theirs, or one staff linked them to),
    // then the ones they work at (not one they run as well). The one named as
    // their company links from there instead.
    // "What you do": each role's company links to its listing, when it's one of these.
    const roles = rolesOf(profile);
    const businesses = listings.filter((l) => runsListing(l, userId) && listingOn(l));
    const workplaces = worksAt(teamListings.filter(listingOn), userId, businesses);
    const listingFor = (company) => businesses.find((l) => sameName(l.name, company)) || workplaces.find((l) => sameName(l.name, company));
    const roleListings = new Set(roles.map((r) => listingFor(r.company)).filter(Boolean));
    const otherBusinesses = businesses.filter((l) => !roleListings.has(l));
    const otherWorkplaces = workplaces.filter((l) => !roleListings.has(l));
    // The ones they recommend, in the sections that are on.
    const recommended = recommendations.list.filter(listingOn);
    const recommendedCount = recommendations.total - (recommendations.list.length - recommended.length);

    // Pictures from their own posts (not ones they reposted).
    const photos = useMemo(
        () => posts.list.filter((post) => post.pubkey === pubkey).flatMap((post) => parseNoteContent(post.content).images),
        [posts.list, pubkey],
    );

    // Talent beside Photos: on your own profile (to add yours), or when they listed some.
    // The study shows all four tabs; each needs its feature, and says so when it's empty.
    const showTalent = talentEnabled;
    // Recommendations beside Talent: on your own profile, or when they vouch for any.
    const showRecommendations = directoriesEnabled;
    const tabs = ['all', 'photos', ...(showTalent ? ['talent'] : []), ...(showRecommendations ? ['recommendations'] : [])];
    // A tab that went away while open (Talents switched off): back to All.
    const openTab = tabs.includes(tab) ? tab : 'all';

    const avatar = profile.avatar || nostrProfile?.picture || '';
    const banner = profile.banner || nostrProfile?.banner || '';
    const name = profile.name || t('common.unnamed', 'Unnamed');
    // Sections switched off in Edit profile: the server leaves them out for
    // everyone else; their member's own page leaves them out too.
    const shown = isOwn ? asOthersSeeIt(profile) : profile;
    const projects = projectsEnabled && Array.isArray(shown.biesProjects) ? shown.biesProjects : [];
    // Edit profile → Experience switched off hides it from the profile.
    const experience = shown.showExperience !== false && Array.isArray(shown.experience)
        ? shown.experience.filter((e) => e?.title || e?.company)
        : [];
    // A section left blank in Edit profile would show as an empty box.
    const sections = Array.isArray(shown.customSections) ? shown.customSections.filter(sectionHasContent) : [];
    const instagram = instagramLink(shown.instagram);
    const links = [
        shown.website && isSafeUrl(shown.website) && { key: 'web', Icon: Globe, href: shown.website, label: shown.website.replace(/^https?:\/\//, '').replace(/\/$/, '') },
        instagram && { key: 'ig', Icon: Instagram, href: instagram.href, label: instagram.label },
        shown.twitter && { key: 'x', Icon: Twitter, href: `https://x.com/${shown.twitter.replace('@', '')}`, label: `@${shown.twitter.replace('@', '')}` },
        shown.linkedin && isSafeUrl(shown.linkedin) && { key: 'in', Icon: Linkedin, href: shown.linkedin, label: 'LinkedIn' },
        ...customLinksOf(shown).map((l, i) => ({ key: `link-${i}`, Icon: Link2, href: l.url, label: l.label })),
    ].filter(Boolean);
    const tags = Array.isArray(shown.tags) ? shown.tags : [];
    const filledIn = roles.length || otherBusinesses.length || otherWorkplaces.length || projects.length || profile.location || links.length || tags.length;
    const joined = joinedDate(profile.user?.createdAt, i18n.language);

    const companyText = (company) => {
        const listing = listingFor(company);
        return listing
            ? <Link to={listingPath(listing)} className="pv-link">{company}</Link>
            : <strong>{company}</strong>;
    };

    return (
        <div className="pv lk-page">
            {/* A strip of the cover; tap it for the whole picture. */}
            <div
                className={`pv-cover${banner ? ' has-image' : ''}`}
                {...(banner ? {
                    role: 'button',
                    tabIndex: 0,
                    'aria-label': t('profileView.viewCover'),
                    onClick: () => lightbox?.open(getAssetUrl(banner)),
                    onKeyDown: (e) => { if (e.key === 'Enter') lightbox?.open(getAssetUrl(banner)); },
                } : {})}
            >
                {/* The part its member chose, when it's their BIES banner */}
                {banner && <CoverPhoto src={banner} frame={profile.banner ? profile.coverFrame : ''} />}
            </div>

            <div className="pv-sheet">
                <div className="pv-head">
                    <button
                        type="button"
                        className="pv-avatar"
                        onClick={() => avatar && lightbox?.open(getAssetUrl(avatar))}
                        aria-label={name}
                    >
                        {avatar ? <img src={getAssetUrl(avatar)} alt="" /> : <InitialAvatar name={profile.name} />}
                    </button>
                    <div className="pv-title">
                        <h1 className="pv-name">{name}{profile.verified && <VerifiedTick size={24} />}</h1>
                        {userId && (
                            <p className="pv-counts">
                                <Link to={`/members/${userId}/followers`} state={isOwn ? undefined : { name }} className="pv-count">
                                    {t('profileView.followers', { count: followers.total })}
                                </Link>
                                <span aria-hidden="true"> · </span>
                                <Link to={`/members/${userId}/following`} state={isOwn ? undefined : { name }} className="pv-count">
                                    {t('profileView.following', { count: following.total })}
                                </Link>
                            </p>
                        )}
                    </div>
                </div>

                {(bio || profile.bio) && <div className="pv-bio">{bio || profile.bio}</div>}

                {actions && <div className="pv-actions">{actions}</div>}

                <div className="pv-tabs" role="tablist">
                    {tabs.map((key) => (
                        <button
                            key={key}
                            type="button"
                            role="tab"
                            aria-pressed={openTab === key}
                            data-swipe-back={key === 'all' && openTab !== 'all' ? '' : undefined}
                            data-swipe-preview-key={key === 'all' ? 'profile.' + window.history.state?.key : undefined}
                            aria-selected={openTab === key}
                            className={`pv-tab${openTab === key ? ' active' : ''}`}
                            onClick={event => {
                                if (openTab === 'all' && key !== 'all') saveSwipePreview(event.currentTarget.closest('.app-content'), 'profile.' + window.history.state?.key, window.location.pathname);
                                setTab(key);
                            }}
                        >
                            {t(`profileView.tabs.${key}`)}
                        </button>
                    ))}
                </div>
            </div>

            {openTab === 'talent' && (talents.length > 0 ? (
                talents.map((talent) => (
                    <section key={talent.id} className="pv-section">
                        <TalentSummary talent={talent} isOwn={!!isOwn} />
                    </section>
                ))
            ) : (
                <section className="pv-section">
                    <h2 className="pv-h2">{t('profileView.tabs.talent')}</h2>
                    <p className="pv-muted">{t('talent.profileEmptyOwn')}</p>
                    <Link to="/talents/new" className="pv-link pv-add-talent">
                        <Plus size={16} aria-hidden="true" /> {t('talent.add')}
                    </Link>
                </section>
            ))}
            {openTab === 'recommendations' && (
                <section className="pv-section">
                    <h2 className="pv-h2">
                        {t('profileView.tabs.recommendations')}
                        {recommendedCount > 0 && <span className="pv-h2-count">{recommendedCount}</span>}
                    </h2>
                    {recommended.length > 0 ? (
                        <>
                            <ul className="pv-recs">
                                {recommended.map((listing) => (
                                    <li key={listing.id}><DirectoryListingCard listing={listing} type={listing.type} /></li>
                                ))}
                            </ul>
                            {recommendations.list.length < recommendations.total && (
                                <button type="button" className="pv-more" onClick={moreRecommendations} disabled={recommendations.loading}>
                                    {t('profileView.showMore')}
                                </button>
                            )}
                        </>
                    ) : (
                        <>
                            <p className="pv-muted">{t('profileView.recommendationsEmptyOwn')}</p>
                            <Link to="/trusted" className="pv-link pv-add-talent">{t('profileView.findBusinesses')}</Link>
                        </>
                    )}
                </section>
            )}
            {openTab === 'talent' && isOwn && talents.length > 0 && talents.length < MAX_TALENTS && (
                <section className="pv-section">
                    <Link to="/talents/new" className="pv-link pv-add-talent">
                        <Plus size={16} aria-hidden="true" /> {t('talent.addAnother')}
                    </Link>
                </section>
            )}
            {openTab === 'photos' && albums.show && (
                <section className="pv-section">
                    <AlbumsBlock albums={albums.albums} canManage={albums.canManage} titleStyle={H2} />
                </section>
            )}
            {openTab === 'photos' && (
                <section className="pv-section">
                    <h2 className="pv-h2">{t(albums.albums.length ? 'profileView.photosFromPosts' : 'profileView.tabs.photos')}</h2>
                    {photos.length > 0 ? (
                        <div className="pv-photos">
                            {photos.map((src, i) => (
                                <button key={`${src}-${i}`} type="button" className="pv-photo" aria-label={t('profileView.openPhoto', { n: i + 1 })} onClick={() => lightbox?.open(src, photos)}>
                                    <img src={src} alt="" loading="lazy" />
                                </button>
                            ))}
                        </div>
                    ) : (
                        <p className="pv-empty">
                            <ImageOff size={20} aria-hidden="true" />
                            {posts.loading && showPosts ? t('common.loading', 'Loading...') : t('profileView.noPhotos')}
                        </p>
                    )}
                </section>
            )}

            {/* Kept mounted on Photos, so the posts stay loaded and as they were. */}
            <div hidden={openTab !== 'all'}>
                {(filledIn || joined || isOwn) && (
                    <section className="pv-section">
                        <h2 className="pv-h2">{t('profileView.details')}</h2>
                        <ul className="pv-details">
                            {roles.map((r, i) => (
                                <li key={`role-${i}`}>
                                    <Briefcase size={20} aria-hidden="true" />
                                    <span>
                                        {r.title && r.company && <>{r.title} {t('profileView.at')} {companyText(r.company)}</>}
                                        {r.title && !r.company && r.title}
                                        {!r.title && r.company && companyText(r.company)}
                                    </span>
                                </li>
                            ))}
                            {otherBusinesses.map((l) => (
                                <li key={l.id}>
                                    {l.type === 'FARM' ? <Leaf size={20} aria-hidden="true" /> : <Store size={20} aria-hidden="true" />}
                                    <span>{t('profileView.runs')} <Link to={listingPath(l)} className="pv-link">{l.name}</Link></span>
                                </li>
                            ))}
                            {otherWorkplaces.map((l) => (
                                <li key={l.id}>
                                    <Briefcase size={20} aria-hidden="true" />
                                    <span>{t('profileView.worksAt')} <Link to={listingPath(l)} className="pv-link">{l.name}</Link></span>
                                </li>
                            ))}
                            {projects.map((p) => (
                                <li key={p.id}>
                                    <Rocket size={20} aria-hidden="true" />
                                    <span>
                                        {p.role ? `${p.role} · ` : `${t('profileView.workingOn')} `}
                                        <Link to={`/opportunities/${p.id}`} className="pv-link">{p.name}</Link>
                                    </span>
                                </li>
                            ))}
                            {profile.location && (
                                <li><MapPin size={20} aria-hidden="true" /><span>{profile.location}</span></li>
                            )}
                            {links.map(({ key, Icon, href, label }) => (
                                <li key={key}>
                                    <Icon size={20} aria-hidden="true" />
                                    <a href={href} target="_blank" rel="noopener noreferrer" className="pv-link">{label}</a>
                                </li>
                            ))}
                            {joined && (
                                <li><CalendarDays size={20} aria-hidden="true" /><span>{t('profileView.joined', { date: joined })}</span></li>
                            )}
                        </ul>
                        {tags.length > 0 && (
                            <div className="pv-tags">
                                {tags.map((tag, i) => <span key={`${tag}-${i}`} className="lk-tag">{tag}</span>)}
                            </div>
                        )}
                        {isOwn && !filledIn && (
                            <p className="pv-muted pv-add-details">
                                {t('profileView.addDetails')} <Link to="/profile/edit" className="pv-link">{t('profileView.editProfile')}</Link>
                            </p>
                        )}
                    </section>
                )}

                <section className="pv-section">
                    <div className="pv-section-head">
                        <h2 className="pv-h2">
                            {t('profileView.network')}
                            {network.length > 0 && !networkHidden && <span className="pv-h2-count">{network.length}</span>}
                        </h2>
                        {network.length > 0 && userId && !networkHidden && (
                            <Link to={`/members/${userId}/network`} state={isOwn ? undefined : { name }} className="pv-see-all">{t('profileView.seeAll')}</Link>
                        )}
                    </div>
                    {networkHidden ? (
                        <p className="pv-muted">{t('profileView.networkPrivate', { name })}</p>
                    ) : network.length > 0 ? (
                        <ul className="pv-network">
                            {network.slice(0, NETWORK_SHOWN).map((p) => (
                                <li key={p.id}>
                                    <Link to={`/builder/${p.nostrPubkey || p.id}`} className="pv-person">
                                        <span className="pv-person-photo">
                                            {p.profile?.avatar ? <img src={getAssetUrl(p.profile.avatar)} alt="" /> : <InitialAvatar name={p.profile?.name} />}
                                        </span>
                                        <span className="pv-person-name">{isPlaceholderName(p.profile?.name) ? t('profileView.newMember') : p.profile.name}</span>
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="pv-muted">
                            {isOwn
                                ? <>{t('profileView.networkEmptyOwn')} {membersEnabled && <Link to="/members" className="pv-link">{t('profileView.findMembers')}</Link>}</>
                                : t('profileView.networkEmpty')}
                        </p>
                    )}
                </section>

                {experience.length > 0 && (
                    <section className="pv-section">
                        <h2 className="pv-h2">{t('publicProfile.experience', 'Experience')}</h2>
                        <ul className="pv-details">
                            {experience.map((e, i) => (
                                <li key={i}>
                                    <Briefcase size={20} aria-hidden="true" />
                                    <span>
                                        <strong>{e.title}</strong>
                                        {e.company && <> · {e.company}</>}
                                        {e.date && <span className="pv-muted pv-block">{e.date}</span>}
                                        {e.description && <span className="pv-block">{e.description}</span>}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {sections.map((section, i) => (
                    <section key={i} className="pv-section pv-custom">
                        <ProfileSection section={section} />
                    </section>
                ))}

                {Children.toArray(children).filter((child) => typeof child !== 'string' || child.trim()).map((child, i) => (
                    <section key={i} className="pv-section">{child}</section>
                ))}

                {showPosts && (
                    <section className="pv-section pv-posts">
                        <h2 className="pv-h2 pv-posts-title">{t('profileView.posts')}</h2>
                        {isOwn && <Btn variant="secondary" icon={Edit} to="/feed" className="pv-share">{t('lke.profile.shareUpdate')}</Btn>}
                        <Feed
                            author={pubkey}
                            showCompose={false}
                            emptyText={t(isOwn ? 'profileView.noPostsOwn' : 'profileView.noPosts')}
                            onPosts={(list, loading) => setPosts({ list, loading })}
                        />
                    </section>
                )}
            </div>

        </div>
    );
};

export default ProfileView;
