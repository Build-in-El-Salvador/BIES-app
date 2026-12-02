import { useTranslation } from 'react-i18next';
import { Bell, Info } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useFeature } from '../../context/FeatureFlagsContext';
import { useCommunityAlerts } from '../../components/community/useCommunityAlerts';
import BackButton from '../../components/BackButton';
import { GroupBox, PageTitle, Row } from '../../design/kit';
import { ErrorLine, Note, Toggle } from './SettingsKit';

/**
 * Settings → Community alerts (the design study's channelAlerts): the
 * account's default for every channel, as two switches. Mentions on is
 * "mentions"; new posts on is "all", which includes mentions; both off is
 * "none" (server: shared/communityAlerts.ts). A channel or category of its
 * own is set from its menu in Community (Alerts), as the study puts it on
 * each channel's details.
 */
export default function CommunityAlertSettings() {
    const { t } = useTranslation();
    const { user } = useAuth();
    const notificationsOn = useFeature('notifications');
    const { data, busy, error, save, refresh } = useCommunityAlerts(user?.nostrPubkey);
    const level = data?.prefs.default?.alerts || 'mentions';
    const set = (alerts) => save('default', { alerts, muted: false });
    return <div className="lk-page st-page">
        <BackButton fallback="/settings" />
        <PageTitle title={t('lk.settings.communityAlerts')} />
        {error && <ErrorLine action={<button type="button" className="lk-textlink" onClick={refresh}>{t('communityAlerts.retry')}</button>}>
            {t('communityAlerts.failed')}</ErrorLine>}
        {!data && !error && <p className="st-note" role="status">{t('communityAlerts.loading')}</p>}
        {data && <>
            <GroupBox>
                <Toggle label={t('st.channelAlerts.mentions')} checked={level !== 'none'} disabled={busy}
                    onChange={(on) => set(on ? (level === 'none' ? 'mentions' : level) : 'none')} testId="alerts-mentions" />
                <Toggle label={t('st.channelAlerts.posts')} checked={level === 'all'} disabled={busy}
                    onChange={(on) => set(on ? 'all' : 'mentions')} testId="alerts-posts" />
            </GroupBox>
            <div className="st-links">
                <Row icon={Info} tone="rose" title={t('st.channelAlerts.oneChannel')} meta={t('st.channelAlerts.oneChannelMeta')} to="/community" />
                {notificationsOn && <Row icon={Bell} tone="sand" title={t('lk.settings.notifications')} to="/settings/notifications" />}
            </div>
            <Note>{t('st.channelAlerts.about')}</Note>
        </>}
    </div>;
}
