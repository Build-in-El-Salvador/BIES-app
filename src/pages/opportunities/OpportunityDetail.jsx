import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    MapPin, Globe, Mail, Tag, Bitcoin, Flag, Ban, Banknote, MessageCircle, Share, Check, User, Clock, Bookmark,
    BookmarkCheck, TrendingUp, Layers, CircleDollarSign, Briefcase, Users, Award, ShieldAlert, Lock, RotateCcw, Laptop,
    Phone, Navigation, Pencil, SearchX, Lightbulb,
} from 'lucide-react';
import { projectsApi, watchlistApi } from '../../services/api';
import { cachedDetail, fetchDetail, forgetDetail, rememberDetail } from '../../utils/detailCache';
import { opportunityPage } from '../../utils/detailPages';
import { useAuth } from '../../context/AuthContext';
import { useLightbox } from '../../context/LightboxContext';
import { getAssetUrl } from '../../utils/assets';
import { isPlaceholderName } from '../../utils/profileComplete';
import { openExternal } from '../../utils/openExternal';
import { publicUrl } from '../../utils/publicUrl';
import TranslatableText from '../../components/TranslatableText';
import { useModerationDialogs } from '../../components/moderation/useModerationDialogs';
import EmailSheet from '../../components/EmailSheet';
import DeckPanel from '../../components/opportunities/DeckPanel';
import { daysLeft, formatDay, fullDollars, hasField, industryOf, isKindHidden, isOpen, isTypeShown, plainText } from '../../components/opportunities/opportunityOptions';
import { opportunityFrames } from '../../utils/coverFrame';
import { isNativePlatform } from '../../utils/platform';
import '../../components/moderation/Moderation.css';
import { isAppleDevice } from '../../utils/mapApps';
import { Btn, Empty, GroupBox, Row, SectionHead, STROKE } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { usePageActions } from '../../design/chrome';
import { CreditPill, ListingHero, ListingIcons, PhotoMosaic, PlaceHeader, sectionTitleStyle } from '../directory/listingParts';


/**
 * One opportunity, laid out like a talent's or a business's page: its cover
 * (or its type's colours), what it is and who posted it, whether it's open,
 * then Apply or Website / WhatsApp / Email / Profile / Save / Share, the
 * facts its type has (a raise's size and stage, a business's price, a job's
 * pay and hours), what it says, an investment's pitch deck, its other
 * photos, and a reminder that BIES doesn't check opportunities. Its member
 * edits it and closes it here once it's taken.
 */
const OpportunityDetail = () => {
    const { id } = useParams();
    const location = useLocation();
    const { t, i18n } = useTranslation();
    const { user } = useAuth();
    const lightbox = useLightbox();

    // Opened before (detailCache), or tapped in a list (the card's copy): drawn
    // from the first frame, no loader, then fetched again in place.
    const shownAtOnce = () => cachedDetail(opportunityPage(id)[0])
        || (location.state?.preview?.id === id ? location.state.preview : null);
    const [opportunity, setOpportunity] = useState(shownAtOnce);
    const [loading, setLoading] = useState(() => !shownAtOnce());
    const [error, setError] = useState(null);
    const [blockedMember, setBlockedMember] = useState(false);
    const [contactOpen,setContactOpen] = useState(false);
    const [emailOpen, setEmailOpen] = useState(false); // the Email button's Copy / Open sheet
    const [linkCopied, setLinkCopied] = useState(false);
    const [saved, setSaved] = useState(() => !!shownAtOnce()?.saved);
    const [closing, setClosing] = useState(false);
    const [problem, setProblem] = useState('');

    // silent: fetched again behind what's shown; only its being gone (or
    // blocked, or a type the app leaves out) replaces it.
    const fetchOpportunity = useCallback(async ({ silent = false } = {}) => {
        const [key, load] = opportunityPage(id);
        if (!silent) {
            setLoading(true);
            setError(null);
        }
        try {
            const result = await fetchDetail(key, load);
            // A type the phone app leaves out (an investment): not found here.
            if (!isTypeShown(result?.type, isNativePlatform())) {
                const gone = new Error('Not found');
                gone.status = 404;
                throw gone;
            }
            setOpportunity(result);
            setSaved(!!result?.saved);
            setBlockedMember(false);
        } catch (err) {
            const gone = err?.status === 404 || err?.data?.reason === 'blocked';
            if (gone) forgetDetail(key);
            if (!silent || gone) {
                setOpportunity(null);
                setBlockedMember(err?.data?.reason === 'blocked');
                setError(err.message || 'Failed to load opportunity');
            }
        } finally {
            if (!silent) setLoading(false);
        }
    }, [id]);

    useEffect(() => {
        const shown = shownAtOnce();
        if (!shown) {
            fetchOpportunity();
            return;
        }
        setOpportunity(shown);
        setSaved(!!shown.saved);
        setError(null);
        setLoading(false);
        fetchOpportunity({ silent: true });
    }, [fetchOpportunity, location.state]);

    // The copy kept for next time is what's shown (after Save or Close too).
    useEffect(() => {
        if (opportunity?.id === id) rememberDetail(opportunityPage(id)[0], { ...opportunity, saved });
    }, [opportunity, saved, id]);

    // After a block the server hides the member's opportunities.
    const { openReport, openBlock, dialogs } = useModerationDialogs({ onBlocked: () => fetchOpportunity() });

    // The app bar's "…" (the study's Listing actions), set once it's here.
    const more = useRef(null);
    usePageActions(opportunity && !loading ? { title: t('lkd.detail.actions'), context: true, ...(more.current || {}) } : null);

    if (loading) return <div className="lk-page lkd-detail"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;

    if (error || !opportunity) {
        return (
            <div className="lk-page lkd-detail">
                {dialogs}
                <Empty icon={SearchX} title={blockedMember ? t('opportunities.blocked.title') : t('opportunities.notFound')}>
                    {blockedMember ? t('opportunities.blocked.body') : t('opportunities.notFoundDesc')}
                </Empty>
                {blockedMember && <Btn block variant="secondary" to="/settings/blocked">{t('moderation.blockedListing.manage')}</Btn>}
                <Btn block to="/opportunities">{t('opportunities.back')}</Btn>
            </div>
        );
    }

    const o = opportunity;
    const isOwn = !!user?.id && o.ownerId === user.id;
    const owner = o.owner || {};
    const name = isPlaceholderName(owner.profile?.name) ? t('profileView.newMember') : owner.profile.name;
    const avatar = owner.profile?.avatar || '';
    const profilePath = isOwn ? '/profile' : `/builder/${owner.nostrPubkey || owner.id}`;
    const photos = (Array.isArray(o.photos) && o.photos.length ? o.photos : [o.thumbnail]).filter(Boolean);
    const cover = photos[0] || '';
    const open = isOpen(o);
    const days = daysLeft(o);
    const locale = i18n.language?.split('-')[0];
    const industry = industryOf(o.category);
    const place = [o.location, o.remote && t('opportunities.remote')].filter(Boolean).join(' · ');
    const description = plainText(o.description);

    const status = !open ? (o.closedAt ? t('opportunities.closedLong') : t('opportunities.closedOn', { day: formatDay(o.closesOn, locale) }))
        : days === 0 ? t('opportunities.closesToday')
            : days !== null ? t('opportunities.openUntil', { day: formatDay(o.closesOn, locale) })
                : t('opportunities.openLong');

    // The facts its type has, as rows: [icon, label, value]. A project shows no
    // amounts, even an older one that had a raise.
    // Not one the phone app leaves out ("Looking for investors").
    const kindLabel = o.kind && !isKindHidden(o.type, o.kind, isNativePlatform()) ? t(`opportunities.kinds.${o.type}.${o.kind}`, { defaultValue: '' }) : '';
    const facts = [];
    if (o.type === 'investment') {
        if (kindLabel) facts.push([Users, t('opportunities.facts.lookingFor'), kindLabel]);
        if (o.stage) facts.push([Layers, t('opportunities.stage'), t(`opportunities.stages.${o.stage}`)]);
    } else if (o.type === 'business-for-sale') {
        facts.push([CircleDollarSign, t('opportunities.facts.asking'), o.price ? fullDollars(o.price) : t('opportunities.card.priceOnRequest')]);
        if (o.revenue) facts.push([TrendingUp, t('opportunities.facts.revenue'), fullDollars(o.revenue)]);
    } else if (o.type === 'job') {
        if (kindLabel) facts.push([Briefcase, t('opportunities.facts.jobType'), kindLabel]);
        if (o.pay) facts.push([Banknote, t('opportunities.facts.pay'), o.pay]);
    } else if (o.type === 'partnership') {
        if (kindLabel) facts.push([Users, t('opportunities.facts.lookingFor'), kindLabel]);
    } else if (o.type === 'program') {
        if (kindLabel) facts.push([Award, t('opportunities.facts.programKind'), kindLabel]);
        if (o.price) facts.push([CircleDollarSign, t('opportunities.facts.upTo'), fullDollars(o.price)]);
    }
    if (industry && industry !== 'OTHER') facts.push([Tag, t('opportunities.industry'), t(`opportunities.industries.${industry}`)]);
    if (o.remote) facts.push([Laptop, t('opportunities.facts.where'), t('opportunities.remoteLong')]);

    // WhatsApp opens WhatsApp (wa.me wants digits only).
    const waDigits = (o.whatsapp || '').replace(/\D/g, '');
    const share = async () => {
        const url = publicUrl(`/opportunities/${o.id}`);
        try {
            if (navigator.share) {
                await navigator.share({ title: o.title, url });
                return;
            }
            await navigator.clipboard.writeText(url);
            setLinkCopied(true);
            setTimeout(() => setLinkCopied(false), 2000);
        } catch { /* cancelled */ }
    };
    const toggleSave = async () => {
        const next = !saved;
        setSaved(next);
        try {
            if (next) await watchlistApi.add(o.id);
            else await watchlistApi.remove(o.id);
        } catch (err) {
            // Already saved counts as saved.
            if (!(next && err?.status === 409)) setSaved(!next);
        }
    };
    const applies = o.type === 'job' || o.type === 'program';
    const mapsQuery = encodeURIComponent(o.location || '');
    const contactRows = [
        waDigits && { key: 'whatsapp', icon: MessageCircle, tone: 'leaf', title: 'WhatsApp', meta: o.whatsapp, onClick: () => openExternal(`https://wa.me/${waDigits}`) },
        o.email && { key: 'email', icon: Mail, tone: 'sky', title: t('luma.email'), meta: o.email, onClick: () => { setContactOpen(false); setEmailOpen(true); } },
    ].filter(Boolean);
    // The study's ruled icons: only what this one has.
    const icons = [
        contactRows.length > 0 && { key: 'contact', label: t('luma.contact'), icon: Phone, tint: 'contact', onClick: () => setContactOpen(true) },
        o.location && { key: 'location', label: t('lkd.detail.location'), icon: Navigation, tint: 'location',
            onClick: () => openExternal(isAppleDevice() ? `https://maps.apple.com/?q=${mapsQuery}` : `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`) },
        o.websiteUrl && { key: 'website', icon: Globe, tint: 'website', label: applies ? t('opportunities.actions.apply') : t('opportunities.actions.website'), onClick: () => openExternal(o.websiteUrl) },
        !isOwn && { key: 'save', icon: saved ? BookmarkCheck : Bookmark, label: saved ? t('opportunities.actions.saved') : t('opportunities.actions.save'), onClick: toggleSave, pressed: saved },
        { key: 'share', icon: linkCopied ? Check : Share, label: linkCopied ? t('opportunities.actions.copied') : t('opportunities.actions.share'), onClick: share },
    ].filter(Boolean);

    const setClosed = async (closed) => {
        setClosing(true);
        setProblem('');
        try {
            setOpportunity({ ...(await projectsApi.update(o.id, { closed })), saved, deckAccess: o.deckAccess });
        } catch (err) {
            setProblem(err?.data?.reason === 'too_many' ? t('opportunities.form.tooMany', { max: err.data.max }) : err.message || t('opportunities.form.saveFailed'));
        } finally {
            setClosing(false);
        }
    };

    const typeLabel = t(`opportunities.types.${o.type || 'investment'}`, { defaultValue: '' });
    const gallery = photos.filter((p) => p !== cover);
    const galleryUrls = gallery.map((p) => getAssetUrl(p));
    more.current = {
        tiles: [
            !isOwn && { id: 'save', label: saved ? t('opportunities.actions.saved') : t('opportunities.actions.save'), icon: saved ? BookmarkCheck : Bookmark, onClick: toggleSave },
            { id: 'share', label: t('opportunities.actions.share'), icon: Share, onClick: share },
        ].filter(Boolean),
        commands: isOwn
            ? [
                { id: 'edit', label: t('opportunities.edit'), icon: Pencil, to: `/opportunities/${o.id}/edit` },
                { id: 'close', label: open ? t('opportunities.close') : t('opportunities.reopen'), icon: open ? Lock : RotateCcw, onClick: () => setClosed(open) },
            ]
            : [
                { id: 'profile', label: t('opportunities.actions.profile'), icon: User, to: profilePath },
                { id: 'report', label: t('moderation.menu.reportOpportunity', { defaultValue: t('moderation.menu.reportListing') }), icon: Flag, report: true,
                    onClick: () => openReport({ type: 'opportunity', id: o.id }, { name, blockTarget: { userId: o.ownerId } }) },
                { id: 'block', label: t('moderation.menu.blockMember'), icon: Ban, report: true, onClick: () => openBlock({ userId: o.ownerId }, { name }) },
            ],
    };

    return (
        <div className="lk-page lkd-detail">
            {dialogs}
            <ListingHero photo={cover} frame={opportunityFrames(o, cover).banner} alt={o.title} icon={Lightbulb} onOpen={() => lightbox.open(getAssetUrl(cover), photos.map(getAssetUrl))} />
            <PlaceHeader credit={<CreditPill role={t('lkd.detail.postedBy')} person={{ profile: { name, avatar } }} to={profilePath} />}
                title={o.title} lede={typeLabel} place={place} placeIcon={MapPin}>
                <p className={'lkd-status' + (open ? (days !== null && days <= 7 ? ' lkd-soon' : '') : ' lkd-closed')}><Clock strokeWidth={STROKE} aria-hidden="true" />{status}</p>
            </PlaceHeader>
            <ListingIcons items={icons} label={t('opportunities.actions.label')} />

            {isOwn && <div className="lkd-notice">
                <span>{open ? t('opportunities.ownOpen') : t('opportunities.ownClosed')}</span>
            </div>}
            {problem && <p className="lkd-form-error" role="alert">{problem}</p>}
            {closing && <p className="lk-status" role="status">{t('lkd.form.saving')}</p>}

            {description && <TranslatableText title={o.type === 'bounty' ? t('lkd.opportunity.problem') : t('opportunities.about')} titleTag="h2"
                titleStyle={sectionTitleStyle} text={description} className="lkd-about" />}
            {o.type === 'investment' && o.hasDeck && o.deckAccess && !isNativePlatform() && <DeckPanel opportunity={o} ownerName={name} />}
            {gallery.length > 0 && <section>
                <SectionHead title={t('opportunities.photos')} />
                <PhotoMosaic photos={gallery} label={o.title} onOpen={(i) => lightbox.open(galleryUrls[i], galleryUrls)} />
            </section>}

            {(facts.length > 0 || (o.btcAccepted && hasField(o.type, 'btcAccepted'))) && <>
                <SectionHead title={t(`opportunities.factsTitle.${o.type}`, { defaultValue: t('opportunities.factsTitle.default') })} />
                <GroupBox>
                    {facts.map(([Icon, label, value]) => <Row key={label} icon={Icon} tone="sand" title={value} meta={label} />)}
                    {o.btcAccepted && hasField(o.type, 'btcAccepted') && <Row icon={Bitcoin} tone="gold"
                        title={t(`opportunities.btc.${o.type}`, { defaultValue: t('opportunities.btc.default') })} />}
                </GroupBox>
            </>}

            <p className="lkd-notice"><ShieldAlert aria-hidden="true" /><span>{t(`opportunities.safety.${o.type}`, { defaultValue: t('opportunities.safety.default') })}</span></p>

            {contactOpen && <BottomSheet title={t('luma.contact')} onClose={() => setContactOpen(false)}>
                <GroupBox>{contactRows.map(({ key, ...row }) => <Row key={key} {...row} />)}</GroupBox>
            </BottomSheet>}
            {emailOpen && <EmailSheet email={o.email} subject={o.title} onClose={() => setEmailOpen(false)} />}
        </div>
    );
};

export default OpportunityDetail;
