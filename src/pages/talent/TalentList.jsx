import React, { useState, useEffect } from 'react';
import { cachedList, rememberList } from '../../utils/listCache';
import useVisitState from '../../hooks/useVisitState';
import { TALENT_SORTS, sortOf } from '../../utils/listSorts';
import { useTranslation } from 'react-i18next';
import { Bookmark, Search } from 'lucide-react';
import { discoveryApi, talentApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { TALENT_CATEGORIES, WORK_TYPES, coverOf } from '../../components/talent/talentOptions';
import { ArtCard, Empty, PageTitle, SearchField, Seg } from '../../design/kit';
import { usePageCrumb } from '../../design/chrome';
import { normalize } from '../discovery/memberCatalog';
import { BrowseFilterSheet, ListArt } from '../directory/listingParts';
import { squareOf } from '../../utils/coverFrame';

/**
 * BIES Talents (the Talent Pool) as the design study's listing list: the
 * title with its filter and add keys, the search, All / Saved, then one art
 * card per talent (its cover or first work photo, what it is, where).
 * Members taking on work first. The filter sheet has the location, the
 * kind of talent and of work, the sort, and "Only mine", available now,
 * works remotely and accepts bitcoin.
 */
const TalentList = () => {
    const { t } = useTranslation();
    const { user } = useAuth();
    // The list is the Talent Pool, as its title; its talents are in Talents.
    usePageCrumb('pageTitles.talent');

    // What the page shows, as Back brings it back (hooks/useVisitState.js):
    // the same list, at the same place. A new visit starts afresh.
    const [searchQuery, setSearchQuery] = useVisitState('talents.search', '');
    const [filtersOpen, setFiltersOpen] = useVisitState('talents.filtersOpen', false);
    const [category, setCategory] = useVisitState('talents.category', '');
    const [mineOnly, setMineOnly] = useVisitState('talents.mine', false);
    const [availableOnly, setAvailableOnly] = useVisitState('talents.available', false);
    const [remoteOnly, setRemoteOnly] = useVisitState('talents.remote', false);
    const [btcOnly, setBtcOnly] = useVisitState('talents.btc', false);
    const [workType, setWorkType] = useVisitState('talents.workType', '');
    const [savedOnly, setSavedOnly] = useVisitState('talents.saved', false);
    const [place, setPlace] = useVisitState('talents.place', '');
    // Members taking on work first (''), or another order (utils/listSorts.js).
    const [sortChoice, setSort] = useVisitState('talents.sort', '');
    const sort = sortOf(TALENT_SORTS, sortChoice);

    const params = { limit: 50 };
    if (searchQuery) params.search = searchQuery;
    if (category) params.category = category;
    if (mineOnly && user?.id) params.userId = user.id;
    if (availableOnly) params.available = 'true';
    if (remoteOnly) params.remote = 'true';
    if (btcOnly) params.btc = 'true';
    if (workType) params.workType = workType;
    if (sort) params.sort = sort;
    const key = `talent:${JSON.stringify(params)}`;
    // A list shown before, from the first frame (utils/listCache.js).
    const [talents, setTalents] = useState(() => cachedList(key) || []);
    const [loading, setLoading] = useState(() => !cachedList(key));

    // Fetch talent (same 300ms debounce pattern as the directories). An answer
    // that arrives after the search or filters changed again is dropped.
    useEffect(() => {
        let current = true;
        // A list shown before appears at once (utils/listCache.js) and is then
        // refreshed; a new one shows the spinner.
        const seen = cachedList(key);
        if (seen) {
            setTalents(seen);
            setLoading(false);
        } else {
            setLoading(true);
        }
        const fetchTalent = async () => {
            try {
                const result = await talentApi.list(params);
                const found = Array.isArray(result?.data) ? result.data : [];
                rememberList(key, found);
                if (current) setTalents(found);
            } catch {
                if (current && !seen) setTalents([]);
            } finally {
                if (current) setLoading(false);
            }
        };
        const debounce = setTimeout(fetchTalent, seen ? 0 : 300);
        return () => {
            current = false;
            clearTimeout(debounce);
        };
    }, [key]);

    // Saved (the study's All / Saved): the member's bookmarks among these.
    const [saved, setSaved] = useState(null);
    const ids = talents.map((x) => x.id).join(',');
    useEffect(() => {
        if (!savedOnly || !talents.length) { setSaved(null); return undefined; }
        let current = true;
        discoveryApi.state(talents.slice(0, 80).map((x) => ({ kind: 'talent', id: x.id })))
            .then((r) => { if (current) setSaved(new Set(Object.entries(r?.items || {}).filter(([, v]) => v.saved).map(([k]) => k.slice(7)))); })
            .catch(() => { if (current) setSaved(new Set()); });
        return () => { current = false; };
    }, [savedOnly, ids]);
    const placeKey = normalize(place);
    const shown = talents.filter((x) => (!savedOnly || saved?.has(x.id)) && (!placeKey || normalize(x.location).includes(placeKey)));
    const places = [...new Set(talents.map((x) => (x.location || '').trim()).filter(Boolean))].sort();
    const filtering = !!(searchQuery || place || category || mineOnly || availableOnly || remoteOnly || btcOnly || workType || sort);
    const applyFilters = (v) => {
        setPlace(v.place.trim());
        setCategory(v.facet);
        setWorkType(v.workType);
        setSort(v.sort);
        setMineOnly(!!v.mine);
        setAvailableOnly(!!v.available);
        setRemoteOnly(!!v.remote);
        setBtcOnly(!!v.btc);
        setFiltersOpen(false);
    };
    const title = t('pageTitles.talent');
    const meta = (x) => [x.category ? t(`talent.categories.${x.category}`, { defaultValue: '' }) : (x.skills || []).slice(0, 2).join(', '), x.location].filter(Boolean).join(' · ');

    return (
        <div className="lk-page lkd-list">
            <PageTitle title={title}
                filter={{ label: t('lkd.filters.label', { name: title }), active: !!(place || category || mineOnly || availableOnly || remoteOnly || btcOnly || workType || sort), expanded: filtersOpen, onClick: () => setFiltersOpen(true) }}
                add={{ label: t('lkd.talent.add'), to: '/talents/new' }} />
            <SearchField value={searchQuery} onChange={setSearchQuery} placeholder={t('lkd.talent.search')} />
            <Seg items={[['all', t('lkd.list.all')], ['saved', t('lkd.list.saved')]]} value={savedOnly ? 'saved' : 'all'}
                label={title} onChange={(v) => setSavedOnly(v === 'saved')} />

            {filtersOpen && <BrowseFilterSheet places={places}
                value={{ place, facet: category, workType, sort, mine: mineOnly, available: availableOnly, remote: remoteOnly, btc: btcOnly }}
                facet={{ label: t('lkd.list.category'), options: TALENT_CATEGORIES.map((c) => [c, t(`talent.categories.${c}`)]) }}
                facets={[{ key: 'workType', label: t('talent.filters.workType'), all: t('talent.filters.anyWork'), options: WORK_TYPES.map((w) => [w, t(`talent.workTypes.${w}`)]) }]}
                sorts={TALENT_SORTS.map((s) => [s, t(`sort.talent.${s || 'usual'}`)])}
                checks={[
                    ...(user?.id ? [{ key: 'mine', label: t('lkd.talent.mine') }] : []),
                    { key: 'available', label: t('talent.filters.available') },
                    { key: 'remote', label: t('talent.filters.remote') },
                    { key: 'btc', label: t('talent.filters.btc') },
                ]}
                onApply={applyFilters} onClose={() => setFiltersOpen(false)} />}

            {loading || (savedOnly && talents.length > 0 && !saved) ? <p className="lk-status" role="status">{t('lkd.list.loading')}</p>
                : shown.length > 0 ? <div className="lk-stack">
                    {shown.map((x) => <ArtCard key={x.id} to={`/talents/${x.id}`} state={{ preview: x }}
                        art={<ListArt photo={coverOf(x)} {...squareOf(x, coverOf(x), x.photo)} />} title={x.title} meta={meta(x)} />)}
                </div>
                    : savedOnly ? <Empty icon={Bookmark} title={t('lkd.list.noSaved')}>{t('lkd.talent.noSavedHint')}</Empty>
                        : filtering ? <Empty icon={Search} title={t('lkd.talent.noMatches')}>{t('lkd.talent.noMatchesHint')}</Empty>
                            : <Empty icon={Bookmark} title={t('lkd.talent.none')}>{t('lkd.list.noneYetHint')}</Empty>}
        </div>
    );
};

export default TalentList;
