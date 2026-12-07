import { Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight, ArrowUpRight, BadgeCheck, LogIn, Ticket } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { hasCommunityAccess } from '../../config/featureFlags';
import { Btn, PageTitle, STROKE, TileIcon } from '../../design/kit';
import { usePageCrumb } from '../../design/chrome';
import { membershipLinks } from '../../utils/storeBuild';
import '../../design/areas/settings.css';

// BIES on Satlantis: where a membership is chosen and paid.
const SATLANTIS_URL = 'https://www.satlantis.io/communities/1000093';

/**
 * Join BIES (the design study's signup, "Join BIES through Satlantis"). App
 * access comes from a paid BIES membership on Satlantis, so on the website
 * this leads there. The store apps have no join or buy link (App Review
 * 3.1.1, utils/storeBuild.js): they say how access works and offer Sign in.
 * Someone signed in without access checks their membership instead (Member
 * access); a member goes on to the app.
 */
export default function JoinBies() {
    const { t } = useTranslation();
    const { user } = useAuth();
    const { flags } = useFeatureFlags();
    // In the member chrome, Settings as in the design study; the guest chrome keeps its Account.
    usePageCrumb('lk.sections.settings');
    if (user) return <Navigate to={hasCommunityAccess(user) ? '/directory' : '/settings/membership/access'} replace />;
    const links = membershipLinks();
    return <div className="lk-page st-page st-join">
        <PageTitle title={t(links ? 'st.join.title' : 'st.join.titleApp')} lede={t(links ? 'st.join.lede' : 'st.join.ledeApp')} />
        {links
            ? <div className="st-access-panel">
                <TileIcon icon={Ticket} tone="gold" />
                <div><h2>{t('st.join.codeTitle')}</h2><p>{t('st.join.codeBody')}</p></div>
            </div>
            : <div className="st-access-panel">
                <TileIcon icon={BadgeCheck} tone="sky" />
                <div><h2>{t('st.join.memberTitle')}</h2><p>{t('st.join.memberBody')}</p></div>
            </div>}
        <p className="lk-lede st-access-copy">{t(links ? 'st.join.opens' : 'st.join.opensApp')}</p>
        {links
            ? <>
                <Btn block href={SATLANTIS_URL} target="_blank" rel="noopener noreferrer">
                    {t('st.join.continue')}<ArrowUpRight strokeWidth={STROKE} aria-hidden="true" /></Btn>
                <Btn block variant="secondary" to="/login">{t('st.join.signIn')}</Btn>
            </>
            : <>
                <Btn block icon={LogIn} to="/login">{t('wa.signIn')}</Btn>
                {flags.events !== false && <Btn block variant="secondary" icon={ArrowRight} to="/events">{t('st.welcome.explore')}</Btn>}
            </>}
    </div>;
}
