import { publicUrl } from '../../utils/publicUrl';
import { useModerationDialogs } from '../../components/moderation/useModerationDialogs';
import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    Globe, Bookmark, BookmarkCheck, Share, Flag, Phone, MapPin, Package, ExternalLink, MessageCircle, Mail, AtSign,
    Navigation, Pencil, Trash2, CheckCircle, RefreshCw, EyeOff, Ban, ShieldOff, SearchX, Zap,
} from 'lucide-react';
import { nostrService } from '../../services/nostrService';
import { marketplaceApi } from '../../services/api';
import { shopstrUrl, isBlocked } from '../../utils/nip99';
import { nostrSigner } from '../../services/nostrSigner';
import { useAuth } from '../../context/AuthContext';
import ZapButton from '../../components/ZapButton';
import {
    marketCategoryLabel,
    formatListingPrice,
    isSensitiveListing,
    priceHidden,
} from '../../components/marketplace/MarketListingCard';
import { openExternal } from '../../utils/openExternal';
import { ticketsOnly } from '../../utils/storeBuild';
import { useFeature } from '../../context/FeatureFlagsContext';
import { useBlocks, useMuted } from '../../hooks/useBlocks';
import { mute } from '../../services/muteStore';
import { useLightbox } from '../../context/LightboxContext';
import { Btn, Empty, GroupBox, Row, SectionHead, STROKE } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { usePageActions } from '../../design/chrome';
import { CreditPill, ListingHero, ListingIcons, PhotoMosaic, PlaceHeader } from '../directory/listingParts';

/**
 * Marketplace listing detail page, modeled on directory/ListingDetail.jsx:
 * hero photo (with content-warning blur), title + price, seller row, plain-text
 * description, buyer actions (Shopstr / DM / zap) and seller/admin controls.
 * The store apps have no Shopstr, zaps or bitcoin prices (utils/storeBuild.js).
 */
const MarketListingDetail = () => {
    const { naddr } = useParams();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const { user, isStaff } = useAuth();
    const store = ticketsOnly();
    const zapsOn = useFeature('zaps') && !store;
    const messagesOn = useFeature('messages');

    const lightbox = useLightbox();
    const [zapOpen, setZapOpen] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    // Report and Block, as on every listing. A seller who isn't a BIES member
    // can't be blocked on the server: they're muted on this device instead.
    // Either way their listings are hidden here and in the Marketplace.
    const blocks = useBlocks();
    const muted = useMuted();
    const { openReport, openBlock, dialogs } = useModerationDialogs({
        onBlocked: () => navigate('/market'),
        onNotMember: (target) => mute(user?.id, target.pubkey),
    });
    const [contactsOpen,setContactsOpen]=useState(false);
    const [saved,setSaved]=useState(false);
    const [pendingSave,setPendingSave]=useState(false);
    useEffect(()=>{
        let current=true;
        if(user && naddr) marketplaceApi.saved(naddr).then(r=>{if(current)setSaved(r.saved);}).catch(()=>{});
        return ()=>{current=false;};
    },[user?.id,naddr]);
    const [listing, setListing] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [activeImage, setActiveImage] = useState(0);
    const [revealed, setRevealed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState('');

    useEffect(() => {
        let cancelled = false;
        (async () => {
            setLoading(true);
            setError(null);
            setActiveImage(0);
            setRevealed(false);
            try {
                const [result, blRes] = await Promise.all([
                    nostrService.fetchMarketplaceListing(naddr),
                    // Moderation blocklist applies on the detail page too, not
                    // just the browse grid (deep links via naddr).
                    marketplaceApi.blocklist().catch(() => null),
                ]);
                const bl = blRes?.data || blRes;
                if (result && bl && isBlocked(result, bl)) {
                    if (!cancelled) setListing(null);
                    return;
                }
                // Single-listing fetch doesn't attach seller info — enrich from kind:0
                if (result && !result.sellerName) {
                    try {
                        const profiles = await nostrService.getProfiles([result.pubkey]);
                        const profile = profiles?.get?.(result.pubkey);
                        result.sellerName = profile?.display_name || profile?.name || '';
                        result.sellerAvatar = profile?.picture || '';
                    } catch { /* non-blocking */ }
                }
                if (!cancelled) setListing(result || null);
            } catch (err) {
                if (!cancelled) setError(err.message || 'Failed to load listing');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [naddr]);

    // The app bar's "…" (the study's Listing actions), set once it's here.
    const more = useRef(null);
    const sellerBlocked = !!listing && (blocks.pubkeys.has(listing.pubkey) || muted.has(listing.pubkey));
    usePageActions(listing && !loading && !sellerBlocked ? { title: t('lkd.detail.actions'), context: true, ...(more.current || {}) } : null);

    if (loading) return <div className="lk-page lkd-detail"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;

    // The block sheet stays open over the page until it's closed.
    if (error || !listing || (sellerBlocked && !dialogs)) {
        return (
            <div className="lk-page lkd-detail">
                <Empty icon={SearchX} title={t('marketplace.loadError')} />
                <Btn block to="/market">{t('marketplace.title')}</Btn>
            </div>
        );
    }

    const myPubkey = user?.nostrPubkey || '';
    const isSeller = !!myPubkey && myPubkey === listing.pubkey;
    const isSold = listing.status === 'sold';
    const sensitive = isSensitiveListing(listing);
    const blurImages = sensitive && !revealed;
    const images = Array.isArray(listing.images) ? listing.images.filter(Boolean) : [];
    // A price in bitcoin, in the store apps: ask the seller.
    const priceLabel = formatListingPrice(listing.price) || (priceHidden(listing.price) ? t('lkd.market.priceOnRequest') : '');
    const publishedTs = Number(listing.publishedAt || listing.createdAt) || 0;
    const publishedDate = publishedTs ? new Date(publishedTs * 1000).toLocaleDateString() : '';

    // Republish with the status flipped — reuses dTag + publishedAt so the
    // addressable event (30402:<pubkey>:<d>) replaces the old version.
    const handleToggleSold = async () => {
        setBusy(true);
        setActionError('');
        try {
            const payload = {
                dTag: listing.dTag,
                title: listing.title,
                summary: listing.summary,
                description: listing.content,
                price: listing.price,
                images,
                location: listing.location, contact: listing.contact,
                categories: listing.categories,
                publishedAt: listing.publishedAt,
                status: isSold ? 'active' : 'sold',
            };
            if (nostrSigner.signsOnDevice) {
                await nostrService.publishMarketplaceListing(payload);
            } else {
                await marketplaceApi.publish(payload);
            }
            setListing((prev) => ({ ...prev, status: payload.status }));
        } catch (err) {
            setActionError(err.message || 'Failed to update listing');
        } finally {
            setBusy(false);
        }
    };

    const handleDelete = async () => {
            setBusy(true);
        setActionError('');
        try {
            if (nostrSigner.signsOnDevice) {
                await nostrService.deleteMarketplaceListing(listing.id, listing.dTag);
            } else {
                await marketplaceApi.remove({ eventId: listing.id, dTag: listing.dTag });
            }
            navigate('/market');
        } catch (err) {
            setActionError(err.message || 'Failed to delete listing');
            setBusy(false);
        }
    };

    const handleAdminBlock = async (type, value) => {
        setBusy(true);
        setActionError('');
        try {
            await marketplaceApi.block({ type, value });
            navigate('/market');
        } catch (err) {
            setActionError(err.message || 'Failed to block');
            setBusy(false);
        }
    };

    const contact = listing.contact || {};
    const contactRows = [
        contact.phone && { key: 'phone', icon: Phone, tone: 'fig', title: t('lkd.detail.call'), meta: contact.phone, href: 'tel:' + contact.phone.replace(/[^+0-9]/g, '') },
        contact.whatsapp && { key: 'whatsapp', icon: MessageCircle, tone: 'leaf', title: 'WhatsApp', meta: contact.whatsapp, onClick: () => openExternal('https://wa.me/' + contact.whatsapp.replace(/\D/g, '')) },
        contact.email && { key: 'email', icon: Mail, tone: 'sky', title: t('luma.email'), meta: contact.email, href: 'mailto:' + encodeURIComponent(contact.email) },
        messagesOn && !isSeller && { key: 'message', icon: MessageCircle, tone: 'sky', title: t('marketplace.messageSeller'), onClick: () => navigate('/messages', { state: { pubkey: listing.pubkey } }) },
    ].filter(Boolean);
    const website = /^https?:\/\//i.test(contact.website || '') ? contact.website : '';
    const social = /^https?:\/\//i.test(contact.social || '') ? contact.social : '';
    const toggleSave = async () => {
        setPendingSave(true);
        try { await marketplaceApi.bookmark(naddr, !saved); setSaved(!saved); } catch (e) { setActionError(e.message); } finally { setPendingSave(false); }
    };
    const share = async () => {
        const url = publicUrl('/market/' + encodeURIComponent(naddr));
        try { if (navigator.share) await navigator.share({ title: listing.title, url }); else await navigator.clipboard.writeText(url); } catch (e) { if (e.name !== 'AbortError') setActionError(e.message); }
    };
    const icons = [
        contactRows.length > 0 && { key: 'contact', label: t('luma.contact'), icon: Phone, tint: 'contact', onClick: () => setContactsOpen(true) },
        listing.location && { key: 'location', label: t('lkd.detail.location'), icon: Navigation, tint: 'location', href: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(listing.location) },
        website && { key: 'website', label: t('directory.actions.website'), icon: Globe, tint: 'website', onClick: () => openExternal(website) },
        social && { key: 'socials', label: t('lkd.detail.socials'), icon: AtSign, tint: 'socials', onClick: () => openExternal(social) },
        user && { key: 'save', label: saved ? t('directory.actions.saved') : t('directory.actions.save'), icon: saved ? BookmarkCheck : Bookmark, pressed: saved, onClick: pendingSave ? undefined : toggleSave },
        { key: 'share', label: t('directory.actions.share'), icon: Share, onClick: share },
    ].filter(Boolean);
    const sellerName = listing.sellerName || `${(listing.pubkey || '').slice(0, 12)}…`;
    const category = (listing.categories || [])[0];
    const lede = [priceLabel, category && marketCategoryLabel(t, category), listing.quantity].filter(Boolean).join(' · ');
    const gallery = images.slice(1);
    more.current = {
        tiles: [
            user && { id: 'save', label: saved ? t('directory.actions.saved') : t('directory.actions.save'), icon: saved ? BookmarkCheck : Bookmark, onClick: toggleSave },
            { id: 'share', label: t('directory.actions.share'), icon: Share, onClick: share },
        ].filter(Boolean),
        commands: [
            isSeller && { id: 'edit', label: t('lkd.market.edit'), icon: Pencil, to: `/market/${listing.naddr}/edit` },
            isSeller && { id: 'sold', label: isSold ? t('marketplace.reactivate') : t('marketplace.markSold'), icon: isSold ? RefreshCw : CheckCircle, onClick: handleToggleSold },
            isSeller && { id: 'delete', label: t('marketplace.delete'), icon: Trash2, onClick: () => setConfirmDelete(true) },
            !store && { id: 'shopstr', label: t('marketplace.viewOnShopstr'), icon: ExternalLink, onClick: () => openExternal(shopstrUrl(listing.naddr)) },
            zapsOn && !isSeller && { id: 'zap', label: t('marketplace.zapSeller'), icon: Zap, onClick: () => setZapOpen(true) },
            isStaff && !isSeller && { id: 'hide', label: t('marketplace.adminHide'), icon: ShieldOff, onClick: () => handleAdminBlock('address', `30402:${listing.pubkey}:${listing.dTag}`) },
            isStaff && !isSeller && { id: 'blockSeller', label: t('marketplace.adminBlockSeller'), icon: Ban, onClick: () => handleAdminBlock('pubkey', listing.pubkey) },
            !isSeller && listing.event && { id: 'report', label: t('moderation.menu.reportListing'), icon: Flag, report: true,
                onClick: () => openReport({ type: 'marketplace', id: listing.id, event: listing.event }, { name: sellerName, blockTarget: { pubkey: listing.pubkey } }) },
            user && !isSeller && { id: 'block', label: t('moderation.menu.blockMember'), icon: Ban, report: true,
                onClick: () => openBlock({ pubkey: listing.pubkey }, { name: sellerName }) },
        ].filter(Boolean),
    };

    return (
        <div className="lk-page lkd-detail">
            {dialogs}
            <div className={'lkd-market-hero' + (blurImages ? ' lkd-blur' : '')}>
                <ListingHero photo={images[0]} alt={listing.title || ''} icon={Package} />
                {blurImages && images.length > 0 && <button type="button" className="lkd-reveal" onClick={() => setRevealed(true)}>
                    <EyeOff strokeWidth={STROKE} aria-hidden="true" />{t('marketplace.contentWarning')} · {t('marketplace.revealImage')}</button>}
            </div>
            <PlaceHeader credit={<CreditPill role={t('lkd.detail.seller')} person={{ profile: { name: sellerName, avatar: listing.sellerAvatar } }} to={'/builder/' + listing.pubkey} />}
                title={listing.title} lede={lede} place={listing.location} placeIcon={MapPin}>
                {isSold && <p className="lkd-status lkd-closed"><CheckCircle strokeWidth={STROKE} aria-hidden="true" />{t('marketplace.sold')}</p>}
            </PlaceHeader>
            {actionError && <p className="lkd-form-error" role="alert">{actionError}</p>}
            {busy && <p className="lk-status" role="status">{t('lkd.form.saving')}</p>}
            <ListingIcons items={icons} label={t('lkd.detail.actions')} />

            {listing.content && <>
                <SectionHead title={t('directory.about')} />
                {/* Plain text only, never rendered as HTML */}
                <p className="lkd-about">{listing.content}</p>
            </>}
            {gallery.length > 0 && !blurImages && <section>
                <SectionHead title={t('lkd.form.photos')} />
                <PhotoMosaic photos={gallery} label={listing.title} onOpen={(i) => lightbox.open(gallery[i], gallery)} />
            </section>}

            {contactsOpen && <BottomSheet title={t('luma.contact')} onClose={() => setContactsOpen(false)}>
                <GroupBox>{contactRows.map(({ key, ...row }) => <Row key={key} {...row} />)}</GroupBox>
            </BottomSheet>}
            {zapOpen && zapsOn && <BottomSheet title={t('marketplace.zapSeller')} onClose={() => setZapOpen(false)}>
                <ZapButton recipients={[{ pubkey: listing.pubkey, name: listing.sellerName || 'Seller', avatar: listing.sellerAvatar || '' }]}
                    eventId={listing.id} label={t('marketplace.zapSeller')} />
            </BottomSheet>}
            {confirmDelete && <BottomSheet title={t('marketplace.delete')} onClose={() => setConfirmDelete(false)}>
                <p className="lkd-sheet-text">{t('marketplace.deleteConfirm')}</p>
                <Btn variant="danger" block icon={Trash2} onClick={() => { setConfirmDelete(false); handleDelete(); }} disabled={busy}>{t('marketplace.delete')}</Btn>
                <Btn variant="secondary" block onClick={() => setConfirmDelete(false)}>{t('common.cancel', 'Cancel')}</Btn>
            </BottomSheet>}
        </div>
    );
};

export default MarketListingDetail;
