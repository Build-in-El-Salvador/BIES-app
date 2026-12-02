import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Bookmark, Search, ShoppingBag, Store } from 'lucide-react';
import { nostrService } from '../../services/nostrService';
import { marketplaceApi } from '../../services/api';
import { MARKETPLACE_CATEGORIES, isBlocked } from '../../utils/nip99';
import { useAuth } from '../../context/AuthContext';
import { useBlocks, useMuted } from '../../hooks/useBlocks';
import { formatListingPrice, isSensitiveListing, marketCategoryLabel } from '../../components/marketplace/MarketListingCard';
import { ArtCard, Empty, PageTitle, SearchField, Seg } from '../../design/kit';
import { normalize } from '../discovery/memberCatalog';
import { BrowseFilterSheet } from '../directory/listingParts';

// MARKETPLACE_CATEGORIES is a list of lowercase slugs (see utils/nip99)
const CATEGORY_SLUGS = (MARKETPLACE_CATEGORIES || [])
    .map((c) => (typeof c === 'string' ? c : c?.id || c?.slug))
    .filter(Boolean);

/**
 * The Marketplace (NIP-99 / Shopstr-compatible) as the design study's
 * listing list: the title with its filter and add keys, "Search
 * marketplace", All / Saved (the member's bookmarks), then one art card per
 * listing (price · category · place). The filter sheet has the location,
 * category, BIES or everywhere, the sort, only mine and sold ones.
 */
const MarketplaceList = () => {
    const [filtersOpen,setFiltersOpen] = useState(false);
    const { t } = useTranslation();
    const { user } = useAuth();
    const myPubkey = user?.nostrPubkey || '';

    const [scope, setScope] = useState('bies'); // private relay is spam-free
    const [myOnly, setMyOnly] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedCategories, setSelectedCategories] = useState([]);
    const [showSold, setShowSold] = useState(false);

    const [listings, setListings] = useState([]);
    // { pubkeys: [...], addresses: [...] } from GET /marketplace/blocklist
    const [blocklist, setBlocklist] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);

    // Search + category filters are client-side; only scope changes refetch.
    useEffect(() => {
        let cancelled = false;
        (async () => {
            setLoading(true);
            setLoadError(false);
            try {
                const params = myOnly
                    ? { scope: 'global', authors: [myPubkey], limit: 100 }
                    : { scope, limit: 100 };
                const [result, blRes] = await Promise.all([
                    nostrService.fetchMarketplaceListings(params),
                    marketplaceApi.blocklist().catch(() => null),
                ]);
                if (cancelled) return;
                const bl = blRes?.data || blRes;
                setBlocklist(bl && typeof bl === 'object' && !Array.isArray(bl) ? bl : null);
                setListings(Array.isArray(result) ? result : []);
            } catch {
                if (!cancelled) {
                    setListings([]);
                    setLoadError(true);
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [scope, myOnly, myPubkey]);

    // Sellers this member blocked (or muted, when they aren't BIES members).
    const blocks = useBlocks();
    const muted = useMuted();
    const q = searchQuery.trim().toLowerCase();
    const filtered = listings.filter((l) => {
        if (isBlocked(l, blocklist)) return false;
        if (blocks.pubkeys.has(l.pubkey) || muted.has(l.pubkey)) return false;
        // Sellers always see their own sold items (so they can reactivate them)
        if (!showSold && !myOnly && l.status === 'sold') return false;
        if (selectedCategories.length > 0
            && !(l.categories || []).some((c) => selectedCategories.includes(c))) return false;
        if (q) {
            const hay = `${l.title || ''} ${l.summary || ''} ${(l.categories || []).join(' ')}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });

    // Saved (the study's All / Saved): the member's bookmarked listings.
    const [savedOnly, setSavedOnly] = useState(false);
    const [saved, setSaved] = useState(null);
    useEffect(() => {
        if (!savedOnly || saved) return undefined;
        let cancelled = false;
        marketplaceApi.savedList()
            .then((r) => { if (!cancelled) setSaved(new Set(r?.saved || [])); })
            .catch(() => { if (!cancelled) setSaved(new Set()); });
        return () => { cancelled = true; };
    }, [savedOnly, saved]);
    const [place, setPlace] = useState('');
    const [sort, setSort] = useState('');
    const placeKey = normalize(place);
    const shown = filtered.filter((l) => (!savedOnly || saved?.has(l.naddr)) && (!placeKey || normalize(l.location).includes(placeKey)));
    if (sort === 'name') shown.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    const places = [...new Set(listings.map((l) => (l.location || '').trim()).filter(Boolean))].sort();
    const title = t('marketplace.title');
    const filtering = !!(q || place || selectedCategories.length || myOnly || showSold || scope !== 'bies' || sort);
    const applyFilters = (v) => {
        setPlace(v.place.trim());
        setSelectedCategories(v.facet ? [v.facet] : []);
        setScope(v.scope || 'bies');
        setMyOnly(!!v.mine);
        setShowSold(!!v.sold);
        setSort(v.sort);
        setFiltersOpen(false);
    };
    // The study's one line: price · category · where; sold ones say so.
    const meta = (l) => [formatListingPrice(l.price), (l.categories || [])[0] && marketCategoryLabel(t, l.categories[0]), l.location,
        l.status === 'sold' && t('lkd.market.sold')].filter(Boolean).join(' · ');

    return (
        <div className="lk-page lkd-list">
            <PageTitle title={title}
                filter={{ label: t('lkd.filters.label', { name: title }), active: !!(place || selectedCategories.length || myOnly || showSold || scope !== 'bies' || sort), expanded: filtersOpen, onClick: () => setFiltersOpen(true) }}
                add={{ label: t('lkd.market.add'), to: '/market/new' }} />
            <SearchField value={searchQuery} onChange={setSearchQuery} placeholder={t('lkd.market.search')} />
            <Seg items={[['all', t('lkd.list.all')], ['saved', t('lkd.list.saved')]]} value={savedOnly ? 'saved' : 'all'}
                label={title} onChange={(v) => { setSavedOnly(v === 'saved'); if (v === 'saved') setSaved(null); }} />

            {filtersOpen && <BrowseFilterSheet places={places}
                value={{ place, facet: selectedCategories[0] || '', scope: scope === 'bies' ? '' : scope, sort, mine: myOnly, sold: showSold }}
                facet={{ label: t('lkd.list.category'), options: CATEGORY_SLUGS.map((c) => [c, marketCategoryLabel(t, c)]) }}
                facets={[{ key: 'scope', label: t('lkd.market.from'), all: t('marketplace.scopeBies'), options: [['global', t('marketplace.scopeGlobal')]] }]}
                sorts={[['', t('lkd.market.newest')], ['name', t('lkd.market.name')]]}
                checks={[
                    ...(myPubkey ? [{ key: 'mine', label: t('marketplace.myListings') }] : []),
                    { key: 'sold', label: t('marketplace.showSold') },
                ]}
                onApply={applyFilters} onClose={() => setFiltersOpen(false)} />}

            {loading || (savedOnly && !saved) ? <p className="lk-status" role="status">{t('lkd.list.loading')}</p>
                : loadError ? <Empty icon={Store} title={t('lkd.market.failed')}>{t('lkd.market.failedHint')}</Empty>
                    : shown.length > 0 ? <div className="lk-stack">
                        {shown.map((l) => <ArtCard key={l.naddr || l.id} to={`/market/${l.naddr}`}
                            art={<span className={'lk-art' + (isSensitiveListing(l) ? ' lkd-blur' : '')}>{(l.images || [])[0] ? <img src={l.images[0]} alt="" loading="lazy" /> : <span className="lkd-art-blank" />}</span>}
                            title={l.title || t('lkd.market.untitled')} meta={meta(l)} />)}
                    </div>
                        : savedOnly ? <Empty icon={Bookmark} title={t('lkd.list.noSaved')}>{t('lkd.market.noSavedHint')}</Empty>
                            : filtering ? <Empty icon={Search} title={t('lkd.list.noMatches')}>{t('lkd.list.noMatchesHint')}</Empty>
                                : <Empty icon={ShoppingBag} title={t('lkd.market.none')}>{t('lkd.list.noneYetHint')}</Empty>}
        </div>
    );
};

export default MarketplaceList;
