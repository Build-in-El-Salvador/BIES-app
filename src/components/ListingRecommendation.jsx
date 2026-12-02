import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { coursesApi, directoryApi, marketplaceApi, projectsApi, talentApi } from '../services/api';
import { nostrService } from '../services/nostrService';
import { isBlocked } from '../utils/nip99';
import { DINING } from './directory/categories';
import { publicUrl } from '../utils/publicUrl';
import ModerationSheet from './moderation/ModerationSheet';

export default function ListingRecommendation({ onChoose, onClose }) {
    const { t } = useTranslation();
    const { flags } = useFeatureFlags();
    const [query, setQuery] = useState('');
    const [rows, setRows] = useState([]);
    const [status, setStatus] = useState('');
    useEffect(() => {
        const search = query.trim();
        let current = true;
        setRows([]);
        if (!search) {
            setStatus('');
            return;
        }
        setStatus('loading');
        const timer = setTimeout(async () => {
            const options = { search, limit: 12 };
            const sources = [
                [
                    'directories',
                    () => directoryApi.list(options),
                    (r) => (r.type === 'FARM' ? 'farms' : 'trusted'),
                ],
                ['talent', () => talentApi.list(options), () => 'talents'],
                ['projects', () => projectsApi.list(options), () => 'opportunities'],
                ['courses', () => coursesApi.list(options), () => 'courses'],
                [
                    'marketplace',
                    async () => {
                        const [listings, blocked] = await Promise.all([
                            nostrService.fetchMarketplaceListings({ scope: 'bies', limit: 100 }),
                            marketplaceApi.blocklist(),
                        ]);
                        return listings.filter(
                            (item) => item.status !== 'sold' && !isBlocked(item, blocked.data || blocked),
                        );
                    },
                    () => 'market',
                ],
            ].filter(([flag]) => flags[flag] !== false);
            const found = await Promise.allSettled(
                sources.map(async ([feature, fetch, path]) => {
                    const data = await fetch();
                    const items = Array.isArray(data) ? data : data.data || data.courses || [];
                    return items
                        .filter((item) => {
                            if (feature !== 'directories') return true;
                            const section =
                                item.type === 'FARM'
                                    ? 'farms'
                                    : DINING.includes(item.category)
                                      ? 'dining'
                                      : 'services';
                            return flags[section] !== false;
                        })
                        .filter((item) =>
                            (item.title || item.name || '')
                                .toLocaleLowerCase()
                                .includes(search.toLocaleLowerCase()),
                        )
                        .slice(0, 12)
                        .map((item) => ({
                            title: item.title || item.name,
                            path: '/' + path(item) + '/' + encodeURIComponent(item.naddr || item.id),
                        }));
                }),
            );
            if (current) {
                setRows(found.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])));
                setStatus(found.length && found.every((r) => r.status === 'rejected') ? 'failed' : 'ready');
            }
        }, 250);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [query, flags]);
    return (
        <ModerationSheet title={t('luma.recommend')} onClose={onClose}>
            <input
                type="search"
                autoFocus
                className="luma-contact-search"
                aria-label={t('luma.findListing')}
                placeholder={t('luma.findListing')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
            />
            {rows.map((row) => (
                <button
                    className="community-menu-item"
                    key={row.path}
                    onClick={() => onChoose(row.title + ' ' + publicUrl(row.path))}
                >
                    {row.title}
                </button>
            ))}
            {!!query && !rows.length && (
                <p role="status">
                    {status === 'loading'
                        ? t('common.loading')
                        : status === 'failed'
                          ? t('common.error')
                          : t('luma.noMatches')}
                </p>
            )}
        </ModerationSheet>
    );
}
