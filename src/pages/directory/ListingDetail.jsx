import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useLocation, useSearchParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    MapPin, Phone, Instagram, Globe, Mail, AtSign, Clock, AlertCircle, Sprout, Store, Navigation, Share, Check,
    Bookmark, BookmarkCheck, UserCheck, ArrowRightLeft, BadgeCheck, Trash2, Flag, Ban, Pencil, MessageCircle,
    Languages, Target, Tag, Bitcoin, RefreshCw, WheatOff, HeartHandshake, SearchX,
} from 'lucide-react';
import { adminApi, directoryApi } from '../../services/api';
import { cachedDetail, fetchDetail, forgetDetail, rememberDetail } from '../../utils/detailCache';
import { clearLists } from '../../utils/listCache';
import { listingPage } from '../../utils/detailPages';
import { useAuth } from '../../context/AuthContext';
import { getAssetUrl } from '../../utils/assets';
import TranslatableText from '../../components/TranslatableText';
import EmailSheet from '../../components/EmailSheet';
import ListingReviews, { reviewState } from '../../components/directory/ListingReviews';
import RecommendedBy from '../../components/directory/RecommendedBy';
import ListingTeam from '../../components/directory/ListingTeam';
import ListingEvents from '../../components/directory/ListingEvents';
import { OwnershipBanner, OwnershipSheet } from '../../components/directory/ListingOwnership';
import { runnerOf } from '../../components/directory/listingRoles';
import { openExternal } from '../../utils/openExternal';
import { isAppleDevice } from '../../utils/mapApps';
import { publicUrl } from '../../utils/publicUrl';
import { useLightbox } from '../../context/LightboxContext';
import { useModerationDialogs } from '../../components/moderation/useModerationDialogs';
import AlbumsBlock, { useAlbums } from '../../components/albums/AlbumsBlock';
import { Btn, Empty, GroupBox, Row, SectionHead } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { usePageActions, usePageCrumb } from '../../design/chrome';
import { crumbKey, listingSection } from '../../design/sections';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { CreditPill, ListingHero, ListingIcons, OwnerBadge, PhotoMosaic, PlaceHeader, TrustCard, sectionTitleStyle } from './listingParts';
import { profilePath } from './listingLinks';
import '../../components/moderation/Moderation.css';

const PRACTICE_META = {
    'regenerative': { Icon: Sprout, tKey: 'directory.practices.regenerative' },
    'rotational-grazing': { Icon: RefreshCw, tKey: 'directory.practices.rotationalGrazing' },
    'no-gmo-feed': { Icon: WheatOff, tKey: 'directory.practices.noGmoFeed' },
    'animal-welfare': { Icon: HeartHandshake, tKey: 'directory.practices.animalWelfare' },
};


/**
 * A business, venue or farm, as the design study's listing page: the inset
 * hero with the owner's (or poster's) credit pill, the title, what and
 * where, the owner badge, the ruled action icons, the BIES Trust Score
 * (businesses), About, Photos and Team; then what the app has besides
 * (recommenders, events, details, albums, reviews). Its own actions (edit,
 * ownership, report…) are in the app bar's "…" sheet.
 */
const ListingDetail = () => {
    const { id } = useParams();
    const location = useLocation();
    const { t } = useTranslation();
    const { user, isStaff, isAdmin } = useAuth();
    const navigate = useNavigate();

    // Opened before (detailCache), or tapped in a list (the list's copy): drawn
    // from the first frame, no loader.
    const shownAtOnce = () => cachedDetail(listingPage(id)[0])
        || (location.state?.preview?.id === id ? location.state.preview : null);
    const [listing, setListing] = useState(shownAtOnce);
    const [loading, setLoading] = useState(() => !shownAtOnce());
    const [error, setError] = useState(null);
    // The member who runs it is one this member blocked.
    const [blockedOwner, setBlockedOwner] = useState(false);
    const [contactOpen,setContactOpen] = useState(false);
    const [emailOpen, setEmailOpen] = useState(false); // the Email button's Copy / Open sheet
    const [reviewRequest, setReviewRequest] = useState(null); // { vote, n }: open the review form
    const [linkCopied, setLinkCopied] = useState(false);
    const [searchParams] = useSearchParams();
    const [saved, setSaved] = useState(null); // null until the listing says
    const [ownershipSheet, setOwnershipSheet] = useState(null); // 'claim' | 'offer' | 'staff'
    const albums = useAlbums({ listingId: id });
    const [ownershipNotice, setOwnershipNotice] = useState('');
    useEffect(() => { setSaved(null); }, [id]);
    // From "Recommend this one" in the add form (?recommend=1): open the
    // vouch form once the listing is here, if this member can vouch.
    useEffect(() => {
        if (!listing || searchParams.get('recommend') !== '1') return;
        const { mine, canReview: can } = reviewState(listing, user);
        if (can && !mine) setReviewRequest((r) => r || { vote: 1, n: 1 });
    }, [listing, user, searchParams]);

    const lightbox = useLightbox();

    // silent=true refreshes in place (after a review changes) without the full-page loader
    const fetchListing = useCallback(async ({ silent = false } = {}) => {
        const [key, load] = listingPage(id);
        if (!silent) {
            setLoading(true);
            setError(null);
        }
        try {
            setListing(await fetchDetail(key, load));
            setBlockedOwner(false);
        } catch (err) {
            if (err?.data?.reason === 'blocked') {
                setListing(null);
                setBlockedOwner(true);
            }
            // Gone meanwhile (taken down, or its member left): not the copy shown.
            if (err?.status === 404) {
                forgetDetail(key);
                setListing(null);
            }
            if (!silent || err?.status === 404) setError(err.message || 'Failed to load listing');
        } finally {
            if (!silent) setLoading(false);
        }
    }, [id]);

    // Opened before: shown at once. Tapped in a list: the list's copy at once
    // (its reviews and Saved fill in when the page arrives). Either way it's
    // fetched again in place; otherwise the loader until it's here.
    useEffect(() => {
        const shown = shownAtOnce();
        if (!shown) {
            fetchListing();
            return;
        }
        setListing(shown);
        setError(null);
        setLoading(false);
        fetchListing({ silent: true });
    }, [fetchListing, location.state]);

    // After a block the server hides the member's listing or recommendation.
    const { openReport, openBlock, dialogs } = useModerationDialogs({ onBlocked: () => fetchListing() });

    const isProviderPath = location.pathname.startsWith('/trusted');
    const isFarm = listing ? listing.type === 'FARM' : !isProviderPath;
    const backPath = isFarm ? '/farms' : '/trusted';


    // The app bar's "…" (the study's "Listing actions"): set once the listing
    // is known (more.current), so the hook runs before the early returns.
    const more = useRef(null);
    usePageActions(listing && !loading ? { title: t('lkd.detail.actions'), context: true, ...(more.current || {}) } : null);
    // The crumb names what it is (a café opened at /trusted/:id is in Dining).
    const { flags } = useFeatureFlags();
    const place = listingSection(listing, (flag) => flags[flag] !== false);
    usePageCrumb(place ? crumbKey(place) : null);

    if (loading) {
        return <div className="lk-page lkd-detail"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;
    }

    if (error || !listing) {
        return (
            <div className="lk-page lkd-detail">
                {dialogs}
                <Empty icon={SearchX} title={blockedOwner ? t('moderation.blockedListing.title') : t('directory.notFound')}>
                    {blockedOwner ? t('moderation.blockedListing.body') : t('directory.notFoundDesc')}
                </Empty>
                {blockedOwner && <Btn block variant="secondary" to="/settings/blocked">{t('moderation.blockedListing.manage')}</Btn>}
                <Btn block to={backPath}>{t('directory.backToDirectory')}</Btn>
            </div>
        );
    }

    const isOwner = !!user?.id && listing.ownerId === user.id;
    // Who answers for the listing: its linked member when staff entered it,
    // otherwise its creator (server: directory.controller.ts listingMember).
    const listingMemberId = listing.memberUserId || listing.ownerId;
    // That member deletes it; they and whoever added it edit it ("I work
    // there"); whoever added it hands it over while no one else is linked.
    // Admins can edit too (the API allows it), but from the ⋯ menu, so
    // someone else's listing isn't changed by a slip.
    const manages = !!user?.id && listingMemberId === user.id;
    const canEdit = isOwner || manages;
    const canAdminEdit = isAdmin && !canEdit;
    const deleteListing = async () => {
        if (!window.confirm(t('directory.deleteConfirm'))) return;
        try {
            await directoryApi.delete(listing.id);
            forgetDetail(listingPage(listing.id)[0]);
            clearLists();
            navigate(backPath, { replace: true });
        } catch (err) {
            window.alert(err?.message || t('directory.deleteFailed'));
        }
    };
    const listingMemberName = listing.memberUser?.profile?.name || listing.owner?.profile?.name || listing.name;
    const canModerate = !!user?.id && listingMemberId !== user.id && !isOwner;
    const isPending = listing.status === 'pending-review';

    // Handing it to the member who runs it: they claim it ("This is my
    // business"), the owner offers it, or staff move it.
    const transfers = Array.isArray(listing.transfers) ? listing.transfers : [];
    const canClaim = !!user?.id && !isOwner && listing.status === 'active'
        && !transfers.some((tr) => tr.kind === 'claim' && tr.toUserId === user.id);
    const canMove = isStaff && !isOwner;
    const hasMenu = canClaim || isOwner || manages || canMove || canAdminEdit || canModerate || isAdmin;
    // BIES's own page (admins): events hosted as it are BIES events.
    const toggleOfficial = async () => {
        try {
            await adminApi.setListingOfficial(listing.id, !listing.isOfficial);
            fetchListing({ silent: true });
        } catch { /* stays as it was */ }
    };
    const openOwnership = (mode) => setOwnershipSheet(mode);
    const ownershipChanged = (notice) => {
        setOwnershipSheet(null);
        setOwnershipNotice(notice || '');
        fetchListing({ silent: true });
    };

    // Phone calls; WhatsApp opens WhatsApp (wa.me wants digits only).
    const telNumber = (listing.phone || '').replace(/[^\d+]/g, '');
    const waDigits = (listing.whatsapp || '').replace(/\D/g, '');

    const products = Array.isArray(listing.products) ? listing.products.filter((p) => p?.label) : [];
    const practices = (Array.isArray(listing.practices) ? listing.practices : []).filter((p) => PRACTICE_META[p]);
    const skills = Array.isArray(listing.skills) ? listing.skills.filter(Boolean) : [];
    const languages = Array.isArray(listing.languages) ? listing.languages.filter(Boolean) : [];

    const photos = (Array.isArray(listing.photos) ? listing.photos : []).filter(Boolean);
    const photoUrls = photos.map((p) => getAssetUrl(p));
    const categoryLabel = listing.category ? t(`directory.categories.${listing.category}`) : '';

    const instagramValue = (listing.instagram || '').trim();
    const websiteValue = (listing.website || '').trim();
    const emailValue = (listing.email || '').trim();
    const instagramUrl = instagramValue && (/^https?:\/\//i.test(instagramValue)
        ? instagramValue : `https://instagram.com/${encodeURIComponent(instagramValue.replace(/^@/, ''))}`);
    const websiteUrl = websiteValue && (/^https?:\/\//i.test(websiteValue) ? websiteValue : `https://${websiteValue}`);

    // The place-page action row (as on Google Maps): only what this listing has.
    const share = async () => {
        const url = publicUrl(`${backPath}/${listing.id}`);
        try {
            if (navigator.share) {
                await navigator.share({ title: listing.name, url });
                return;
            }
            await navigator.clipboard.writeText(url);
            setLinkCopied(true);
            setTimeout(() => setLinkCopied(false), 2000);
        } catch { /* cancelled */ }
    };
    const mapsQuery = encodeURIComponent(`${listing.name}, ${listing.location || ''}`);
    const isSaved = saved ?? !!listing.savedByMe;
    const toggleSave = async () => {
        const next = !isSaved;
        setSaved(next);
        try {
            await (next ? directoryApi.save(listing.id) : directoryApi.unsave(listing.id));
            // The copy kept for next time says so too.
            const [key] = listingPage(listing.id);
            if (cachedDetail(key)) rememberDetail(key, { ...cachedDetail(key), savedByMe: next });
        } catch {
            setSaved(!next);
        }
    };
    const { mine: myReview, canReview } = reviewState(listing, user);
    const venue = ['restaurant', 'cafe', 'bar'].includes(listing.category);
    // The study's lede: a venue's type, a business's category, a farm's produce.
    const lede = isFarm ? products.map((p) => p.label).slice(0, 4).join(', ')
        : venue ? t('lkd.venue.' + listing.category) : categoryLabel;
    // Who's credited: the member who runs it ("Owner"), else who added it ("Posted by").
    const runner = runnerOf(listing);
    const poster = listing.owner;
    const credited = runner || poster;
    const credit = credited?.profile?.name
        ? <CreditPill role={t(runner ? 'lkd.detail.owner' : 'lkd.detail.postedBy')} person={credited} to={profilePath(credited)} />
        : null;
    const heroPhoto = listing.photo || photos[0];
    const gallery = photos.filter((p) => p !== heroPhoto);
    const galleryUrls = gallery.map((p) => getAssetUrl(p));
    const contactRows = [
        telNumber && { key: 'phone', icon: Phone, tone: 'fig', title: t('lkd.detail.call'), meta: listing.phone, href: `tel:${telNumber}` },
        waDigits && { key: 'whatsapp', icon: MessageCircle, tone: 'leaf', title: 'WhatsApp', meta: listing.whatsapp, onClick: () => openExternal(`https://wa.me/${waDigits}`) },
        emailValue && { key: 'email', icon: Mail, tone: 'sky', title: t('luma.email'), meta: emailValue, onClick: () => { setContactOpen(false); setEmailOpen(true); } },
    ].filter(Boolean);
    const icons = [
        contactRows.length > 0 && { key: 'contact', label: t('luma.contact'), icon: Phone, tint: 'contact', onClick: () => setContactOpen(true) },
        (listing.mapUrl || listing.location) && {
            key: 'location', label: t(isFarm ? 'lkd.detail.location' : 'directory.actions.directions'), icon: Navigation, tint: 'location',
            // The exact place when the listing has a map link; else a search
            onClick: () => openExternal(listing.mapUrl || (isAppleDevice()
                ? `https://maps.apple.com/?q=${mapsQuery}`
                : `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`)),
        },
        websiteUrl && { key: 'website', label: t('directory.actions.website'), icon: Globe, tint: 'website', onClick: () => openExternal(websiteUrl) },
        instagramUrl && { key: 'socials', label: t('lkd.detail.socials'), icon: AtSign, tint: 'socials', onClick: () => openExternal(instagramUrl) },
        user && {
            key: 'save', icon: isSaved ? BookmarkCheck : Bookmark, pressed: isSaved,
            label: isSaved ? t('directory.actions.saved') : t('directory.actions.save'), onClick: toggleSave,
        },
        { key: 'share', icon: linkCopied ? Check : Share, label: linkCopied ? t('directory.actions.copied') : t('directory.actions.share'), onClick: share },
    ].filter(Boolean);
    const details = [
        listing.hours && { key: 'hours', icon: Clock, title: listing.hours },
        languages.length > 0 && { key: 'languages', icon: Languages, title: languages.join(', '), meta: t('directory.languages') },
        !isFarm && listing.bestFor && { key: 'bestFor', icon: Target, title: listing.bestFor, meta: t('directory.bestFor') },
        !isFarm && listing.pricing && { key: 'pricing', icon: Tag, title: listing.pricing, meta: t('directory.pricing') },
        !isFarm && skills.length > 0 && { key: 'skills', icon: Tag, title: skills.join(', '), meta: t('directory.skillsLabel') },
        listing.btcAccepted && { key: 'btc', icon: Bitcoin, title: t('directory.btcAccepted') },
        ...practices.map((p) => ({ key: p, icon: PRACTICE_META[p].Icon, title: t(PRACTICE_META[p].tKey) })),
    ].filter(Boolean);

    // The "…" sheet: save and share, then what this member may do with it.
    const editPath = `${backPath}/${listing.id}/edit`;
    more.current = {
        tiles: [
            user && { id: 'save', label: isSaved ? t('directory.actions.saved') : t('directory.actions.save'), icon: isSaved ? BookmarkCheck : Bookmark, onClick: toggleSave },
            { id: 'share', label: t('directory.actions.share'), icon: Share, onClick: share },
        ].filter(Boolean),
        commands: [
            canEdit && { id: 'edit', label: t('lkd.detail.edit'), icon: Pencil, to: editPath },
            canAdminEdit && { id: 'adminEdit', label: t('directory.adminEditMenu'), icon: Pencil, to: editPath },
            canClaim && { id: 'claim', label: t('directory.ownership.claimMenu', { context: isFarm ? 'farm' : undefined }), icon: UserCheck, onClick: () => openOwnership('claim') },
            manages && isOwner && { id: 'offer', label: t('directory.ownership.offerMenu'), icon: ArrowRightLeft, onClick: () => openOwnership('offer') },
            canMove && { id: 'staff', label: t('directory.ownership.staffMenu'), icon: ArrowRightLeft, onClick: () => openOwnership('staff') },
            isAdmin && { id: 'official', label: listing.isOfficial ? t('directory.official.unmark') : t('directory.official.mark'), icon: BadgeCheck, onClick: toggleOfficial },
            manages && { id: 'delete', label: t('directory.deleteListing'), icon: Trash2, onClick: deleteListing },
            canModerate && { id: 'report', label: t('moderation.menu.reportListing'), icon: Flag, report: true,
                onClick: () => openReport({ type: 'listing', id: listing.id }, { name: listingMemberName, blockTarget: { userId: listingMemberId } }) },
            canModerate && { id: 'block', label: t('moderation.menu.blockMember'), icon: Ban, report: true,
                onClick: () => openBlock({ userId: listingMemberId }, { name: listingMemberName }) },
        ].filter(Boolean),
    };

    return (
        <div className="lk-page lkd-detail">
            {dialogs}
            {ownershipSheet && (
                <OwnershipSheet mode={ownershipSheet} listing={listing} user={user} isFarm={isFarm}
                    onClose={() => setOwnershipSheet(null)} onDone={ownershipChanged} />
            )}
            <ListingHero photo={heroPhoto} frame={listing.photo ? listing.coverFrame : ''} alt={listing.name} icon={isFarm ? Sprout : Store}
                onOpen={() => lightbox.open(getAssetUrl(heroPhoto))} />
            <PlaceHeader credit={credit} mark={isFarm ? Sprout : Store} title={listing.name} lede={lede} place={listing.location} placeIcon={MapPin}>
                {!isFarm && <OwnerBadge verified={!!listing.verifiedOwner} />}
            </PlaceHeader>
            {isPending && <p className="lkd-notice"><AlertCircle aria-hidden="true" /><span>{t('directory.pendingBanner')}</span></p>}
            {ownershipNotice && <p className="lkd-notice" role="status"><Check aria-hidden="true" /><span>{ownershipNotice}</span></p>}
            <OwnershipBanner listing={listing} user={user} isStaff={isStaff} isFarm={isFarm} onChanged={ownershipChanged} />

            <ListingIcons items={icons} label={t('lkd.detail.actions')} />

            {!isFarm && <TrustCard listing={listing} myVote={myReview?.vote}
                onVote={canReview ? (vote) => setReviewRequest((r) => ({ vote, n: (r?.n || 0) + 1 })) : undefined} />}

            {listing.about && <TranslatableText title={t('directory.about')} titleTag="h2" titleStyle={sectionTitleStyle}
                text={listing.about} className="lkd-about" />}
            {listing.comment && <p className="lkd-quote">{listing.comment}</p>}

            {gallery.length > 0 && <section className="lkd-gallery">
                <SectionHead title={t('directory.photosLabel')} />
                <PhotoMosaic photos={gallery} label={listing.name} onOpen={(i) => lightbox.open(galleryUrls[i], galleryUrls)} />
            </section>}

            <ListingTeam listing={listing} user={user} isAdmin={isAdmin} onChanged={() => fetchListing({ silent: true })} />

            {details.length > 0 && <>
                <SectionHead title={t('lkd.detail.details')} />
                <GroupBox>{details.map(({ key, ...row }) => <Row key={key} tone="sand" {...row} />)}</GroupBox>
            </>}
            <RecommendedBy listing={listing} titleStyle={sectionTitleStyle} />
            <ListingEvents listing={listing} titleStyle={sectionTitleStyle} />
            {albums.show && <AlbumsBlock albums={albums.albums} canManage={albums.canManage} listingId={listing.id} titleStyle={sectionTitleStyle} />}
            <ListingReviews listing={listing} user={user} onChanged={() => fetchListing({ silent: true })}
                openReport={openReport} titleStyle={sectionTitleStyle} request={reviewRequest} />

            {contactOpen && <BottomSheet title={t('luma.contact')} onClose={() => setContactOpen(false)}>
                <GroupBox>{contactRows.map(({ key, ...row }) => <Row key={key} {...row} />)}</GroupBox>
            </BottomSheet>}
            {emailOpen && <EmailSheet email={emailValue} onClose={() => setEmailOpen(false)} />}
        </div>
    );
};

export default ListingDetail;
