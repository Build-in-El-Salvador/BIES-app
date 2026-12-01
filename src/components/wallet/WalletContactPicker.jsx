import { useEffect, useState } from 'react';
import { Search, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Avatar from '../Avatar';
import InitialAvatar from '../InitialAvatar';
import { satlantisWalletApi } from '../../services/api';
import { Btn, Empty, Row, SearchField } from '../../design/kit';
import '../../design/areas/wallet.css';
import './WalletContacts.css';

const searchable = value => value.toLocaleLowerCase().normalize('NFD').replace(/\p{Mark}/gu, '');

/**
 * Payment contacts (the design study's walletContacts): BIES friends who
 * share a Lightning receiving address, as person rows. `page`: the member
 * app's page, whose app bar back key closes it; otherwise a Back button.
 */
export default function WalletContactPicker({ owner, onSelect, onBack, page = false }) {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [contacts, setContacts] = useState(null);
    const [error, setError] = useState(false);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let active = true;
        setContacts(null);
        setError(false);
        satlantisWalletApi.contacts(owner).then(({ contacts: people }) => {
            if (active) setContacts(people);
        }).catch(() => {
            if (active) setError(true);
        });
        return () => { active = false; };
    }, [owner, attempt]);

    const matches = contacts
        ?.filter(contact => searchable(contact.name).includes(searchable(query.trim())))
        .sort((a, b) => a.name.localeCompare(b.name));

    return <div className="wa-contacts">
        <SearchField value={query} onChange={setQuery} placeholder={t('wa.send.findMember')} />
        {error ? <Empty icon={Users} title={t('wallet.contacts.loadFailed', 'Could not load your wallet contacts.')}>
            <Btn block variant="secondary" onClick={() => setAttempt(attempt + 1)}>{t('wa.events.retry')}</Btn>
        </Empty> : !contacts ? <p className="lk-meta" role="status">{t('wallet.contacts.loading', 'Loading contacts…')}</p>
            : matches.length === 0 ? (contacts.length
                ? <Empty icon={Search} title={t('wa.send.noMatch')}>{t('wa.send.noMatchBody')}</Empty>
                : <Empty icon={Users} title={t('wa.send.noContacts')}>{t('wallet.contacts.empty', 'Friends appear here when they share a Lightning receiving address.')}</Empty>)
            : <div className="lk-list">
                {matches.map(contact => <Row key={contact.id} title={contact.name} meta={contact.address} onClick={() => onSelect(contact)}
                    lead={<span className="lk-avatar"><Avatar src={contact.avatar} size={38} fallback={<InitialAvatar name={contact.name} />} /></span>} />)}
            </div>}
        {!page && <Btn block variant="secondary" data-swipe-back="" onClick={onBack}>{t('common.back', 'Back')}</Btn>}
    </div>;
}
