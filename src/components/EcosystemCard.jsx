import { ChevronRight, GripVertical } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import AppGlyph from './AppGlyph';
import { ticketsOnly } from '../utils/storeBuild';

const homeCopy = {
    community: 'community', events: 'events', farms: 'farms', trusted: 'businesses',
    talent: 'talent', opportunities: 'opportunities',
};

export function cardTitleKey(page) {
    const key = homeCopy[page.id];
    return key ? 'home.cards.' + key + '.title' : page.labelKey;
}

// In the store apps the wallet is Tickets (utils/storeBuild.js).
const descriptionKey = (page) => 'hub.descriptions.' + (page.id === 'wallet' && ticketsOnly() ? 'tickets' : page.id);

export function EcosystemCardContents({ page, editing = false, descriptionId }) {
    const { t } = useTranslation();
    const key = homeCopy[page.id];
    return <>
        <AppGlyph page={page} />
        <span className="home-card-text">
            <span className="home-card-title">{t(cardTitleKey(page))}</span>
            <span id={descriptionId} className="home-card-desc">{t(key ? 'home.cards.' + key + '.desc' : descriptionKey(page))}</span>
        </span>
        <span className={editing ? 'hub-card-grip' : 'home-card-go'} aria-hidden="true">
            {editing ? <GripVertical size={20} /> : <ChevronRight size={20} strokeWidth={2.75} />}
        </span>
    </>;
}
