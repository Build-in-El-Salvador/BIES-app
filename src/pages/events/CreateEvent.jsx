import { useTranslation } from 'react-i18next';
import { CalendarDays, Lightbulb, MessageCircle, Mountain, Users } from 'lucide-react';
import { PageTitle, Row } from '../../design/kit';
import '../../design/areas/events.css';

/**
 * The kinds of event a member can create (the design study's eventPublish).
 * Each opens the event form with its kind chosen; "Propose a meetup" opens
 * the proposal form. (Cowork was retired on 1 Dec 2026.)
 */
export const EVENT_KINDS = [
    { id: 'social', category: 'NETWORKING', icon: Users, tone: 'rose' },
    { id: 'workshop', category: 'WORKSHOP', icon: Lightbulb, tone: 'fig' },
    { id: 'outing', category: 'EXCURSION', icon: Mountain, tone: 'leaf' },
    { id: 'other', category: 'OTHER', icon: CalendarDays, tone: 'sky' },
];
/** The kind a form was opened with (?kind=…), or none. */
export const kindOf = (search) => EVENT_KINDS.find((k) => k.id === new URLSearchParams(search).get('kind')) || null;
/** The chooser's kind for an event's category (an older event's own category has none). */
export const kindForCategory = (category) => EVENT_KINDS.find((k) => k.category === category) || null;

export default function CreateEvent() {
    const { t } = useTranslation();
    return <main className="lk-page lke-page">
        <PageTitle title={t('lk.discovery.createEvent')} lede={t('lke.kinds.lede')} />
        <div className="lke-kind-list">
            {EVENT_KINDS.map((k) => <Row key={k.id} to={'/events/create?kind=' + k.id} icon={k.icon} tone={k.tone}
                title={t('lke.kinds.' + k.id)} meta={t('lke.kinds.' + k.id + 'Hint')} />)}
            <Row to="/events/propose" icon={MessageCircle} tone="gold" title={t('lke.kinds.proposal')} meta={t('lke.kinds.proposalHint')} />
        </div>
    </main>;
}
