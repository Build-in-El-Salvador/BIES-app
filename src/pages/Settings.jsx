import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    Bell, Moon, Globe, Users, Play, CalendarDays, Mail, AtSign, Trash2, LogOut, Wallet, FileText, Shield, LifeBuoy,
    MonitorSmartphone, Camera, BadgeCheck, Eye, Volume2, PanelBottom, Settings as SettingsIcon, Radio, MessageSquare, Ban, ExternalLink,
} from 'lucide-react';
import WalletConnect from '../components/WalletConnect';
import MembershipCheck, { isRosterOwner } from '../components/MembershipCheck';
import { SettingsSelect } from '../components/settings/SettingsUI';
import { GroupBox, PageTitle, Row, SectionHead, SettingRow } from '../design/kit';
import { openExternal } from '../utils/openExternal';
import { useTheme } from '../context/ThemeContext';
import { useViewPreference } from '../context/ViewContext';
import { useAuth } from '../context/AuthContext';
import { useUserMode } from '../context/UserModeContext';
import { useFeature } from '../context/FeatureFlagsContext';
import { authApi, preferencesApi } from '../services/api';
import { CUSTOM_BOTTOM_NAV_ENABLED, MEMBER_TEST } from '../config/featureFlags';
import { legalPage, SUPPORT_EMAIL } from '../config/legal';
import { isNativePlatform } from '../utils/platform';
import { ticketsOnly } from '../utils/storeBuild';
import { appVersionInfo } from '../utils/deviceInfo';

/**
 * Settings, as the design study has it: one box of rows (Edit profile,
 * membership, Privacy, notifications, the bottom bar, Nostr, feedback,
 * Blocked members, Delete account, Log out and Dark mode). What the study
 * doesn't have follows in the same row style, below it (Mike, 2026-12-01):
 * preferences, the account (email, other devices, Staff), help and legal.
 */
const Settings = () => {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const { user, logout, isStaff } = useAuth();
    const { clearMode } = useUserMode();
    const { theme, setTheme } = useTheme();
    const { defaultView, setDefaultView } = useViewPreference();
    const zapsOn = useFeature('zaps');
    const eventsOn = useFeature('events');
    const mediaOn = useFeature('media');
    const walletOn = useFeature('wallet');
    const communityOn = useFeature('community');
    const feedbackOn = useFeature('feedback');
    const notificationsOn = useFeature('notifications');
    const membersOn = useFeature('members');
    const external = (href) => (e) => { e.preventDefault(); openExternal(href); };
    // The store app shows its store version and build ("1.0 (17)"); the site its own.
    const [version, setVersion] = useState(() => (typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : ''));
    useEffect(() => {
        let alive = true;
        appVersionInfo().then(({ version: v, build }) => { if (alive && v) setVersion(build ? `${v} (${build})` : v); });
        return () => { alive = false; };
    }, []);

    const [views, setViews] = useState(() => ({
        projectsView: localStorage.getItem('bies_projects_view') || defaultView || 'list',
        membersView: localStorage.getItem('bies_members_view') || 'list',
        eventsView: localStorage.getItem('bies_events_view') || defaultView || 'list',
        mediaView: localStorage.getItem('bies_media_view') || 'card',
    }));

    // Load preferences from backend on mount (restores after logout/login)
    useEffect(() => {
        preferencesApi.get().then((prefs) => {
            if (prefs.theme && prefs.theme !== theme) setTheme(prefs.theme);
            if (prefs.language && prefs.language !== i18n.language) i18n.changeLanguage(prefs.language);
            const saved = {};
            for (const key of ['projectsView', 'membersView', 'eventsView', 'mediaView']) {
                if (prefs[key]) {
                    saved[key] = prefs[key];
                    localStorage.setItem(`bies_${key.replace('View', '')}_view`, prefs[key]);
                }
            }
            if (prefs.projectsView) setDefaultView(prefs.projectsView);
            setViews((v) => ({ ...v, ...saved }));
        }).catch(() => {});
    }, []);

    // A layout choice: kept on this device and in the account.
    const setView = useCallback((key, value) => {
        setViews((v) => ({ ...v, [key]: value }));
        localStorage.setItem(`bies_${key.replace('View', '')}_view`, value);
        preferencesApi.save({ [key]: value }).catch(() => {});
        if (key === 'projectsView') setDefaultView(value);
    }, [setDefaultView]);

    const changeTheme = (value) => {
        setTheme(value);
        preferencesApi.save({ theme: value }).catch(() => {});
    };
    const changeLanguage = (value) => {
        i18n.changeLanguage(value);
        preferencesApi.save({ language: value }).catch(() => {});
    };
    const signOut = () => {
        logout();
        clearMode();
        navigate('/');
    };
    // A lost phone or a shared computer: end the sessions there, keep this one.
    const [othersNote, setOthersNote] = useState('');
    const [signingOutOthers, setSigningOutOthers] = useState(false);
    const signOutOthers = async () => {
        if (signingOutOthers || !window.confirm(t('settings.signOutOthersConfirm'))) return;
        setSigningOutOthers(true);
        try {
            const { ended = 0 } = (await authApi.logoutOthers()) || {};
            setOthersNote(ended ? t('settings.signOutOthersDone', { count: ended }) : t('settings.signOutOthersNone'));
        } catch {
            setOthersNote(t('settings.signOutOthersFailed'));
        } finally {
            setSigningOutOthers(false);
        }
    };

    const es = i18n.language?.startsWith('es');
    const darkOn = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const layouts = [
        membersOn && { key: 'membersView', Icon: Users, label: t('settings.membersLayout'), options: [['list', t('settings.layoutList')], ['standard', t('settings.layoutCards')], ['icons', t('settings.layoutIcons')]] },
        eventsOn && { key: 'eventsView', Icon: CalendarDays, label: t('settings.eventsLayout'), options: [['list', t('settings.layoutList')], ['standard', t('settings.layoutGrid')]] },
        mediaOn && { key: 'mediaView', Icon: Play, label: t('settings.mediaLayout'), options: [['card', t('settings.layoutCards')], ['list', t('settings.layoutList')], ['icon', t('settings.layoutIcons')]] },
    ].filter(Boolean);
    const select = (label, value, onChange, options) => <SettingsSelect label={label} value={value} onChange={onChange}
        options={options.map(([v, text]) => ({ value: v, label: text }))} />;

    // The design study's Settings: one box of rows, in its order, then what
    // the study doesn't have (preferences, account, help and legal) in the
    // same row style. Rows for a feature that's off aren't there.
    return (
        <div className="lk-page lk-settings">
            <PageTitle title={t('settings.title')} lede={t('lk.settings.lede')} />
            <GroupBox>
                <Row icon={Camera} tone="fig" title={t('settings.editProfile')} to="/profile/edit" data-testid="settings-profile" />
                {MEMBER_TEST && <Row icon={BadgeCheck} tone="gold" title={es ? 'Membresía de BIES' : 'BIES membership'} to="/settings/membership" />}
                <Row icon={Eye} tone="sand" title={t('settings.privacy')} to="/settings/privacy" data-testid="settings-privacy" />
                {notificationsOn && <Row icon={Bell} tone="sand" title={t('lk.settings.notifications')} to="/settings/notifications" data-testid="settings-notifications" />}
                {MEMBER_TEST && user?.communityAccess && communityOn && <Row icon={Volume2} tone="sand" title={t('lk.settings.communityAlerts')} to="/settings/community-notifications" />}
                {CUSTOM_BOTTOM_NAV_ENABLED && <Row icon={PanelBottom} tone="sand" title={t('lk.settings.navigation')} to="/settings/navbar" data-testid="customize-nav-link" />}
                {MEMBER_TEST && walletOn && !ticketsOnly() && <Row icon={SettingsIcon} tone="gold" title={es ? 'Ajustes de billetera' : 'Wallet settings'} to="/settings/wallet" />}
                {user?.nostrPubkey && <Row icon={Radio} tone="sand" title={t('lk.settings.nostr')} to="/settings/nostr" data-testid="settings-nostr" />}
                {feedbackOn && <Row icon={MessageSquare} tone="sand" title={t('lk.settings.feedback')} to="/feedback" />}
                <Row icon={Ban} tone="sand" title={t('moderation.blocked.title')} to="/settings/blocked" />
                <Row icon={Trash2} tone="sand" title={t('account.deleteLabel')} to="/settings/delete-account" data-testid="settings-delete-account" />
                <Row icon={LogOut} tone="sky" title={t('settings.logOut')} onClick={signOut} data-testid="settings-log-out" />
                <SettingRow icon={Moon} tone="sand" label={t('luma.darkMode')} checked={darkOn} onChange={(on) => changeTheme(on ? 'dark' : 'light')} />
            </GroupBox>

            {MEMBER_TEST && isRosterOwner(user) && <div className="lk-box"><MembershipCheck user={user} es={es} organizer /></div>}
            {!MEMBER_TEST && (zapsOn || (user?.websiteApplicant && !isNativePlatform())) && <>
                <SectionHead title={t('settings.lightningWallet')} />
                <GroupBox>
                    <Row icon={Wallet} tone="gold" title={t('settings.openWalletLabel', 'BIES Wallet')} to="/wallet" data-testid="settings-open-wallet" />
                    <div className="set-pad"><WalletConnect personalOnly={!zapsOn} /></div>
                </GroupBox>
            </>}

            <SectionHead title={t('lk.settings.preferences')} />
            <GroupBox>
                <Row icon={Globe} tone="sky" title={t('settings.language')} end={select(t('settings.language'), es ? 'es' : 'en', changeLanguage, [['en', 'English'], ['es', 'Español']])} />
                {layouts.map(({ key, Icon, label, options }) => <Row key={key} icon={Icon} tone="sky" title={label}
                    end={select(label, views[key], (value) => setView(key, value), options)} />)}
            </GroupBox>

            <SectionHead title={t('account.sectionTitle')} />
            <GroupBox>
                <Row icon={AtSign} tone="sky" title={t('settings.email')} meta={user?.email || t('settings.noEmail')} />
                <Row icon={MonitorSmartphone} tone="sky" title={t('settings.signOutOthers')} meta={othersNote || t('settings.signOutOthersDesc')}
                    onClick={signingOutOthers ? undefined : signOutOthers} aria-disabled={signingOutOthers || undefined} data-testid="settings-sign-out-others" />
                {isStaff && <Row icon={Shield} tone="rose" title={t('luma.staff')} to="/admin" />}
            </GroupBox>

            {/* Terms, privacy and help: on buildinelsalvador.com, in the app's language. */}
            <SectionHead title={t('moderation.settings.legalTitle')} />
            <GroupBox>
                <Row icon={LifeBuoy} tone="sky" title={t('moderation.settings.support')} href={legalPage(i18n.language, 'support')} onClick={external(legalPage(i18n.language, 'support'))}
                    end={<ExternalLink className="lk-arrow" aria-hidden="true" />} />
                <Row icon={Mail} tone="sky" title={t('moderation.settings.email')} meta={SUPPORT_EMAIL} href={`mailto:${SUPPORT_EMAIL}`} />
                <Row icon={FileText} tone="sky" title={t('moderation.settings.terms')} href={legalPage(i18n.language, 'terms')} onClick={external(legalPage(i18n.language, 'terms'))}
                    end={<ExternalLink className="lk-arrow" aria-hidden="true" />} />
                <Row icon={Shield} tone="sky" title={t('moderation.settings.privacy')} href={legalPage(i18n.language, 'privacy')} onClick={external(legalPage(i18n.language, 'privacy'))}
                    end={<ExternalLink className="lk-arrow" aria-hidden="true" />} />
            </GroupBox>

            <p className="lk-settings-version">BIES v{version}</p>
        </div>
    );
};

export default Settings;
