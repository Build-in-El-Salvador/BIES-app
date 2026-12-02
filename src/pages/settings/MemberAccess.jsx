import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, ArrowUpRight, BadgeCheck, Clock } from 'lucide-react';
import { membershipApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import BackButton from '../../components/BackButton';
import MembershipCheck from '../../components/MembershipCheck';
import { membershipStatus } from '../../components/MembershipDetails';
import { Btn, PageTitle, TileIcon } from '../../design/kit';
import { membershipLinks } from '../../utils/storeBuild';
import '../../design/areas/wallet.css';

const JOIN_URL = 'https://buildinelsalvador.com/membership';

/**
 * Member access (the design study's membershipLink): what Satlantis says
 * about this account's membership, and the way on. A member opens the
 * Directory; anyone else checks their membership with Satlantis.
 */
export default function MemberAccess() {
    const { user } = useAuth();
    const { t, i18n } = useTranslation();
    const { flags } = useFeatureFlags();
    const [info, setInfo] = useState(null);
    useEffect(() => {
        let active = true;
        membershipApi.me().then(data => { if (active) setInfo(data); }).catch(() => { if (active) setInfo({ status: 'unavailable' }); });
        return () => { active = false; };
    }, [user.id]);
    const member = !!user.communityAccess;
    const status = info ? membershipStatus(info.status, i18n.language) : t('common.loading');
    // Pending is Satlantis's, not a BIES review (MembershipPending.jsx).
    const pending = !member && info?.status === 'pending';
    const help = member ? 'wa.access.member' : pending ? 'st.pending.short' : 'wa.access.check';
    const home = flags.directory !== false ? '/directory' : '/events';
    return <div className="lk-page wa-page">
        <BackButton fallback={member ? '/settings/membership' : '/account'} />
        <PageTitle title={t('wa.access.title')} />
        <div className="wa-access-panel">
            <TileIcon icon={BadgeCheck} tone="sky" />
            <div><h2>{user.profile?.name || user.displayName || user.email}</h2><p>{t('wa.access.status', { status })}</p></div>
        </div>
        <p className="lk-lede wa-access-copy">{t(help)}</p>
        {member
            ? <Btn block icon={ArrowRight} to={home}>{t(flags.directory !== false ? 'wa.access.openDirectory' : 'wa.access.openEvents')}</Btn>
            : <>
                {pending && <Btn block icon={Clock} to="/settings/membership/pending">{t('st.pending.view')}</Btn>}
                <MembershipCheck user={user} />
            </>}
        {!member && membershipLinks() && <Btn block variant="secondary" href={JOIN_URL} target="_blank" rel="noopener noreferrer">
            {t('wa.access.join')}<ArrowUpRight strokeWidth={1.8} aria-hidden="true" /></Btn>}
        {flags.events !== false && <Btn block variant="secondary" to="/events">{t('wa.access.events')}</Btn>}
    </div>;
}
