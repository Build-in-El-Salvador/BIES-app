import React, { useState, useEffect, useRef } from 'react';
import { cachedList, rememberList } from '../../utils/listCache';
import { opportunitiesKey, opportunitiesRequest } from '../../utils/listRequests';
import { opportunitySorts, sortOf } from '../../utils/listSorts';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Search, Bookmark, Lightbulb } from 'lucide-react';
import { projectsApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import {
    OPPORTUNITY_KINDS, INDUSTRIES, STAGES, amountOf, hasField, isOpen, kindsShown, shortDollars, typesShown, isTypeShown,
} from '../../components/opportunities/opportunityOptions';
import { prefetchDetail } from '../../utils/detailCache';
import { opportunityPage } from '../../utils/detailPages';
import { ArtCard, Empty, PageTitle, SearchField, Seg } from '../../design/kit';
import { normalize } from '../discovery/memberCatalog';
import { BrowseFilterSheet, ListArt } from '../directory/listingParts';
import { isNativePlatform } from '../../utils/platform';
import { squareOf } from '../../utils/coverFrame';

/** The amounts the price filter offers, in dollars. */
const AMOUNTS = [10000, 50000, 100000, 250000, 500000, 1000000, 5000000];

// The phone app leaves some types out (config/appScope.js).
const NATIVE = isNativePlatform();
const TYPES = typesShown(NATIVE);

const typeFrom = (value) => (TYPES.includes(value) ? value : '');

/** The search and filters, as the address keeps them; what doesn't fit the type is left out. */
function filtersFrom(params) {
    const type = typeFrom(params.get('type'));
    const mineOnly = params.get('mine') === '1';
    const kind = params.get('kind') || '';
    const stage = params.get('stage') || '';
    const industry = params.get('industry') || '';
    const amount = (key) => (type && amountOf({ type }) && AMOUNTS.map(String).includes(params.get(key)) ? params.get(key) : '');
    return {
        type,
        mineOnly,
        savedOnly: !mineOnly && params.get('saved') === '1',
        kind: type && type !== 'investment' && OPPORTUNITY_KINDS[type].includes(kind) ? kind : '',
        stage: type === 'investment' && STAGES.includes(stage) ? stage : '',
        category: INDUSTRIES.includes(industry) ? industry : '',
        minAmount: amount('min'),
        maxAmount: amount('max'),
        remoteOnly: params.get('remote') === '1' && (!type || hasField(type, 'remote')),
        btcOnly: params.get('btc') === '1' && (!type || hasField(type, 'btcAccepted')),
        query: (params.get('q') || '').slice(0, 100),
        // Newest (''), or another order this type offers (utils/listSorts.js).
        sort: sortOf(opportunitySorts(type), params.get('sort')),
    };
}

/**
 * Opportunities as the design study's listing list: the title with its
 * filter and add keys, the search, All / Saved, then one art card per
 * opportunity (its type, pay or price, where). The filter sheet has the
 * location and type, then what follows the type (a job's hours, a
 * project's stage, a price range), the industry, the sort, and only mine,
 * remote and bitcoin. All of it is in
 * the address (?type=job&kind=part-time&q=…, ?mine=1, ?saved=1, ?sort=closing), so Back, a
 * refresh, the Opportunities tab and a shared link show what they say.
 */
const OpportunityList = () => {
    const { t } = useTranslation();
    const { user } = useAuth();
    const [params, setParams] = useSearchParams();
    const { type, mineOnly, savedOnly, kind, stage, category, minAmount, maxAmount, remoteOnly, btcOnly, query, sort } = filtersFrom(params);

    // What's typed in the search box; it goes into the address after a pause.
    const [searchQuery, setSearchQuery] = useState(query);
    const [filtersOpen, setFiltersOpen] = useState(() => [...params.keys()].some((key) => ['kind', 'stage', 'industry', 'min', 'max', 'remote', 'btc', 'sort'].includes(key)));
    // A list shown before (or fetched ahead by the bottom bar) from the first
    // frame, not a frame of spinner first.
    const firstSeen = () => cachedList(opportunitiesKey(opportunitiesRequest(
        { query, type, kind, stage, category, minAmount, maxAmount, remoteOnly, btcOnly, mineOnly, savedOnly, sort },
        { types: NATIVE ? TYPES : null, userId: user?.id },
    )));
    const [opportunities, setOpportunities] = useState(() => firstSeen() || []);
    const [loading, setLoading] = useState(() => !firstSeen());

    /** Changes the address (in place: no new step for Back): each key set, or taken out when empty. */
    const update = (changes) => setParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, String(value));
            else next.delete(key);
        }
        return next;
    }, { replace: true });
    // For the search box's pause: React Router gives an updater the address of
    // the render that made it, so a chip tapped during the pause would be undone.
    const latestUpdate = useRef(update);
    useEffect(() => { latestUpdate.current = update; });

    // The search box follows the address when something else changes it (the
    // Opportunities tab, Back); what was just typed isn't put back.
    const typed = useRef(query);
    useEffect(() => {
        if (query === typed.current) return;
        typed.current = query;
        setSearchQuery(query);
    }, [query]);
    useEffect(() => {
        if (searchQuery.slice(0, 100) === query) return undefined;
        const pause = setTimeout(() => {
            const value = searchQuery.slice(0, 100);
            typed.current = value.trim() ? value : '';
            latestUpdate.current({ q: typed.current });
        }, 300);
        return () => clearTimeout(pause);
    }, [searchQuery]);

    // What the chosen type can be filtered by (all of them, with no type). An
    // investment goes by its stage and size; its deal shows on its page.

    // Fetch on each change (the search is already paused for). An answer that
    // arrives after the search or filters changed again is dropped.
    useEffect(() => {
        let current = true;
        (async () => {
            const request = opportunitiesRequest(
                { query, type, kind, stage, category, minAmount, maxAmount, remoteOnly, btcOnly, mineOnly, savedOnly, sort },
                { types: NATIVE ? TYPES : null, userId: user?.id },
            );
            // A list shown before appears at once (utils/listCache.js) and is
            // then refreshed; a new one shows the spinner.
            const key = opportunitiesKey(request);
            const seen = cachedList(key);
            if (seen) {
                setOpportunities(seen);
                setLoading(false);
            } else {
                setLoading(true);
            }
            try {
                const result = await projectsApi.list(request);
                const found = (Array.isArray(result?.data) ? result.data : []).filter((o) => isTypeShown(o.type, NATIVE));
                rememberList(key, found);
                if (current) setOpportunities(found);
            } catch {
                if (current && !seen) setOpportunities([]);
            } finally {
                if (current) setLoading(false);
            }
        })();
        return () => { current = false; };
    }, [query, type, kind, stage, category, minAmount, maxAmount, remoteOnly, btcOnly, mineOnly, savedOnly, sort, user?.id]);

    const filterCount = [kind, stage, category, minAmount || maxAmount, remoteOnly, btcOnly].filter(Boolean).length;
    const [place, setPlace] = useState('');
    const placeKey = normalize(place);
    const shown = opportunities.filter((o) => !placeKey || normalize(o.location).includes(placeKey));
    const places = [...new Set(opportunities.map((o) => (o.location || '').trim()).filter(Boolean))].sort();
    const filtering = !!(query || type || mineOnly || filterCount || place || sort);
    const title = t('pageTitles.opportunities');
    const amountOptions = AMOUNTS.map((a) => [String(a), shortDollars(a)]);
    // The facets follow the type picked in the sheet: its kinds, a project's stage, a price.
    const facets = (draft) => {
        const draftType = typeFrom(draft.type);
        const draftKinds = draftType && draftType !== 'investment' ? kindsShown(draftType, NATIVE) : [];
        return [
            { key: 'type', label: t('lkd.opportunity.type'), options: TYPES.map((x) => [x, t(`opportunities.types.${x}`)]) },
            ...(draftKinds.length ? [{ key: 'kind', label: t('lkd.opportunity.kind'), options: draftKinds.map((k) => [k, t(`opportunities.kinds.${draftType}.${k}`)]) }] : []),
            ...(draftType === 'investment' ? [{ key: 'stage', label: t('opportunities.stage'), options: STAGES.map((x) => [x, t(`opportunities.stages.${x}`)]) }] : []),
            { key: 'industry', label: t('opportunities.industry'), options: INDUSTRIES.map((x) => [x, t(`opportunities.industries.${x}`)]) },
            ...(draftType && amountOf({ type: draftType }) ? [
                { key: 'min', label: t('lkd.opportunity.min'), all: t('lkd.opportunity.any'), options: amountOptions },
                { key: 'max', label: t('lkd.opportunity.max'), all: t('lkd.opportunity.any'), options: amountOptions },
            ] : []),
        ];
    };
    const applyFilters = (v) => {
        const nextType = typeFrom(v.type);
        setPlace(v.place.trim());
        update({
            type: nextType,
            kind: nextType && nextType !== 'investment' && OPPORTUNITY_KINDS[nextType].includes(v.kind) ? v.kind : '',
            stage: nextType === 'investment' ? v.stage : '',
            industry: v.industry,
            min: nextType && amountOf({ type: nextType }) ? v.min : '',
            max: nextType && amountOf({ type: nextType }) ? v.max : '',
            remote: v.remote && (!nextType || hasField(nextType, 'remote')) ? '1' : '',
            btc: v.btc && (!nextType || hasField(nextType, 'btcAccepted')) ? '1' : '',
            mine: v.mine ? '1' : '',
            saved: v.mine ? '' : params.get('saved'),
            sort: opportunitySorts(nextType).includes(v.sort) ? v.sort : '',
        });
        setFiltersOpen(false);
    };
    // The study's one line: its type, its pay or price, where; closed ones say so.
    const meta = (o) => {
        const money = o.type === 'job' ? o.pay
            : o.type === 'business-for-sale' && o.price ? t('opportunities.card.asking', { amount: shortDollars(o.price) })
                : o.type === 'program' && o.price ? t('opportunities.card.upTo', { amount: shortDollars(o.price) }) : '';
        return [t(`opportunities.types.${o.type || 'investment'}`, { defaultValue: '' }), money, o.location,
            !isOpen(o) && t('opportunities.closed')].filter(Boolean).join(' · ');
    };

    return (
        <div className="lk-page lkd-list">
            <PageTitle title={title}
                filter={{ label: t('lkd.filters.label', { name: title }), active: !!(type || mineOnly || filterCount || place || sort), expanded: filtersOpen, onClick: () => setFiltersOpen(true) }}
                add={{ label: t('lkd.opportunity.add'), to: type ? `/opportunities/new?type=${type}` : '/opportunities/new' }} />
            <SearchField value={searchQuery} onChange={setSearchQuery} placeholder={t('opportunities.search')} />
            <Seg items={[['all', t('lkd.list.all')], ['saved', t('lkd.list.saved')]]} value={savedOnly ? 'saved' : 'all'}
                label={title} onChange={(v) => update({ saved: v === 'saved' ? '1' : '', mine: v === 'saved' ? '' : params.get('mine') })} />

            {filtersOpen && <BrowseFilterSheet places={places}
                value={{ place, type, kind, stage, industry: category, min: minAmount, max: maxAmount, sort, mine: mineOnly, remote: remoteOnly, btc: btcOnly }}
                facets={facets}
                sorts={(draft) => opportunitySorts(typeFrom(draft.type)).map((x) => [x, t(`sort.opportunities.${x || 'usual'}`)])}
                checks={[
                    ...(user?.id ? [{ key: 'mine', label: t('lkd.talent.mine') }] : []),
                    { key: 'remote', label: t('opportunities.filters.remote', { defaultValue: t('opportunities.remote') }) },
                    { key: 'btc', label: t('opportunities.filters.btc.any') },
                ]}
                onApply={applyFilters} onClose={() => setFiltersOpen(false)} />}

            {loading ? <p className="lk-status" role="status">{t('lkd.list.loading')}</p>
                : shown.length > 0 ? <div className="lk-stack">
                    {shown.map((o) => <ArtCard key={o.id} to={`/opportunities/${o.id}`} state={{ preview: o }}
                        onClick={() => prefetchDetail(...opportunityPage(o.id))}
                        art={<ListArt photo={o.thumbnail} {...squareOf(o, o.thumbnail, o.thumbnail)} />} title={o.title} meta={meta(o)} />)}
                </div>
                    : savedOnly ? <Empty icon={Bookmark} title={t('lkd.list.noSaved')}>{t('lkd.opportunity.noSavedHint')}</Empty>
                        : mineOnly && !filterCount && !query ? <Empty icon={Lightbulb} title={t('opportunities.noneYours')}>{t('lkd.list.noneYetHint')}</Empty>
                            : filtering ? <Empty icon={Search} title={t('lkd.opportunity.noMatches')}>{t('lkd.talent.noMatchesHint')}</Empty>
                                : <Empty icon={Lightbulb} title={t('lkd.opportunity.none')}>{t('lkd.list.noneYetHint')}</Empty>}
        </div>
    );
};

export default OpportunityList;
