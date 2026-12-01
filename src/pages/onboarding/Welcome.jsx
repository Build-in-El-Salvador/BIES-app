import { useTranslation } from 'react-i18next';
import { ArrowRight, Compass, LogIn, UserPlus } from 'lucide-react';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { Btn, PageTitle, Row, TileIcon } from '../../design/kit';
import { usePageCrumb } from '../../design/chrome';
import { membershipLinks } from '../../utils/storeBuild';
import capital from '../../assets/welcome-capital.webp';
import '../../design/areas/settings.css';

/**
 * Welcome to BIES (the design study's welcome): where a signed-out visitor
 * starts. The public calendar, signing in, and on the website joining
 * through Satlantis (the store apps have no join link: utils/storeBuild.js).
 */
export default function Welcome() {
    const { t } = useTranslation();
    const { flags } = useFeatureFlags();
    // In the member chrome, Settings as in the design study; the guest chrome keeps its Account.
    usePageCrumb('lk.sections.settings');
    const eventsOn = flags.events !== false;
    return <div className="lk-page st-page lk-state st-welcome">
        <div className="st-cover"><img src={capital} alt={t('st.welcome.coverAlt')} /></div>
        <PageTitle title={t('st.welcome.title')} />
        <div className="lk-over st-state-tile"><TileIcon icon={Compass} tone="sand" /></div>
        <div className="lk-box st-state-box"><p>{t(eventsOn ? 'st.welcome.body' : 'st.welcome.bodyNoEvents')}</p></div>
        {eventsOn
            ? <Btn block icon={ArrowRight} to="/events">{t('st.welcome.explore')}</Btn>
            : <Btn block icon={LogIn} to="/login">{t('wa.signIn')}</Btn>}
        <div className="st-links">
            {eventsOn && <Row icon={LogIn} tone="sky" title={t('wa.signIn')} to="/login" />}
            {membershipLinks() && <Row icon={UserPlus} tone="sand" title={t('st.welcome.join')} to="/signup" />}
        </div>
    </div>;
}
