import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlignLeft, Ban, Briefcase, Link2, Mail, MapPin, Users } from 'lucide-react';
import { profilesApi, settingsApi } from '../../services/api';
import { nostrSigner } from '../../services/nostrSigner';
import { nostrService } from '../../services/nostrService';
import { nostrLinkFields } from '../../services/nostrProfileLinks';
import { followUpPublicProfile } from '../../services/publicNostrProfile';
import { SettingsSelect } from '../../components/settings/SettingsUI';
import BackButton from '../../components/BackButton';
import { useFeature } from '../../context/FeatureFlagsContext';
import { GroupBox, PageTitle, Row, SectionHead } from '../../design/kit';
import { ErrorLine, Note, Toggle } from './SettingsKit';
import { isNativePlatform } from '../../utils/platform';

// Who can see each part of a profile (server: services/profilePrivacy.ts).
const AUDIENCE_ROWS = [
    { key: 'bio', Icon: AlignLeft, choices: ['PUBLIC', 'MEMBERS'] },
    { key: 'location', Icon: MapPin, choices: ['MEMBERS', 'ONLY_ME'] },
    { key: 'links', Icon: Link2, choices: ['MEMBERS', 'ONLY_ME'] },
    { key: 'details', Icon: Briefcase, choices: ['MEMBERS', 'ONLY_ME'] },
    { key: 'network', Icon: Users, choices: ['MEMBERS', 'ONLY_ME'] },
    { key: 'emailLookup', Icon: Mail, choices: ['MEMBERS', 'ONLY_ME'] },
];

/**
 * Settings → Privacy: who sees each part of your profile (your name, photos
 * and headline are public), whether you're in the Members directory,
 * whether your posts show on your profile, browsing privately, and the
 * members you blocked. Albums have their own audience, on each album.
 */
const PrivacySettings = () => {
    const { t } = useTranslation();
    const [privacy, setPrivacy] = useState(null);
    const [error, setError] = useState('');
    // In the store app, links are just links: it shows no Lightning address.
    const partKey = (key) => (key === 'links' && isNativePlatform() ? 'linksOnly' : key);

    useEffect(() => {
        settingsApi.getPrivacy().then(setPrivacy).catch(() => setError(t('privacySettings.loadFailed')));
    }, []);

    // Saves go one after another, and only the last one's answer (the whole
    // setting as saved) replaces what's shown, so quick changes can't undo
    // each other. After a failure the page shows what is actually saved.
    const queue = useRef(Promise.resolve());
    const waiting = useRef(0);
    const save = (changes) => {
        setPrivacy((p) => ({ ...p, ...changes }));
        setError('');
        waiting.current += 1;
        queue.current = queue.current.then(async () => {
            let saved = null;
            let ok = false;
            try {
                saved = await settingsApi.updatePrivacy(changes);
                ok = true;
            } catch {
                setError(t('privacySettings.saveFailed'));
                saved = await settingsApi.getPrivacy().catch(() => null);
            }
            waiting.current -= 1;
            const { publicNostrStale, ...shown } = saved || {};
            if (saved && waiting.current === 0) setPrivacy(shown);
            // With a key on this device, the app updates the Nostr profile on
            // the BIES relay (the server does it for keys BIES holds).
            if (ok && changes.links !== undefined && nostrSigner.signsOnDevice) {
                profilesApi.me()
                    // Links & Social switched off in Edit profile keeps them off (the BIES address stays).
                    .then((me) => nostrService.updateProfileToBiesRelay(
                        Array.isArray(me?.hiddenSections) && me.hiddenSections.includes('links')
                            ? { ...nostrLinkFields({ nip05Name: me.nip05Name }, { links: changes.links }), website: '', lud16: '', lud06: '', bolt12: '' }
                            : nostrLinkFields(me, { links: changes.links }),
                    ))
                    .catch((err) => console.error('Relay profile sync failed (non-blocking):', err));
            }
            // Something now hidden comes off a public profile they published
            // (Settings → Nostr): the app does it for a key on this device.
            // Not where each signature is an app switch (Amber).
            if (ok && publicNostrStale && nostrSigner.canSignSilently) {
                followUpPublicProfile().catch((err) => console.error('Public profile sync failed (non-blocking):', err));
            }
        });
    };

    const membersOn = useFeature('members');
    const feedOn = useFeature('feed');
    const part = (key) => t(`privacySettings.parts.${partKey(key)}`);

    // The study's Privacy: one box of switches, then Blocked members. Who
    // sees each part of the profile (the study has no such list) follows,
    // in the same style (Mike, 2026-12-01).
    return (
        <div className="lk-page st-page">
            <BackButton fallback="/settings" />
            <PageTitle title={t('privacySettings.title')} />
            {error && <ErrorLine>{error}</ErrorLine>}
            {privacy && <>
                <GroupBox>
                    {membersOn && <Toggle label={t('st.privacy.directory')} checked={privacy.showInDirectory}
                        onChange={(on) => save({ showInDirectory: on })} testId="privacy-directory" />}
                    {feedOn && <Toggle label={t('st.privacy.posts')} checked={privacy.postsOnProfile}
                        onChange={(on) => save({ postsOnProfile: on })} testId="privacy-posts" />}
                    <Toggle label={t('st.privacy.browsePrivately')} checked={privacy.browsePrivately}
                        onChange={(on) => save({ browsePrivately: on })} testId="privacy-browse" />
                </GroupBox>
                <div className="st-links">
                    <Row icon={Ban} tone="sand" title={t('moderation.blocked.title')} to="/settings/blocked" data-testid="settings-blocked" />
                </div>

                <SectionHead title={t('privacySettings.whoSees')} />
                <GroupBox>
                    {AUDIENCE_ROWS.map(({ key, Icon, choices }) => <Row key={key} icon={Icon} tone="sand" title={part(key)}
                        meta={t(`privacySettings.partsDesc.${partKey(key)}`)}
                        end={<SettingsSelect label={part(key)} value={privacy[key]} onChange={(value) => save({ [key]: value })}
                            options={choices.map((c) => ({ value: c, label: t(`privacySettings.audiences.${c}`) }))} testId={`privacy-${key}`} />} />)}
                </GroupBox>
                <Note>{t('privacySettings.whoSeesFooter')} {t('privacySettings.nostrFooter')}</Note>
            </>}
        </div>
    );
};

export default PrivacySettings;
