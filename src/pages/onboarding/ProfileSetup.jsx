import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../context/AuthContext';
import { hasCommunityAccess } from '../../config/featureFlags';
import { profilesApi } from '../../services/api';
import { nostrSigner } from '../../services/nostrSigner';
import { nostrService } from '../../services/nostrService';
import { isPlaceholderName } from '../../utils/profileComplete';
import { objectionableMessage } from '../../components/moderation/objectionable';
import BackButton from '../../components/BackButton';
import { Btn, Field, PageTitle } from '../../design/kit';
import { usePageCrumb } from '../../design/chrome';
import { ErrorLine } from '../settings/SettingsKit';

const NAME_MAX = 60;

/**
 * Set up your profile (the design study's profileSetup): the name members
 * see, and where they're based. Then a member goes on to the app, and
 * anyone else checks their membership (Member access), as in the study.
 */
export default function ProfileSetup() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { user, refreshUser } = useAuth();
    const member = hasCommunityAccess(user);
    usePageCrumb('lk.sections.settings'); // the design study's profileSetup is in Settings
    const current = user?.profile || {};
    const [name, setName] = useState(isPlaceholderName(current.name) ? '' : current.name || '');
    const [location, setLocation] = useState(current.location || '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const clean = name.trim();

    const save = async (e) => {
        e.preventDefault();
        if (busy) return;
        if (!clean || isPlaceholderName(clean)) { setError(t('profileGate.nameNeeded')); return; }
        setBusy(true);
        setError('');
        try {
            await profilesApi.update({ name: clean, location: location.trim() });
            // Email accounts: the server publishes their profile on save.
            if (nostrSigner.signsOnDevice) {
                await nostrService.updateProfileToBiesRelay({ name: clean, display_name: clean })
                    .catch((err) => console.warn('[ProfileSetup] BIES relay profile failed:', err));
            }
            await refreshUser?.();
            navigate(member ? '/directory' : '/settings/membership/access', { replace: true });
        } catch (err) {
            setError(objectionableMessage(t, err) || t('profileGate.saveFailed'));
            setBusy(false);
        }
    };

    return <div className="lk-page st-page">
        <BackButton fallback={member ? '/settings' : '/account'} />
        <PageTitle title={t('st.profileSetup.title')} />
        <form onSubmit={save}>
            <Field label={t('st.profileSetup.name')} value={name} onChange={(e) => { setName(e.target.value); setError(''); }}
                maxLength={NAME_MAX} autoComplete="name" required />
            <Field label={t('st.profileSetup.location')} value={location} onChange={(e) => setLocation(e.target.value)}
                maxLength={100} autoComplete="address-level2" />
            {error && <ErrorLine>{error}</ErrorLine>}
            <Btn type="submit" block disabled={busy || !clean}>{t(member ? 'st.profileSetup.save' : 'st.profileSetup.check')}</Btn>
        </form>
    </div>;
}
