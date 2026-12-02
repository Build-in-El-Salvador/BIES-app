import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BadgeCheck, Briefcase, Building2, Leaf, Lightbulb, Lock, LogIn, SearchX, Users } from 'lucide-react';
import { previewApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useFeature } from '../../context/FeatureFlagsContext';
import { Btn, Empty, SectionHead, Tag } from '../../design/kit';
import { openExternal } from '../../utils/openExternal';
import { membershipLinks } from '../../utils/storeBuild';
import { ListingHero, OwnerBadge, TrustCard } from './listingParts';
import { previewOwnerStatus } from './previewOwner';

const ICONS = { trusted: Building2, farms: Leaf, talents: Briefcase, opportunities: Lightbulb };
const MEMBERSHIP_URL = 'https://buildinelsalvador.com/membership';

/**
 * A listing someone shared, for a visitor (or a signed-in account without a
 * membership) in the member app: the study's "Shared listing" preview. Its
 * photo, name, what and where, a business's owner badge and BIES Trust
 * Score, its own words in short, then sign in (or join, or in the store
 * apps check the membership) to see the rest.
 * Only what the server's preview gives (preview.controller.ts).
 *
 * @param {'trusted'|'farms'|'talents'|'opportunities'} section
 */
export default function ListingPreview({ section }) {
    const { id } = useParams();
    const { t } = useTranslation();
    const { user } = useAuth();
    const eventsOn = useFeature('events');
    const location = useLocation();
    const navigate = useNavigate();
    const [state, setState] = useState({ loading: true, found: null });

    useEffect(() => {
        let cancelled = false;
        setState({ loading: true, found: null });
        previewApi.get(section, id)
            .then((found) => { if (!cancelled) setState({ loading: false, found }); })
            // The member server keeps listings to members (memberTestGate): say so.
            .catch((err) => { if (!cancelled) setState({ loading: false, found: null, membersOnly: err?.status === 403 || err?.status === 401 }); });
        return () => { cancelled = true; };
    }, [section, id]);
    const found = state.found;
    useEffect(() => { if (found?.name) document.title = `${found.name} | BIES`; }, [found?.name]);

    // Signed in without a membership: join (the store apps only check it,
    // utils/storeBuild.js); otherwise sign in and come back here.
    const links = membershipLinks();
    const join = !user
        ? <Btn block icon={LogIn} onClick={() => navigate('/login', { state: { from: location } })}>{t('lkd.preview.signIn')}</Btn>
        : links
            ? <Btn block icon={Users} onClick={() => openExternal(MEMBERSHIP_URL)}>{t('lkd.preview.join')}</Btn>
            : <Btn block icon={BadgeCheck} to="/settings/membership/access">{t('lkd.preview.check')}</Btn>;
    if (state.loading) return <div className="lk-page lkd-detail"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;
    if (!found && state.membersOnly) return <div className="lk-page lkd-detail">
        <Empty icon={Lock} title={t('lkd.preview.membersOnly')}>
            {t(!user ? 'lkd.preview.membersOnlyHint' : links ? 'lkd.preview.membersOnlyJoin' : 'lkd.preview.membersOnlyCheck')}</Empty>
        {join}
    </div>;
    if (!found) return <div className="lk-page lkd-detail">
        <Empty icon={SearchX} title={t('lkd.preview.missing')}>{t('lkd.preview.missingHint')}</Empty>
        {eventsOn && <Btn block to="/events">{t('lkd.preview.events')}</Btn>}
    </div>;

    // What it is, in the study's one line: the category, produce, type.
    const kind = found.section === 'opportunities' ? t(`opportunities.types.${found.type}`, { defaultValue: '' })
        : found.section === 'talents' ? t(`talent.categories.${found.category}`, { defaultValue: '' })
            : found.section === 'farms' ? (found.products || []).slice(0, 3).join(', ')
                : ['restaurant', 'cafe', 'bar'].includes(found.category) ? t('lkd.venue.' + found.category)
                    : found.category ? t(`directory.categories.${found.category}`, { defaultValue: '' }) : '';
    const business = found.section === 'trusted';
    return <div className="lk-page lkd-detail lkd-preview">
        <ListingHero tall photo={found.photo} frame={found.coverFrame} alt={found.name} icon={ICONS[section]} />
        <div className="lkd-preview-head">
            <h1 className="lk-title">{found.name}</h1>
            {(kind || found.location) && <p className="lk-lede">{[kind, found.location].filter(Boolean).join(' · ')}</p>}
            <Tag>{t('lkd.preview.shared')}</Tag>
        </div>
        {previewOwnerStatus(found) && <OwnerBadge verified={previewOwnerStatus(found) === 'verified'} />}
        {business && <TrustCard listing={{ ...found, reputationScore: (found.vouchCount || 0) - (found.downvoteCount || 0) }} />}
        {found.about && <>
            <SectionHead title={t('lkd.preview.about')} />
            <p className="lkd-about">{found.about}</p>
        </>}
        {join}
    </div>;
}
