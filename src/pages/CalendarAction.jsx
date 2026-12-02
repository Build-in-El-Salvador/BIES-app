import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Events from './Events';
import ModerationSheet from '../components/moderation/ModerationSheet';

// Retain the original publishing controls while Satlantis publishing is unavailable.
export default function CalendarAction({ member }) {
    const { pathname } = useLocation();
    const navigate = useNavigate();
    const { t, i18n } = useTranslation();
    const es = i18n.language.startsWith('es');
    const close = () => navigate('/events', { replace: true });
    return <><Events /><ModerationSheet title={t(pathname.endsWith('/propose') ? 'events.proposals.propose' : 'events.proposals.addEvent')} onClose={close}>
        <p className="mod-muted">{member
            ? (es ? 'La publicación en Satlantis estará disponible cuando BIES tenga acceso de organizador desde la app.' : 'Publishing to Satlantis will be available when BIES has organizer access from the app.')
            : (es ? 'Se necesita una membresía de BIES para publicar eventos.' : 'A BIES membership is required to publish events.')}</p>
        <button className="mod-button primary" onClick={close}>{t('events.detail.back')}</button>
    </ModerationSheet></>;
}
