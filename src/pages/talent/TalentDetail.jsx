import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    MapPin, Globe, Mail, Briefcase, Tag, Languages, Bitcoin, Flag, Ban, Banknote, MessageCircle, Share, Check, User,
    Phone, Navigation, Bookmark, BookmarkCheck, Pencil, SearchX, CheckCircle, MinusCircle,
} from 'lucide-react';
import { discoveryApi, talentApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { getAssetUrl } from '../../utils/assets';
import { isPlaceholderName } from '../../utils/profileComplete';
import { openExternal } from '../../utils/openExternal';
import { publicUrl } from '../../utils/publicUrl';
import TranslatableText from '../../components/TranslatableText';
import ProofOfWork from '../../components/talent/ProofOfWork';
import { coverOf, pictureOf } from '../../components/talent/talentOptions';
import { useModerationDialogs } from '../../components/moderation/useModerationDialogs';
import EmailSheet from '../../components/EmailSheet';
import { useLightbox } from '../../context/LightboxContext';
import '../../components/moderation/Moderation.css';
import { isAppleDevice } from '../../utils/mapApps';
import { Btn, Empty, GroupBox, Row, SectionHead } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { usePageActions } from '../../design/chrome';
import { CreditPill, ListingHero, ListingIcons, PhotoMosaic, PlaceHeader, sectionTitleStyle } from '../directory/listingParts';

/**
 * A member's talent as the design study's listing page: the inset cover (or
 * their work's first photo) with "Offered by" and the member, what it is and
 * where, the ruled action icons (Contact, Location, Website, Save, Share),
 * About and Photos; then the work they take on and their proof of work.
 * Edit, profile, report and block are in the app bar's "…" sheet.
 */
const TalentDetail = () => {
    const { id } = useParams();
    const { t } = useTranslation();
    const { user } = useAuth();
    const lightbox = useLightbox();

    const [talent, setTalent] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    // Its member is one this member blocked.
    const [blockedMember, setBlockedMember] = useState(false);
    const [contactOpen,setContactOpen] = useState(false);
    const [emailOpen, setEmailOpen] = useState(false); // the Email button's Copy / Open sheet
    const [linkCopied, setLinkCopied] = useState(false);

    const fetchTalent = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            setTalent(await talentApi.get(id));
            setBlockedMember(false);
        } catch (err) {
            setTalent(null);
            setBlockedMember(err?.data?.reason === 'blocked');
            setError(err.message || 'Failed to load talent');
        } finally {
            setLoading(false);
        }
    }, [id]);

    useEffect(() => {
        fetchTalent();
    }, [fetchTalent]);

    // After a block the server hides the member's talent.
    const { openReport, openBlock, dialogs } = useModerationDialogs({ onBlocked: () => fetchTalent() });

    // Saved (the study's Save): a discovery mark, like a saved event.
    const [saved, setSaved] = useState(null);
    useEffect(() => {
        if (!user?.id) return undefined;
        let current = true;
        discoveryApi.state([{ kind: 'talent', id }])
            .then((r) => { if (current) setSaved(!!r?.items?.['talent:' + id]?.saved); })
            .catch(() => {});
        return () => { current = false; };
    }, [id, user?.id]);
    const toggleSave = async () => {
        const next = !saved;
        setSaved(next);
        try { await discoveryApi.mark('talent', id, 'saved', next); } catch { setSaved(!next); }
    };

    // The app bar's "…" (the study's Listing actions), set once the talent is here.
    const more = useRef(null);
    usePageActions(talent && !loading ? { title: t('lkd.detail.actions'), context: true, ...(more.current || {}) } : null);

    if (loading) return <div className="lk-page lkd-detail"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;

    if (error || !talent) {
        return (
            <div className="lk-page lkd-detail">
                {dialogs}
                <Empty icon={SearchX} title={blockedMember ? t('talent.blocked.title') : t('talent.notFound')}>
                    {blockedMember ? t('talent.blocked.body') : t('talent.notFoundDesc')}
                </Empty>
                {blockedMember && <Btn block variant="secondary" to="/settings/blocked">{t('moderation.blockedListing.manage')}</Btn>}
                <Btn block to="/talents">{t('talent.back')}</Btn>
            </div>
        );
    }

    const isOwn = !!user?.id && talent.userId === user.id;
    const member = talent.user || {};
    const name = isPlaceholderName(member.profile?.name) ? t('profileView.newMember') : member.profile.name;
    const avatar = member.profile?.avatar || '';
    const profilePath = isOwn ? '/profile' : `/builder/${member.nostrPubkey || member.id}`;
    const cover = coverOf(talent);
    const categoryLabel = talent.category ? t(`talent.categories.${talent.category}`) : '';
    const place = [talent.location, talent.remote && t('talent.remote')].filter(Boolean).join(' · ');
    const skills = (talent.skills || []).filter(Boolean);
    const languages = (talent.languages || []).filter(Boolean);
    const workTypes = (talent.workTypes || []).map((w) => t(`talent.workTypes.${w}`));
    const works = Array.isArray(talent.works) ? talent.works : [];

    // WhatsApp opens WhatsApp (wa.me wants digits only).
    const waDigits = (talent.whatsapp || '').replace(/\D/g, '');
    const share = async () => {
        const url = publicUrl(`/talents/${talent.id}`);
        try {
            if (navigator.share) {
                await navigator.share({ title: `${talent.title} · ${name}`, url });
                return;
            }
            await navigator.clipboard.writeText(url);
            setLinkCopied(true);
            setTimeout(() => setLinkCopied(false), 2000);
        } catch { /* cancelled */ }
    };
    const mapsQuery = encodeURIComponent(talent.location || '');
    const contactRows = [
        waDigits && { key: 'whatsapp', icon: MessageCircle, tone: 'leaf', title: 'WhatsApp', meta: talent.whatsapp, onClick: () => openExternal(`https://wa.me/${waDigits}`) },
        talent.email && { key: 'email', icon: Mail, tone: 'sky', title: t('luma.email'), meta: talent.email, onClick: () => { setContactOpen(false); setEmailOpen(true); } },
    ].filter(Boolean);
    const icons = [
        contactRows.length > 0 && { key: 'contact', label: t('luma.contact'), icon: Phone, tint: 'contact', onClick: () => setContactOpen(true) },
        talent.location && { key: 'location', label: t('lkd.detail.location'), icon: Navigation, tint: 'location',
            onClick: () => openExternal(isAppleDevice() ? `https://maps.apple.com/?q=${mapsQuery}` : `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`) },
        talent.website && { key: 'website', label: t('talent.actions.website'), icon: Globe, tint: 'website', onClick: () => openExternal(talent.website) },
        user && saved !== null && { key: 'save', label: t(saved ? 'directory.actions.saved' : 'directory.actions.save'), icon: saved ? BookmarkCheck : Bookmark, pressed: saved, onClick: toggleSave },
        { key: 'share', icon: linkCopied ? Check : Share, label: linkCopied ? t('talent.actions.copied') : t('talent.actions.share'), onClick: share },
    ].filter(Boolean);
    const pictures = works.flatMap((w) => (w.media || []).map(pictureOf)).filter(Boolean).filter((p) => p !== cover);
    const pictureUrls = pictures.map((p) => getAssetUrl(p));
    const details = [
        { key: 'available', icon: talent.available ? CheckCircle : MinusCircle, tone: talent.available ? 'leaf' : 'sand', title: talent.available ? t('talent.availableLong') : t('talent.busyLong') },
        workTypes.length > 0 && { key: 'workTypes', icon: Briefcase, title: workTypes.join(', '), meta: t('talent.openTo') },
        talent.rate && { key: 'rate', icon: Banknote, title: talent.rate, meta: t('talent.rate') },
        skills.length > 0 && { key: 'skills', icon: Tag, title: skills.join(', '), meta: t('talent.skills') },
        languages.length > 0 && { key: 'languages', icon: Languages, title: languages.join(', '), meta: t('talent.languages') },
        talent.btcAccepted && { key: 'btc', icon: Bitcoin, title: t('talent.btc') },
    ].filter(Boolean);

    more.current = {
        tiles: [
            user && saved !== null && { id: 'save', label: t(saved ? 'directory.actions.saved' : 'directory.actions.save'), icon: saved ? BookmarkCheck : Bookmark, onClick: toggleSave },
            { id: 'share', label: t('talent.actions.share'), icon: Share, onClick: share },
        ].filter(Boolean),
        commands: isOwn
            ? [{ id: 'edit', label: t('talent.edit'), icon: Pencil, to: `/talents/${talent.id}/edit` }]
            : [
                { id: 'profile', label: t('talent.actions.profile'), icon: User, to: profilePath },
                { id: 'report', label: t('moderation.menu.reportTalent'), icon: Flag, report: true,
                    onClick: () => openReport({ type: 'talent', id: talent.id }, { name, blockTarget: { userId: talent.userId } }) },
                { id: 'block', label: t('moderation.menu.blockMember'), icon: Ban, report: true, onClick: () => openBlock({ userId: talent.userId }, { name }) },
            ],
    };

    return (
        <div className="lk-page lkd-detail">
            {dialogs}
            <ListingHero photo={cover} frame={cover === talent.photo ? talent.coverFrame : ''} alt={talent.title} icon={Briefcase}
                onOpen={() => lightbox.open(getAssetUrl(cover))} />
            <PlaceHeader credit={<CreditPill role={t('lkd.detail.offeredBy')} person={{ profile: { name, avatar } }} to={profilePath} />}
                title={talent.title} lede={categoryLabel} place={place} placeIcon={MapPin} />
            <ListingIcons items={icons} label={t('talent.actions.label')} />

            {talent.about && <TranslatableText title={t('talent.about')} titleTag="h2" titleStyle={sectionTitleStyle} text={talent.about} className="lkd-about" />}
            {pictures.length > 0 && <section>
                <SectionHead title={t('lkd.form.photos')} />
                <PhotoMosaic photos={pictures} label={talent.title} onOpen={(i) => lightbox.open(pictureUrls[i], pictureUrls)} />
            </section>}

            <SectionHead title={t('lkd.detail.details')} />
            <GroupBox>{details.map(({ key, ...row }) => <Row key={key} tone={row.tone || 'sand'} {...row} />)}</GroupBox>

            <SectionHead title={t('talent.proofOfWork')} />
            {works.length > 0 ? <ProofOfWork works={works} />
                : isOwn ? <Empty icon={Briefcase} title={t('talent.noProofOwn')}><Link to={`/talents/${talent.id}/edit`} className="lk-textlink">{t('talent.form.addWork')}</Link></Empty>
                    : <p className="lkd-quiet">{t('talent.noProof')}</p>}

            {contactOpen && <BottomSheet title={t('luma.contact')} onClose={() => setContactOpen(false)}>
                <GroupBox>{contactRows.map(({ key, ...row }) => <Row key={key} {...row} />)}</GroupBox>
            </BottomSheet>}
            {emailOpen && <EmailSheet email={talent.email} onClose={() => setEmailOpen(false)} />}
        </div>
    );
};

export default TalentDetail;
