import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router-dom';
import { BadgeCheck, Edit } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { profilesApi } from '../services/api';
import { nostrService } from '../services/nostrService';
import { MEMBER_TEST } from '../config/featureFlags';
import { isPlaceholderName, withPreviewProfile } from '../utils/profileComplete';
import { membershipLinks } from '../utils/storeBuild';
import { Btn } from '../design/kit';
import ProfileView from '../components/profile/ProfileView';

/**
 * Your own profile (/profile), as the design study's: the shared profile
 * layout with Edit profile and Membership. (Points are on the Leaderboard,
 * and the events you're going to under Events → Your events.)
 */
const Profile = () => {
    const { t } = useTranslation();
    const { user, previewProfile } = useAuth();
    const [savedProfile, setProfile] = useState(null);
    const [loading, setLoading] = useState(true);
    const [nostrProfile, setNostrProfile] = useState(null);
    const profile = withPreviewProfile(savedProfile || (MEMBER_TEST ? user?.profile : null), previewProfile);

    useEffect(() => {
        profilesApi.me()
            .then((res) => setProfile(res.data || res))
            .catch((err) => console.error('Failed to load profile:', err))
            .finally(() => setLoading(false));
    }, []);

    // Their Nostr photo and cover, where BIES has none.
    useEffect(() => {
        const pubkey = profile?.nostrPubkey || user?.nostrPubkey;
        if (pubkey) nostrService.getProfile(pubkey).then(setNostrProfile).catch(() => { });
    }, [profile?.nostrPubkey, user?.nostrPubkey]);

    if (loading && !profile) return <main className="lk-page" role="status" aria-busy="true"><p className="lk-meta">{t('common.loading')}</p></main>;

    // First-time user with no profile yet — send straight to edit page
    if (!profile || (!profile.name && !profile.bio && !profile.title)) {
        return <Navigate to="/profile/edit" replace />;
    }

    return (
        <ProfileView
            profile={{ ...profile, name: isPlaceholderName(profile.name) ? '' : profile.name, user: profile.user || { id: user?.id, nostrPubkey: user?.nostrPubkey } }}
            nostrProfile={nostrProfile}
            isOwn
            actions={<>
                <Btn icon={Edit} to="/profile/edit">{t('profileView.editProfile')}</Btn>
                {/* The store apps have no membership links (utils/storeBuild.js). */}
                {membershipLinks() && <Btn variant="secondary" icon={BadgeCheck} to="/settings/membership">{t('lke.profile.membership')}</Btn>}
            </>}
        />
    );
};

export default Profile;
