import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, BadgeCheck, Clock } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { membershipApi } from '../../services/api';
import BackButton from '../../components/BackButton';
import { Btn, PageTitle, Tag, TileIcon } from '../../design/kit';
import { usePageCrumb } from '../../design/chrome';
import { membershipStatus } from '../../components/MembershipDetails';
import { membershipLinks } from '../../utils/storeBuild';
import '../../design/areas/settings.css';

/**
 * Membership pending (the design study's pending, "Membership review"):
 * Satlantis knows the membership but hasn't made it active yet: a request
 * or an invitation not yet accepted, or a payment not yet through
 * (server: satlantisMembershipPolicy.ts). BIES has no review of its own:
 * access opens by itself once Satlantis says the membership is active.
 */
export default function MembershipPending() {
    const { t, i18n } = useTranslation();
    const { user } = useAuth();
    const { flags } = useFeatureFlags();
    usePageCrumb('lk.sections.settings'); // the design study's pending is in Settings, not Wallet
    const [info, setInfo] = useState(null);
    useEffect(() => {
        let active = true;
        membershipApi.me().then((data) => { if (active) setInfo(data); }).catch(() => { if (active) setInfo({ status: 'unavailable' }); });
        return () => { active = false; };
    }, [user.id]);
    const eventsOn = flags.events !== false;
    const links = membershipLinks();
    return <div className="lk-page st-page lk-state">
        <BackButton fallback="/settings/membership/access" />
        <PageTitle title={t('st.pending.title')} />
        <div className="lk-over st-state-tile"><TileIcon icon={Clock} tone="sand" /></div>
        <div className="lk-box st-state-box">
            {/* The store apps don't point at paying elsewhere (utils/storeBuild.js). */}
            <p>{t(links ? 'st.pending.body' : 'st.pending.bodyApp')}{eventsOn && ' ' + t('st.pending.meanwhile')}</p>
            <Tag tone="warm">{t(links ? 'wa.access.status' : 'wa.access.statusApp', { status: info ? membershipStatus(info.status, i18n.language) : t('common.loading') })}</Tag>
        </div>
        {eventsOn && <Btn block icon={ArrowRight} to="/events">{t('st.welcome.explore')}</Btn>}
        <Btn block variant={eventsOn ? 'secondary' : 'primary'} icon={BadgeCheck} to="/settings/membership/access">{t('st.pending.check')}</Btn>
    </div>;
}
