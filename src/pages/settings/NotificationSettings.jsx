import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, Volume2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useFeature } from '../../context/FeatureFlagsContext';
import { settingsApi, notificationsApi } from '../../services/api';
import { nativePushPermission, enableNativePush, openNativeAppSettings, registerNativePushIfAllowed, PERMISSION_EVENT } from '../../services/pushService';
import { requestNotificationPermission, subscribeToPush, getPushSubscriptionState } from '../../utils/notificationManager';
import { isNativePlatform, getPlatform } from '../../utils/platform';
import { ANDROID_PUSH_ENABLED, MEMBER_TEST } from '../../config/featureFlags';
import BackButton from '../../components/BackButton';
import { GroupBox, PageTitle, Row } from '../../design/kit';
import { ErrorLine, Note, Notice, Toggle } from './SettingsKit';

/**
 * This browser's push state: 'granted' (subscribed), 'denied', 'prompt'
 * (not asked, or asked but not subscribed) or 'unavailable'.
 */
async function webPushPermission() {
    if (!('PushManager' in window) || typeof Notification === 'undefined') return 'unavailable';
    if (Notification.permission === 'denied') return 'denied';
    if (Notification.permission === 'default') return 'prompt';
    const { subscribed } = await getPushSubscriptionState();
    return subscribed ? 'granted' : 'prompt';
}

/** Ask the browser, subscribe it, and say where that left it. */
async function enableWebPush() {
    if (Notification.permission === 'default' && (await requestNotificationPermission()) !== 'granted') {
        return webPushPermission();
    }
    try {
        const { publicKey } = await notificationsApi.getVapidKey();
        const subscription = await subscribeToPush(publicKey);
        if (subscription) await notificationsApi.pushSubscribe(subscription);
    } catch { /* stays 'prompt' */ }
    return webPushPermission();
}

/**
 * Settings → Notifications. Push on or off for the account, on every phone
 * and browser (server: UserSettings.pushNotifications); whether this phone or
 * browser may show them (iOS or browser permission), shown on its own; and
 * what to be notified about, one switch per kind (server:
 * notification.service PUSH_CATEGORY). The kinds are the account's, so they
 * can be changed from any device. The bell lists everything regardless.
 */
const NotificationSettings = () => {
    const { t } = useTranslation();
    const { user } = useAuth();
    const native = isNativePlatform();
    const flags = {
        messages: useFeature('messages'),
        zaps: useFeature('zaps'),
        events: useFeature('events'),
        projects: useFeature('projects'),
        feed: useFeature('feed'),
    };
    const communityOn = useFeature('community');
    const [settings, setSettings] = useState(null);
    const [device, setDevice] = useState('prompt');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const checkDevice = useCallback(async () => {
        const state = await (native ? nativePushPermission() : webPushPermission());
        setDevice(state);
        // Allowed in iPhone Settings since: register this phone now.
        if (native && state === 'granted') registerNativePushIfAllowed();
    }, [native]);

    useEffect(() => {
        settingsApi.get().then(setSettings).catch(() => setError(t('notificationSettings.loadFailed')));
        checkDevice();
        // Back from iPhone Settings (or the browser's), it may have changed.
        // And when iOS's own prompt, shown at sign-in, is answered.
        const onVisible = () => { if (document.visibilityState === 'visible') checkDevice(); };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener(PERMISSION_EVENT, checkDevice);
        return () => {
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener(PERMISSION_EVENT, checkDevice);
        };
    }, [checkDevice]);

    // A failed save puts back only what it changed, not other switches the
    // member changed meanwhile.
    const save = async (changes) => {
        const before = Object.fromEntries(Object.keys(changes).map((k) => [k, settings?.[k]]));
        setSettings((s) => ({ ...s, ...changes }));
        setError('');
        try {
            await settingsApi.updateNotifications(changes);
        } catch {
            setSettings((s) => ({ ...s, ...before }));
            setError(t('notificationSettings.saveFailed'));
        }
    };

    const pushOn = !!settings?.pushNotifications;

    // Ask this phone or browser, or send the member to iPhone Settings.
    const allowHere = async () => {
        if (device === 'denied') { if (native) openNativeAppSettings(); return; }
        if (device === 'unavailable') return;
        setBusy(true);
        setDevice(await (native ? enableNativePush() : enableWebPush()));
        setBusy(false);
    };

    const togglePush = async (on) => {
        await save({ pushNotifications: on });
        if (on && device !== 'granted') await allowHere();
    };

    // The study's order first (messages, followers, events, replies), then
    // the kinds it doesn't list. One line each, as in the study.
    const kinds = [
        flags.messages && { key: 'notifyMessages', label: t('notificationSettings.messages') },
        { key: 'notifyFollows', label: t('notificationSettings.follows') },
        flags.events && { key: 'notifyEvents', label: t('st.alerts.events') },
        // Comments, replies and likes are on Feed posts (PUSH_CATEGORY).
        flags.feed && { key: 'notifyComments', label: t('notificationSettings.comments') },
        flags.feed && { key: 'notifyLikes', label: t('notificationSettings.likes') },
        { key: 'notifyProfileViews', label: t('notificationSettings.profileViews') },
        flags.zaps && { key: 'notifyZaps', label: t('notificationSettings.zaps') },
        // Opportunities: pitch deck requests and answers, on projects. Not in
        // the store app, which leaves pitch decks out (appScope.js).
        flags.projects && !native && { key: 'notifyInvestments', also: 'notifyProjectUpdates', label: t('notificationSettings.projects') },
    ].filter(Boolean);

    // The Android app has no push yet: no switch there that does nothing.
    const android = native && getPlatform() === 'android';
    const pushHere = !(android && !ANDROID_PUSH_ENABLED);
    const unavailableText = native && getPlatform() === 'android'
        ? t('notificationSettings.unavailableAndroid')
        : t('notificationSettings.unavailable');

    // The study's Notification settings: one box of switches, then Community
    // alerts. The account's push switch leads the box: the others need it.
    return (
        <div className="lk-page st-page">
            <BackButton fallback="/settings" />
            <PageTitle title={t('lk.settings.notifications')} />
            {error && <ErrorLine>{error}</ErrorLine>}
            {settings && <GroupBox>
                {pushHere && <Toggle label={t('notificationSettings.push')} checked={pushOn} disabled={busy}
                    onChange={togglePush} testId="push-switch" />}
                {kinds.map(({ key, also, label }) => <Toggle key={key} label={label} checked={pushOn && settings[key] !== false}
                    disabled={!pushOn} onChange={(on) => save(also ? { [key]: on, [also]: on } : { [key]: on })} testId={`switch-${key}`} />)}
            </GroupBox>}
            {settings && pushHere && pushOn && device === 'prompt' && <Notice icon={Bell}
                action={<button type="button" className="lk-textlink" onClick={allowHere} disabled={busy} data-testid="push-allow-here">
                    {t('notificationSettings.allowHere')}</button>}>
                {t(native ? 'st.alerts.notAllowedPhone' : 'st.alerts.notAllowedBrowser')}</Notice>}
            {settings && pushHere && pushOn && device === 'unavailable' && <Notice>{unavailableText}</Notice>}
            {settings && pushHere && pushOn && device === 'denied' && <Notice
                action={native && <button type="button" className="lk-textlink" onClick={openNativeAppSettings}>
                    {t(android ? 'notificationSettings.openAndroidSettings' : 'notificationSettings.openPhoneSettings')}</button>}>
                {t(android ? 'notificationSettings.deniedAndroid' : native ? 'notificationSettings.deniedPhone' : 'notificationSettings.deniedBrowser')}</Notice>}
            {MEMBER_TEST && user?.communityAccess && communityOn && <div className="st-links">
                <Row icon={Volume2} tone="sand" title={t('lk.settings.communityAlerts')} to="/settings/community-notifications" />
            </div>}
            {settings && <Note>{t('st.alerts.footer')}</Note>}
        </div>
    );
};

export default NotificationSettings;
