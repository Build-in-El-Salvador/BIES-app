import { useEffect, useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Avatar from '../Avatar';
import InitialAvatar from '../InitialAvatar';
import { satlantisWalletApi } from '../../services/api';
import './WalletContacts.css';

const searchable = value => value.toLocaleLowerCase().normalize('NFD').replace(/\p{Mark}/gu, '');

export default function WalletContactPicker({ owner, onSelect, onBack }) {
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

    return <div className="wallet-contact-picker">
        <label className="wallet-contact-search">
            <Search size={17} aria-hidden="true" />
            <input type="search" aria-label={t('wallet.contacts.search', 'Search contacts by name')}
                placeholder={t('wallet.contacts.search', 'Search contacts by name')}
                value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        {error ? <div role="alert">
            <p>{t('wallet.contacts.loadFailed', 'Could not load your wallet contacts.')}</p>
            <button type="button" className="sm-btn-ghost" onClick={() => setAttempt(attempt + 1)}>{t('common.tryAgain', 'Retry')}</button>
        </div> : !contacts ? <p role="status">{t('wallet.contacts.loading', 'Loading contacts…')}</p> : matches.length === 0 ? <p role="status">
            {contacts.length ? t('wallet.contacts.noMatch', 'No contacts match that name.')
                : t('wallet.contacts.empty', 'Friends appear here when they share a Lightning receiving address.')}
        </p> : <ul className="wallet-contact-list">
            {matches.map(contact => <li key={contact.id}>
                <button type="button" onClick={() => onSelect(contact)}>
                    <span className="wallet-contact-avatar"><Avatar src={contact.avatar} size={36} fallback={<InitialAvatar name={contact.name} />} /></span>
                    <span className="wallet-contact-identity"><strong>{contact.name}</strong><small>{contact.address}</small></span>
                    <ChevronRight size={16} aria-hidden="true" />
                </button>
            </li>)}
        </ul>}
        <button type="button" className="sm-btn-ghost" data-swipe-back="" onClick={onBack}>{t('common.back', 'Back')}</button>
    </div>;
}
