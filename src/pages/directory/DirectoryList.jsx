import React, { useState, useEffect, useRef } from 'react';
import { cachedList, rememberList } from '../../utils/listCache';
import { directoryKey, directoryPage, directoryRequest, joinPages, listOf, morePages } from '../../utils/listRequests';
import useVisitState from '../../hooks/useVisitState';
import { directorySorts, sortOf } from '../../utils/listSorts';
import { useTranslation } from 'react-i18next';
import { Search, Bookmark } from 'lucide-react';
import { directoryApi } from '../../services/api';
import { ArtCard, Empty, PageTitle, SearchField, Seg } from '../../design/kit';
import { normalize } from '../discovery/memberCatalog';
import { BrowseFilterSheet, ListArt } from './listingParts';
import { categoryLabel, sectionCategories } from '../../components/directory/categories';
import { PRODUCE_KINDS, produceKind } from './produceIcons';

const FARM_PRACTICES = [
    { id: 'regenerative', tKey: 'directory.practices.regenerative' },
    { id: 'rotational-grazing', tKey: 'directory.practices.rotationalGrazing' },
    { id: 'no-gmo-feed', tKey: 'directory.practices.noGmoFeed' },
    { id: 'animal-welfare', tKey: 'directory.practices.animalWelfare' },
];

/**
 * Services, Dining or Farms, as the design study's listing list: the title
 * with its filter and add keys, the search, All / Saved, then one art card
 * per listing (what it is · where · its badges). The filter sheet has the
 * location, the category (a farm's produce, a venue's type), the sort and
 * the app's own switches. Highest Trust Score first.
 *
 * @param {'FARM'|'PROVIDER'} type
 */
const DirectoryList = ({ type = 'FARM', section }) => {
    const { t } = useTranslation();
    const isFarm = type === 'FARM';

    // What the page shows, as Back brings it back (hooks/useVisitState.js):
    // the same list, at the same place. A new visit, or the other directory,
    // starts afresh.
    const [searchQuery, setSearchQuery] = useVisitState('directory.search', '');
    const [filtersOpen, setFiltersOpen] = useVisitState('directory.filtersOpen', false);

    // Farm filters
    const [selectedPractices, setSelectedPractices] = useVisitState('directory.practices', []);
    // Shared / provider filters
    const [certifiedOnly, setCertifiedOnly] = useVisitState('directory.certified', false);
    const [btcOnly, setBtcOnly] = useVisitState('directory.btc', false);
    const [category, setCategory] = useVisitState('directory.category', '');
    const [produce, setProduce] = useVisitState('directory.produce', ''); // FARM: a PRODUCE_KINDS key
    const [savedOnly, setSavedOnly] = useVisitState('directory.saved', false); // the member's saved listings
    const [place, setPlace] = useVisitState('directory.place', ''); // a place typed or picked in the filter sheet
    // Top rated (''), or another order the directory offers (utils/listSorts.js).
    const sorts = directorySorts(type);
    const [sortChoice, setSort] = useVisitState('directory.sort', '');
    const sort = sortOf(sorts, sortChoice);

    // The list for these filters, 50 at a time: more as its end comes near.
    // A list shown before (or fetched ahead by the bottom bar) is there from
    // the first frame, as far as it was scrolled, not a frame of spinner first.
    const request = directoryRequest({ type, section, search: searchQuery, category, saved: savedOnly, sort });
    const key = directoryKey(request);
    const firstSeen = () => cachedList(key);
    const [listings, setListings] = useState(() => firstSeen()?.listings || []);
    const [pages, setPages] = useState(() => firstSeen()?.pages || 1);
    const [hasMore, setHasMore] = useState(() => firstSeen()?.hasMore || false);
    const [loading, setLoading] = useState(() => !firstSeen());
    const [loadingMore, setLoadingMore] = useState(false);
    // A list shown from memory while it's asked for again: no next page until
    // that answer is in, or it would put the list back as it was.
    const [refreshing, setRefreshing] = useState(false);
    // The current list's number: an answer for an earlier one is dropped.
    const listRequest = useRef(0);

    // Fetch listings. Only typing in search waits (300 ms after the last key,
    // as Discover does); opening the page or tapping a filter loads at once.
    // A list shown before appears at once (utils/listCache.js) and is then
    // refreshed, as many pages as it had, so Back finds its place in it; a
    // new one shows the spinner.
    const lastSearch = useRef(searchQuery);
    useEffect(() => {
        const typing = searchQuery !== lastSearch.current;
        lastSearch.current = searchQuery;
        const seen = cachedList(key);
        if (seen) {
            setListings(seen.listings);
            setPages(seen.pages);
            setHasMore(seen.hasMore);
            setLoading(false);
        } else {
            setLoading(true);
        }
        setLoadingMore(false);
        setRefreshing(!!seen);
        const id = ++listRequest.current;
        const upTo = seen?.pages || 1;
        const fetchListings = async () => {
            try {
                const answers = await Promise.all(
                    Array.from({ length: upTo }, (_, i) => directoryApi.list(directoryPage(request, i + 1))),
                );
                const found = joinPages(answers.map(listOf));
                const more = morePages(answers[answers.length - 1], upTo);
                rememberList(key, { listings: found, pages: upTo, hasMore: more });
                if (id !== listRequest.current) return;
                setListings(found);
                setPages(upTo);
                setHasMore(more);
            } catch {
                if (id === listRequest.current && !seen) {
                    setListings([]);
                    setHasMore(false);
                }
            } finally {
                if (id === listRequest.current) {
                    setLoading(false);
                    setRefreshing(false);
                }
            }
        };
        const debounce = setTimeout(fetchListings, typing && !seen ? 300 : 0);
        return () => clearTimeout(debounce);
    }, [key]);

    // The next page once the end of the list comes near the screen. One that
    // fails stops the list there (until the page is opened again), rather
    // than asking again and again.
    const loadMore = async () => {
        const id = listRequest.current;
        const next = pages + 1;
        setLoadingMore(true);
        try {
            const answer = await directoryApi.list(directoryPage(request, next));
            if (id !== listRequest.current) return;
            const found = joinPages([listings, listOf(answer)]);
            const more = morePages(answer, next);
            rememberList(key, { listings: found, pages: next, hasMore: more });
            setListings(found);
            setPages(next);
            setHasMore(more);
        } catch {
            if (id === listRequest.current) setHasMore(false);
        } finally {
            if (id === listRequest.current) setLoadingMore(false);
        }
    };
    const loadMoreRef = useRef(loadMore);
    loadMoreRef.current = loadMore;
    const listEnd = useRef(null);
    useEffect(() => {
        const end = listEnd.current;
        if (!end || !hasMore || loading || loadingMore || refreshing) return undefined;
        const observer = new IntersectionObserver(([entry]) => {
            if (entry.isIntersecting) loadMoreRef.current();
        }, { rootMargin: '600px 0px' });
        observer.observe(end);
        return () => observer.disconnect();
    }, [hasMore, loading, loadingMore, refreshing, pages, key]);

    // Client-side filtering (minimal drawer for now)
    const filtered = listings.filter((l) => {
        if (certifiedOnly && !l.isCertified) return false;
        if (isFarm) {
            if (produce && !(l.products || []).some((p) => produceKind(p) === produce)) return false;
            if (selectedPractices.length > 0) {
                const practices = l.practices || [];
                if (!selectedPractices.some((p) => practices.includes(p))) return false;
            }
        } else {
            if (btcOnly && !l.btcAccepted) return false;
        }
        return true;
    });

    const dining = section === 'dining';
    const health = section === 'health';
    const kindKey = dining || health ? section : isFarm ? 'farms' : 'services';
    const placeKey = normalize(place);
    const shown = filtered.filter((l) => !placeKey || normalize(l.location).includes(placeKey));
    const places = [...new Set(listings.map((l) => (l.location || '').trim()).filter(Boolean))].sort();
    // The facet in the filter sheet: produce for farms, venue type for dining,
    // the kind of place for health, else category.
    const facet = isFarm
        ? { label: t('lkd.list.produce'), options: PRODUCE_KINDS.map((k) => [k, t(`directory.produce.${k}`)]) }
        : { label: t(dining ? 'lkd.list.venueType' : health ? 'lkd.list.healthType' : 'lkd.list.category'), options: sectionCategories(section).map((c) => [c, categoryLabel(t, c)]) };
    const checks = isFarm
        ? [...FARM_PRACTICES.map((p) => ({ key: p.id, label: t(p.tKey) })), { key: 'certified', label: t('directory.certifiedOnly') }]
        : [{ key: 'btc', label: t('directory.acceptsBitcoin') }, { key: 'certified', label: t('directory.certifiedOnly') }];
    const filterValue = {
        place, facet: isFarm ? produce : category, sort, certified: certifiedOnly, btc: btcOnly,
        ...Object.fromEntries(FARM_PRACTICES.map((p) => [p.id, selectedPractices.includes(p.id)])),
    };
    const applyFilters = (v) => {
        setPlace(v.place.trim());
        if (isFarm) {
            setProduce(v.facet);
            setSelectedPractices(FARM_PRACTICES.filter((p) => v[p.id]).map((p) => p.id));
        } else {
            setCategory(v.facet);
            setBtcOnly(!!v.btc);
        }
        setCertifiedOnly(!!v.certified);
        setSort(v.sort);
        setFiltersOpen(false);
    };
    const filtering = !!(place || (isFarm ? produce || selectedPractices.length : category || btcOnly) || certifiedOnly || sort);
    // The study's one line: what it is, where, and its badges.
    const meta = (l) => [
        isFarm ? (l.products || []).map((p) => p?.label || p).filter(Boolean).slice(0, 3).join(', ')
            : l.category ? categoryLabel(t, l.category) : '',
        l.location,
        l.verifiedOwner && t('lkd.list.memberVerified'),
        l.isCertified && t('lkd.list.trusted'),
    ].filter(Boolean).join(' · ');
    const basePath = isFarm ? '/farms' : '/trusted';
    const title = dining ? t('luma.dining') : health ? t('luma.health') : isFarm ? t('pageTitles.farmDirectory') : t('pageTitles.certifiedDirectory');

    return (
        <div className="lk-page lkd-list">
            <PageTitle title={title}
                filter={{ label: t('lkd.filters.label', { name: title }), active: filtering, expanded: filtersOpen, onClick: () => setFiltersOpen(true) }}
                add={{ label: t(`lkd.list.${kindKey}.add`), to: dining || health ? `/${section}/new` : isFarm ? '/farms/new' : '/trusted/new' }} />
            <SearchField value={searchQuery} onChange={setSearchQuery} placeholder={t(`lkd.list.${kindKey}.search`)} />
            <Seg items={[['all', t('lkd.list.all')], ['saved', t('lkd.list.saved')]]} value={savedOnly ? 'saved' : 'all'}
                label={title} onChange={(v) => setSavedOnly(v === 'saved')} />

            {filtersOpen && <BrowseFilterSheet value={filterValue} places={places} facet={facet} checks={checks}
                sorts={sorts.map((v) => [v, t(`sort.directory.${v || 'usual'}`)])}
                onApply={applyFilters} onClose={() => setFiltersOpen(false)} />}

            {/* While a filter here has matched none of the pages so far, the next pages are still to look through. */}
            {loading || (shown.length === 0 && hasMore) ? <p className="lk-status" role="status">{t('lkd.list.loading')}</p>
                : shown.length > 0 ? <div className="lk-stack">
                    {shown.map((l) => <ArtCard key={l.id} to={`${basePath}/${l.id}`} state={{ preview: l }}
                        art={<ListArt photo={l.photo || l.photos?.[0]} frame={l.photo ? l.thumbFrame : ''} />} title={l.name} meta={meta(l)} />)}
                </div>
                    : searchQuery || filtering ? <Empty icon={Search} title={t('lkd.list.noMatches')}>{t('lkd.list.noMatchesHint')}</Empty>
                        : savedOnly ? <Empty icon={Bookmark} title={t('lkd.list.noSaved')}>{t('lkd.list.noSavedHint')}</Empty>
                            : <Empty icon={Bookmark} title={t('lkd.list.noneYet')}>{t('lkd.list.noneYetHint')}</Empty>}
            {loadingMore && <p className="lkd-more" role="status">{t('lkd.list.loading')}</p>}
            {hasMore && !loading && <div ref={listEnd} aria-hidden="true" />}
        </div>
    );
};

export default DirectoryList;
