import { useTranslation } from 'react-i18next';
import { BadgeCheck, LogIn, LogOut, Moon, Settings, Ticket, Trash2, User, Users, Wallet } from 'lucide-react';
import MembershipCheck, { isRosterOwner } from '../components/MembershipCheck';
import LegalSupport from '../components/settings/LegalSupport';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { AccessEmblem, Btn, GroupBox, PageTitle, Row, SettingRow } from '../design/kit';
import { membershipLinks, ticketsOnly } from '../utils/storeBuild';
import '../design/areas/wallet.css';

const JOIN_URL = 'https://buildinelsalvador.com/membership';

/**
 * Account for someone without member access: a guest (signed out) or a
 * signed-in account with no BIES membership yet (the design study's
 * guestAccount). `settings`: their Settings page.
 */
export default function GuestAccount({ settings = false }) {
    const { user } = useAuth();
    const { t } = useTranslation();
    const { theme, setTheme } = useTheme();
    const { flags } = useFeatureFlags();
    const tickets = ticketsOnly();
    // The store apps don't name the seller or say what a membership unlocks (utils/storeBuild.js).
    const links = membershipLinks();
    const walletOn = flags.wallet !== false;
    const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);

    if (settings) return <main className="lk-page wa-page">
        <PageTitle title={t('nav.settings')} />
        <GroupBox>
            <SettingRow icon={Moon} tone="sky" label={t('luma.darkMode')} checked={dark} onChange={(on) => setTheme(on ? 'dark' : 'light')} />
            {user && walletOn && !tickets && <Row icon={Settings} tone="gold" title={t('wa.walletSettings.title')} to="/settings/wallet" />}
            {user && <Row icon={Trash2} tone="sand" title={t('account.deleteLabel')} to="/settings/delete-account" />}
        </GroupBox>
        {/* Help, terms and privacy, as in a member's Settings. */}
        <LegalSupport />
    </main>;

    const settingsRow = <Row icon={Settings} tone="sky" title={t('nav.settings')} meta={t('wa.account.appearance')} to="/settings" />;
    const join = links && <Row icon={user ? BadgeCheck : Users} tone="leaf" title={t('wa.account.join')} meta={t('wa.account.joinMeta')}
        href={JOIN_URL} target="_blank" rel="noopener noreferrer" />;

    if (!user) {
        const body = flags.events === false ? (walletOn && !tickets ? 'wa.account.guestWalletOnly' : 'wa.account.guestSignIn')
            : walletOn && !tickets ? 'wa.account.guestBody' : 'wa.account.guestTickets';
        return <main className="lk-page wa-page">
            <PageTitle title={t('luma.account')} />
            <section className="wa-visitor wa-visitor-id">
                <AccessEmblem icon={User} tone="plum" />
                <h2>{t('wa.account.guest')}</h2>
                <p>{t(body)}</p>
                <Btn block icon={LogIn} to="/login">{t('wa.signIn')}</Btn>
            </section>
            <GroupBox>
                {settingsRow}
                {join || <Row icon={BadgeCheck} tone="leaf" title={t('wa.account.check')} meta={t(links ? 'wa.account.checkMeta' : 'wa.account.checkMetaApp')} to="/login" />}
            </GroupBox>
        </main>;
    }

    const name = user.profile?.name || user.displayName || t('wa.account.yours');
    return <main className="lk-page wa-page">
        <PageTitle title={t('luma.account')} />
        <section className="wa-visitor wa-visitor-id">
            <AccessEmblem icon={User} tone="plum" />
            <h2>{name}</h2>
            <p>{t('wa.account.attendee')}</p>
        </section>
        <GroupBox>
            {walletOn && (tickets
                ? <Row icon={Ticket} tone="sky" title={t('lk.sections.tickets')} meta={t('wa.account.ticketsMeta')} to="/wallet" />
                : <Row icon={Wallet} tone="sky" title={t('nav.wallet')} meta={t('wa.account.walletMeta')} to="/wallet" />)}
            <Row icon={BadgeCheck} tone="leaf" title={t('wa.account.status')} meta={t(links ? 'wa.account.statusMeta' : 'wa.account.statusMetaApp')} to="/settings/membership/access" />
            {join}
            {settingsRow}
            <Row icon={LogOut} tone="sand" title={t('settings.logOut')} to="/logout" />
        </GroupBox>
        {isRosterOwner(user) && <div className="lk-box"><MembershipCheck user={user} organizer /></div>}
    </main>;
}
