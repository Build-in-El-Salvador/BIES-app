import { useTranslation } from 'react-i18next';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import useHubLayout from '../../hooks/useHubLayout';
import { canPin, menuPages, pageEnabled } from '../../config/navPages';
import BackButton from '../../components/BackButton';
import { PageTitle, SectionHead } from '../../design/kit';
import { usePageCrumb } from '../../design/chrome';
import { Toggle } from './SettingsKit';

// The design study's order (its `mains`); pages it doesn't list follow.
const STUDY_ORDER = ['directory', 'events', 'community', 'messages', 'members', 'profile', 'wallet', 'feed', 'farms', 'trusted', 'dining', 'health',
    'talent', 'opportunities', 'notifications', 'marketplace', 'courses', 'leaderboard', 'dashboard', 'settings'];
const rank = (id) => { const i = STUDY_ORDER.indexOf(id); return i === -1 ? STUDY_ORDER.length : i; };

/**
 * Edit pinned shortcuts (the design study's hubEdit): which pages the
 * shortcut menu (the drawer, design/AppChrome.jsx) shows, one switch each.
 * Saved as the member's Hub layout (useHubLayout), as the drawer reads it.
 * Pages whose feature is off aren't listed.
 */
export default function ShortcutsEdit() {
    const { t } = useTranslation();
    const { user } = useAuth();
    const { flags } = useFeatureFlags();
    const { pins, togglePin } = useHubLayout(user?.id);
    // In Hub, as in the design study, while Hub is on; otherwise in Settings
    // (nothing names a switched-off feature).
    usePageCrumb(flags.hub !== false ? 'lk.sections.hub' : 'lk.sections.settings');
    const pages = menuPages([...new Set([...STUDY_ORDER, ...pins])].filter(canPin).sort((a, b) => rank(a) - rank(b)),
        (page) => pageEnabled(page, flags, user));
    return <div className="lk-page st-page">
        <BackButton fallback={flags.hub !== false ? '/hub' : '/settings'} />
        <PageTitle title={t('st.shortcuts.title')} lede={t('st.shortcuts.lede')} />
        <SectionHead title={t('st.shortcuts.pinned')} />
        <div className="st-pins">
            {/* Just the page's name: the "Pinned" heading and the switch say the rest. */}
            {pages.map((page) => <Toggle key={page.id} label={t(page.labelKey)}
                checked={pins.includes(page.id)} onChange={() => togglePin(page.id)} testId={'pin-' + page.id} />)}
        </div>
    </div>;
}
