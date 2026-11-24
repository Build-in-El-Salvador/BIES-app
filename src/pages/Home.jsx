import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { MEMBER_TEST } from '../config/featureFlags';
import EcosystemHero from '../components/EcosystemHero';
import { EcosystemCardContents } from '../components/EcosystemCard';
import { NAV_PAGES_BY_ID } from '../config/navPages';

/**
 * The app's home page, from Michael's mockup: the BIES logo over a view of
 * El Salvador, "Explore the Ecosystem", and a card for each part of BIES.
 * A card shows only when its page is on. In the phone app, Opportunities says
 * what it has there: no investments (config/appScope.js).
 */
const Home = () => {
    const { t } = useTranslation();
    const { flags } = useFeatureFlags();

    const cards = [
        { id: 'community', to: MEMBER_TEST ? '/community' : '/members' },
        { id: 'events', to: '/events', flag: 'events' },
        { id: 'farms', to: '/farms', flag: 'directories' },
        { id: 'trusted', to: '/trusted', flag: 'directories' },
        { id: 'talent', to: '/talents', flag: 'talent' },
        // Michael's idea: investments, businesses for sale, jobs, partnerships and programs.
        { id: 'opportunities', to: '/opportunities', flag: 'projects' },
    ].filter((card) => !card.flag || flags?.[card.flag]);

    return (
        <div className="home-page">
            <EcosystemHero />
            <nav className="home-content home-cards" aria-label={t('home.title')}>
                {cards.map(({ id, to }) => (
                    <Link key={id} to={to} className="home-card">
                        <EcosystemCardContents page={NAV_PAGES_BY_ID[id] || { id }} />
                    </Link>
                ))}
            </nav>
        </div>
    );
};

export default Home;
