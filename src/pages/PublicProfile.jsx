import { useState, useEffect, useRef } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Loader2, Copy, Check, UserPlus, UserCheck, Zap, MessageSquare, Flag, Ban, Edit } from 'lucide-react';
import Avatar from '../components/Avatar';
import { nip19 } from 'nostr-tools';
import { profilesApi } from '../services/api';
import { cachedDetail, fetchDetail, forgetDetail, rememberDetail } from '../utils/detailCache';
import { profilePage } from '../utils/detailPages';
import { useAuth } from '../context/AuthContext';
import { useFeature } from '../context/FeatureFlagsContext';
import { copyText } from '../utils/clipboard';
import { nostrService } from '../services/nostrService';
import ZapModal from '../components/ZapModal';
import { usePageActions } from '../design/chrome';
import { Btn } from '../design/kit';
import TranslatableText from '../components/TranslatableText';
import ProfileView from '../components/profile/ProfileView';
import { useModerationDialogs } from '../components/moderation/useModerationDialogs';
import { unblock } from '../services/blockStore';
import '../components/moderation/Moderation.css';
import { isNativePlatform } from '../utils/platform';
import InitialAvatar from '../components/InitialAvatar';

const PublicProfile = ({ type }) => {
    const { id } = useParams();
    const { t } = useTranslation();
    const { user: currentUser } = useAuth();
    const location = useLocation();
    // Opened before this session (detailCache), or tapped in Members (the
    // card's name, photo and lines, marked isPreview until the page arrives):
    // drawn from the first frame, then fetched in place.
    const preview = () => (location.state?.preview?.id === id ? { ...location.state.preview, isPreview: true } : null);
    const shownAtOnce = () => cachedDetail(profilePage(id)[0]) || preview();
    const [profile, setProfile] = useState(shownAtOnce);
    const [loading, setLoading] = useState(() => !shownAtOnce());
    const [error, setError] = useState('');
    const [zapping, setZapping] = useState(false);
    const pageMore = useRef({ commands: [] });
    const [copyResult, setCopyResult] = useState('');
    useEffect(() => {
        if (copyResult !== 'copied') return;
        const timer = setTimeout(() => setCopyResult(''), 2000);
        return () => clearTimeout(timer);
    }, [copyResult]);
    const [isFollowing, setIsFollowing] = useState(() => !!shownAtOnce()?.followedByMe);
    const [followLoading, setFollowLoading] = useState(false);
    const [nostrProfile, setNostrProfile] = useState(null);
    const [lnAddrCopied, setLnAddrCopied] = useState(false);
    const [bolt12Copied, setBolt12Copied] = useState(false);
    const messagesEnabled = useFeature('messages');
    // Prices in sats go with zaps; Lightning and Bolt12 addresses show on the
    // website only (not in the store app).
    const zapsEnabled = useFeature('zaps');
    const showLightning = !isNativePlatform();
    // Bumped after a block or unblock: the server then answers differently.
    const [reloadKey, setReloadKey] = useState(0);
    const [unblocking, setUnblocking] = useState(false);
    const { openReport, openBlock, dialogs } = useModerationDialogs({
        // Blocking ends any follow between them.
        onBlocked: () => { setIsFollowing(false); setReloadKey((k) => k + 1); },
    });
    // The app bar's "…": copy their npub, zap, report, block (set below, read when it opens).
    usePageActions({ title: t('lke.profile.actions'), tiles: [], get commands() { return pageMore.current.commands; } });

    useEffect(() => {
        const [key, load] = profilePage(id);
        // After a block or unblock the server answers differently: not the copy kept.
        if (reloadKey) forgetDetail(key);
        const shown = cachedDetail(key) || preview();
        let current = true;
        const fetchProfile = async () => {
            if (shown) {
                setProfile(shown);
                setIsFollowing(!!shown.followedByMe);
                setError('');
                setLoading(false);
            } else {
                setLoading(true);
            }
            try {
                const data = await fetchDetail(key, load);
                if (!current) return;
                setProfile(data);
                if (typeof data?.followedByMe === 'boolean') setIsFollowing(data.followedByMe);
                setError('');
            } catch (err) {
                if (!current) return;
                forgetDetail(key);
                if (currentUser && id === currentUser.id) {
                    // Create an empty placeholder profile so they can see the "Edit Profile" button
                    setProfile({
                        id: 'new',
                        userId: currentUser.id,
                        user: {
                            id: currentUser.id,
                            role: currentUser.role,
                            name: currentUser.name || '',
                            email: currentUser.email || ''
                        },
                        name: currentUser.name || 'New User',
                        role: currentUser.role || (type === 'investor' ? 'INVESTOR' : 'BUILDER'),
                        bio: '',
                        location: '',
                        company: '',
                        avatar: '',
                        banner: '',
                        skills: [],
                        interests: [],
                        investmentThesis: ''
                    });
                    setError('');
                } else {
                    setError('Profile not found');
                }
            } finally {
                if (current) setLoading(false);
            }
        };
        fetchProfile();
        return () => { current = false; };
    }, [id, currentUser, type, reloadKey]);

    // The copy kept for next time follows what's shown (Follow, Unfollow).
    useEffect(() => {
        const [key] = profilePage(id);
        if (profile && profile.id !== 'new' && cachedDetail(key)) rememberDetail(key, { ...profile, followedByMe: isFollowing });
    }, [profile, isFollowing, id]);

    // The URL :id can be a profileId or userId — the follow API needs the userId
    const targetUserId = profile?.user?.id || profile?.userId;

    // Whether the current user follows them: the profile says (followedByMe);
    // a server from before that is asked for the list of who they follow.
    // (A card's preview doesn't say: the page will, so nothing is asked meanwhile.)
    const followKnown = typeof profile?.followedByMe === 'boolean' || !!profile?.isPreview;
    useEffect(() => {
        if (followKnown || !currentUser?.id || !targetUserId || currentUser.id === targetUserId) return;
        profilesApi.getFollowing(currentUser.id, { limit: 100 })
            .then(res => {
                const list = res?.data || res || [];
                setIsFollowing(list.some(u => u.id === targetUserId));
            })
            .catch(() => { });
    }, [currentUser?.id, targetUserId, followKnown]);

    // The member's Nostr profile. The key is worked out here, not from the
    // `npub` further down: a blocked member's page returns before it.
    useEffect(() => {
        setNostrProfile(null);
        if (!profile || profile.blocked) return undefined;
        let cancelled = false;
        try {
            const key = profile.user?.nostrPubkey
                ? nip19.npubEncode(profile.user.nostrPubkey.toLowerCase())
                : profile.nostrNpub;
            if (!key) return undefined;
            const decoded = nip19.decode(key);
            if (decoded.type === 'npub') {
                nostrService.getProfile(decoded.data)
                    .then((p) => { if (!cancelled) setNostrProfile(p); })
                    .catch(() => { });
            }
        } catch {
            // Invalid npub — skip
        }
        return () => { cancelled = true; };
        // Their key, not the whole profile: the card's preview and the page are the same member.
    }, [!!profile, profile?.blocked, profile?.user?.nostrPubkey, profile?.nostrNpub]);

    if (loading) {
        return (
            <div className="profile-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}>
                <Loader2 size={32} style={{ animation: 'spin 1s linear infinite' }} />
            </div>
        );
    }

    if (error || !profile) {
        return <div className="p-10 text-center text-gray-500">{error || t('publicProfile.profileNotFound', 'Profile not found')}</div>;
    }

    // A member this member blocked: only their name, and the way back.
    if (profile.blocked) {
        const doUnblock = async () => {
            setUnblocking(true);
            try {
                await unblock(currentUser?.id, profile.userId);
                setReloadKey((k) => k + 1);
            } catch {
                // Still blocked; the button stays.
            } finally {
                setUnblocking(false);
            }
        };
        return (
            <div className="container py-8">
                <div className="mod-blocked-card">
                    <Avatar src={profile.avatar} size={64} fallback={<InitialAvatar name={profile.name} size={64} />} />
                    <h1 className="mod-title">{t('moderation.blockedProfile.title', { name: profile.name || t('common.unnamed') })}</h1>
                    <p className="mod-muted">{t('moderation.blockedProfile.body')}</p>
                    <button type="button" className="mod-button secondary" onClick={doUnblock} disabled={unblocking}>
                        {unblocking ? <Loader2 size={18} className="mod-spin" /> : null}
                        {t('moderation.unblock')}
                    </button>
                </div>
            </div>
        );
    }

    const npub = /^[a-f0-9]{64}$/i.test(profile.user?.nostrPubkey || '')
        ? nip19.npubEncode(profile.user.nostrPubkey.toLowerCase()) : null;

    const isOwn = !!currentUser && !!targetUserId && currentUser.id === targetUserId;

    const toggleFollow = async () => {
        setFollowLoading(true);
        try {
            if (isFollowing) {
                await profilesApi.unfollow(targetUserId);
                setIsFollowing(false);
            } else {
                await profilesApi.follow(targetUserId);
                setIsFollowing(true);
            }
        } catch (err) {
            if (err?.status === 409) setIsFollowing(true);
            else alert(err?.message || 'Failed to update follow');
        } finally {
            setFollowLoading(false);
        }
    };

    // Follow (dark, as in the study) and Message (once direct messages are
    // on); Edit on your own. Copy npub, Zap, Report and Block are in the app
    // bar's "…" sheet (pageMore).
    const actions = isOwn ? (
        <Btn icon={Edit} to="/profile/edit">{t('profileView.editProfile')}</Btn>
    ) : currentUser && targetUserId ? (
        <>
            <Btn icon={isFollowing ? UserCheck : UserPlus} onClick={toggleFollow} disabled={followLoading || !!profile?.isPreview}
                // Until the page says whether they're followed: its place, not a wrong label.
                style={profile?.isPreview ? { visibility: 'hidden' } : undefined} aria-pressed={isFollowing}>
                {isFollowing ? t('publicProfile.following', 'Following') : t('publicProfile.follow', 'Follow')}
            </Btn>
            {messagesEnabled && <Btn variant="secondary" icon={MessageSquare} to="/messages" state={{ pubkey: profile.user?.nostrPubkey }}>{t('profileView.message')}</Btn>}
        </>
    ) : null;
    pageMore.current = isOwn || !currentUser || !targetUserId ? { commands: [] } : {
        commands: [
            npub && { id: 'npub', label: t(copyResult === 'copied' ? 'publicProfile.npubCopied' : 'publicProfile.copyNpub'), icon: copyResult === 'copied' ? Check : Copy,
                onClick: async () => setCopyResult((await copyText(npub)) ? 'copied' : 'failed') },
            zapsEnabled && profile.user?.nostrPubkey && { id: 'zap', label: t('lke.profile.zap'), icon: Zap, onClick: () => setZapping(true) },
            { id: 'report', label: t('moderation.menu.reportProfile'), icon: Flag, report: true,
                onClick: () => openReport({ type: 'user', id: targetUserId }, { name: profile.name, blockTarget: { userId: targetUserId } }) },
            { id: 'block', label: t('moderation.menu.blockMember'), icon: Ban, report: true, onClick: () => openBlock({ userId: targetUserId }, { name: profile.name }) },
        ].filter(Boolean),
    };

    return (
        <div className="profile-page">
            {dialogs}
            {zapping && <ZapModal recipients={[{ pubkey: profile.user.nostrPubkey, name: profile.name, avatar: profile.avatar, lud16: profile.lightningAddress, bolt12Offer: profile.bolt12Offer }]}
                onClose={() => setZapping(false)} />}
            {copyResult === 'failed' && npub && <label className="lk-field lke-npub">{t('publicProfile.selectNpub')}
                <input readOnly value={npub} onFocus={(e) => e.target.select()} /></label>}
            <ProfileView
                profile={profile}
                nostrProfile={nostrProfile}
                isOwn={isOwn}
                showBack
                bio={profile.bio ? <TranslatableText text={profile.bio} style={{ margin: 0, fontSize: '1.04rem', lineHeight: 1.5, color: 'var(--color-gray-800)', whiteSpace: 'pre-line' }} /> : null}
                actions={actions}
            >
                {showLightning && !!(profile.lightningAddress || profile.bolt12Offer) && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                        {/* Lightning Address */}
                        {profile.lightningAddress && (
                            <button
                                onClick={async () => {
                                    if (!(await copyText(profile.lightningAddress))) return;
                                    setLnAddrCopied(true);
                                    setTimeout(() => setLnAddrCopied(false), 2000);
                                }}
                                style={{
                                    display: 'inline-flex', alignItems: 'center', gap: '0.5rem',
                                    background: 'linear-gradient(135deg, rgba(247,147,26,0.08), rgba(247,147,26,0.15))',
                                    border: '1px solid rgba(247,147,26,0.25)',
                                    borderRadius: '999px', padding: '0.35rem 0.85rem', cursor: 'pointer',
                                    fontSize: '0.94rem', color: 'var(--color-gray-700)',
                                    transition: 'all 0.2s',
                                }}
                                title="Click to copy Lightning Address"
                            >
                                <Zap size={14} style={{ color: '#f7931a', flexShrink: 0 }} />
                                <span style={{ color: 'var(--color-gray-500)', fontWeight: 600, fontSize: '0.84rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Lightning Address</span>
                                <span style={{ fontFamily: 'monospace' }}>{profile.lightningAddress}</span>
                                {lnAddrCopied ? <Check size={14} style={{ color: '#15803d' }} /> : <Copy size={14} style={{ color: 'var(--color-gray-400)' }} />}
                            </button>
                        )}

                        {/* Bolt12 Offer */}
                        {profile.bolt12Offer && (
                            <button
                                onClick={async () => {
                                    if (!(await copyText(profile.bolt12Offer))) return;
                                    setBolt12Copied(true);
                                    setTimeout(() => setBolt12Copied(false), 2000);
                                }}
                                style={{
                                    display: 'inline-flex', alignItems: 'center', gap: '0.5rem',
                                    background: 'linear-gradient(135deg, rgba(139,92,246,0.08), rgba(139,92,246,0.15))',
                                    border: '1px solid rgba(139,92,246,0.25)',
                                    borderRadius: '999px', padding: '0.35rem 0.85rem', cursor: 'pointer',
                                    fontSize: '0.94rem', color: 'var(--color-gray-700)',
                                    transition: 'all 0.2s',
                                }}
                                title="Click to copy Bolt12 Offer"
                            >
                                <Zap size={14} style={{ color: '#8b5cf6', flexShrink: 0 }} />
                                <span style={{ color: 'var(--color-gray-500)', fontWeight: 600, fontSize: '0.84rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Bolt12</span>
                                <span style={{ fontFamily: 'monospace', maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{profile.bolt12Offer}</span>
                                {bolt12Copied ? <Check size={14} style={{ color: '#15803d' }} /> : <Copy size={14} style={{ color: 'var(--color-gray-400)' }} />}
                            </button>
                        )}

                    </div>
                )}
            </ProfileView>
        </div>
    );
};

export default PublicProfile;
