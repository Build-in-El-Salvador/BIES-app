import { useTranslation } from 'react-i18next';
import Avatar from '../Avatar';
import { Row, SectionHead } from '../../design/kit';
import { isPlaceholderName } from '../../utils/profileComplete';
import { recommenders } from './recommenders';
import InitialAvatar from '../InitialAvatar';

/**
 * "Recommended by": the members who vouch for a listing, as the study's
 * person rows. Each opens that member's profile, where their
 * Recommendations are.
 */
export default function RecommendedBy({ listing }) {
    const { t } = useTranslation();
    const people = recommenders(listing);
    if (people.length === 0) return null;

    return (
        <section className="lkd-team" aria-labelledby="dir-recommended-title">
            <SectionHead id="dir-recommended-title" title={t('directory.recommendedBy')} />
            {people.map((r) => {
                const name = isPlaceholderName(r.user.profile?.name) ? '' : r.user.profile.name.trim();
                return <Row key={r.id} to={`/builder/${r.user.nostrPubkey || r.user.id}`} title={name || t('profileView.newMember')}
                    lead={<span className="lk-avatar" aria-hidden="true"><Avatar src={r.user.profile?.avatar} fallback={<InitialAvatar name={name} />} /></span>} />;
            })}
        </section>
    );
}
