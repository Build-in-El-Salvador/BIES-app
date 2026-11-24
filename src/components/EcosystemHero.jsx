import { useTranslation } from 'react-i18next';
import heroImage from '../assets/el-salvador-banner.png';
import logo from '../assets/logo-icon.svg';
// The brand kit's "Bies Icon dark background": snow letters, orange ring, no disc.
import logoDark from '../assets/logo-icon-dark.svg';
import './Ecosystem.css';

export default function EcosystemHero() {
    const { t } = useTranslation();
    return (
        <section className="home-hero" style={{ '--home-hero-image': `url(${heroImage})` }}>
            <img className="home-logo home-logo-light" src={logo} alt="BIES" />
            <img className="home-logo home-logo-dark" src={logoDark} alt="BIES" />
            <h1 className="home-title">{t('home.title')}</h1>
            <p className="home-subtitle">{t('home.subtitle')}</p>
        </section>
    );
}
