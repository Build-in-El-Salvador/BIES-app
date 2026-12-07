import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Users } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { eventsApi, profilesApi } from '../services/api';
import { cachedList, rememberList } from '../utils/listCache';
import useVisitState from '../hooks/useVisitState';
import { MEMBER_SORTS, sortOf } from '../utils/listSorts';
import { joinPages, listOf, membersKey, membersPageSize, membersWithNetwork, morePages } from '../utils/listRequests';
import { prefetchDetail } from '../utils/detailCache';
import { profilePage } from '../utils/detailPages';
import { getAssetUrl } from '../utils/assets';
import { dayAndTime, venueName } from '../utils/eventFormat';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { myFollowingIds } from '../utils/myFollowing';
import { Empty, EventPick, PageTitle, SearchField, SectionHead } from '../design/kit';
import { PersonRow } from './people/peopleParts';
import '../design/areas/events.css';

/**
 * The member directory (/members), as the design study's Members: search,
 * Everyone or Following, each member as a row (what they do · where), the
 * filter (a place, and the order), and the next event highlight under the
 * list. It was Discover, projects and members; projects are Opportunities
 * now (/opportunities), and /discover leads here.
 */
const Discover = () => {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const { user } = useAuth();
  // As Back brings it back (hooks/useVisitState.js): the same members, at the same place.
  const [searchQuery, setSearchQuery] = useVisitState('members.search', '');
  // Most viewed (''), or another order (utils/listSorts.js), as last chosen (the study has no order to pick).
  const [sortChoice, setSort] = useVisitState('members.sort', '');
  const sort = sortOf(MEMBER_SORTS, sortChoice);
  // The design study's list of rows (the Icons and Standard layouts are gone).
  const memberViewType = 'list';
  // Members load a screenful or more at a time as you scroll down (Icons
  // shows many per screen, so 48; cards fewer, so 24); a new search starts
  // again from the top. Coming back shows what was loaded (utils/listCache.js),
  // from the first frame.
  const pageSize = membersPageSize(memberViewType);
  const network = membersWithNetwork(memberViewType);
  const listKey = searchQuery.includes('@') ? null : membersKey(pageSize, searchQuery, sort, network);
  const firstSeen = () => cachedList(listKey);
  const [builders, setBuilders] = useState(() => firstSeen()?.builders || []);
  // Loading until the first answer: a spinner, never a moment of "No members found".
  const [buildersLoading, setBuildersLoading] = useState(() => !firstSeen());
  const [buildersPage, setBuildersPage] = useState(() => firstSeen()?.page || 1);
  const [buildersHasMore, setBuildersHasMore] = useState(() => firstSeen()?.hasMore || false);
  const buildersRequest = useRef(0);
  const buildersEnd = useRef(null);
  const [followingIds, setFollowingIds] = useState(new Set());
  const [chip, setChip] = useVisitState('members.chip', 'everyone');
  const { flags } = useFeatureFlags();
  // The next events, for the highlight under the list (members only, Events on).
  const [upcoming, setUpcoming] = useState(null);
  useEffect(() => {
    if (flags.events === false) return undefined;
    let active = true;
    eventsApi.discoveryList({ past: false, active: () => active })
      .then(({ data }) => { if (active) setUpcoming(data.filter((e) => Number.isFinite(Date.parse(e.startDate)))); })
      .catch(() => {});
    return () => { active = false; };
  }, [flags.events]);

  // Read the URL query param ?q= on load
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const q = params.get('q');
    if (q) {
      setSearchQuery(q);
    }
  }, [location.search]);

  // Pages pageToLoad to upTo: the next page, or a refresh of every page shown
  // (so the list keeps its length, and Back its place in it).
  const loadBuilders = useCallback(async (pageToLoad, upTo = pageToLoad) => {
    const request = ++buildersRequest.current;
    setBuildersLoading(true);
    try {
      // Only what the cards show; a member's page fetches their full profile.
      const params = (page) => ({
        page, limit: pageSize, fields: 'card', ...(network ? { network: 1 } : {}), ...(searchQuery ? { search: searchQuery } : {}), ...(sort ? { sort } : {}),
      });
      const pages = Array.from({ length: upTo - pageToLoad + 1 }, (_, i) => pageToLoad + i);
      const answers = await Promise.all(pages.map((page) => profilesApi.list(params(page))));
      if (request !== buildersRequest.current) return;

      const list = joinPages(answers.map(listOf));
      const hasMore = morePages(answers[answers.length - 1], upTo);
      setBuilders((prev) => {
        const next = pageToLoad === 1 ? list : joinPages([prev, list]);
        if (listKey) rememberList(listKey, { builders: next, page: upTo, hasMore, at: Date.now() });
        return next;
      });
      setBuildersPage(upTo);
      setBuildersHasMore(hasMore);
    } catch (err) {
      if (request !== buildersRequest.current) return;
      console.error('Fetch builders error:', err);
      if (pageToLoad === 1) setBuilders([]);
      setBuildersHasMore(false);
    } finally {
      if (request === buildersRequest.current) setBuildersLoading(false);
    }
  }, [searchQuery, sort, pageSize, network, listKey]);

  // Shown in the last 2 minutes: as it was, scrolled-in members included.
  // Older: shown at once, then its pages are fetched again. Only typing
  // in search waits (300 ms after the last key); opening the page doesn't.
  const lastSearch = useRef(searchQuery);
  const searchTimer = useRef(null);
  const submitSearch = () => {
    clearTimeout(searchTimer.current);
    loadBuilders(1);
  };
  useEffect(() => {
    // A pending search must not replace a newer query, even when the newer list is cached.
    ++buildersRequest.current;
    const typing = searchQuery !== lastSearch.current;
    lastSearch.current = searchQuery;
    const seen = cachedList(listKey);
    if (seen) {
      setBuilders(seen.builders);
      setBuildersPage(seen.page);
      setBuildersHasMore(seen.hasMore);
      if (Date.now() - seen.at < 2 * 60_000) {
        setBuildersLoading(false);
        return undefined;
      }
    }
    searchTimer.current = setTimeout(() => loadBuilders(1, seen?.page || 1), typing && !seen ? 300 : 0);
    return () => clearTimeout(searchTimer.current);
  }, [loadBuilders, listKey, searchQuery]);

  // Who you follow, for the Follow buttons: only the List and Standard views
  // have them, so Icons doesn't wait for it. Fetched once per visit.
  const followingLoaded = useRef(false);
  useEffect(() => {
    if (!user?.id || followingLoaded.current) return;
    followingLoaded.current = true;
    myFollowingIds(user.id).then(setFollowingIds).catch(() => { followingLoaded.current = false; });
  }, [user?.id]);

  // The next batch once the end of the list comes near the screen.
  useEffect(() => {
    const end = buildersEnd.current;
    if (!end || !buildersHasMore || buildersLoading) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) loadBuilders(buildersPage + 1);
    }, { rootMargin: '300px 0px' });
    observer.observe(end);
    return () => observer.disconnect();
  }, [buildersHasMore, buildersLoading, buildersPage, loadBuilders]);

  // Everyone, or only the members you follow (the study's chips).
  const following = chip === 'following';
  const q = searchQuery.trim();
  const shown = builders.filter((b) => !following || followingIds.has(b.userId || b.user?.id));
  // Event highlights under the list: the next official BIES event, else the one most are going to.
  const spotlight = upcoming && (upcoming.find((e) => e.isOfficial) || [...upcoming].sort((a, b) => (b.goingCount || 0) - (a.goingCount || 0))[0]);

  return (
    <main className="lk-page lke-page">
      <PageTitle title={t('lk.sections.members')} />
      <form role="search" onSubmit={(e) => { e.preventDefault(); submitSearch(); }}>
        <SearchField value={searchQuery} onChange={setSearchQuery} placeholder={t('lke.members.search')} label={t('lke.members.search')} />
      </form>
      <div className="lk-chips" role="group" aria-label={t('lk.sections.members')}>
        {[['everyone', t('lke.members.everyone')], ['following', t('lke.members.following')]].map(([key, label]) =>
          <button key={key} type="button" className="lk-chip" aria-pressed={chip === key} onClick={() => setChip(key)}>{label}</button>)}
      </div>

      {buildersLoading && builders.length === 0
        ? <p className="lk-meta" role="status">{t('common.loading')}</p>
        : shown.length > 0
          ? <div className="lk-list">{shown.map((b) => <PersonRow key={b.id} person={{ ...b, profile: b }} to={`/builder/${b.id}`}
            onClick={() => prefetchDetail(...profilePage(b.id))} />)}</div>
          : <Empty icon={Users} title={t('lke.people.noMatching')}>
            {following && !followingIds.size ? t('lke.members.followHint') : t('lke.people.tryAnother')}</Empty>}
      {buildersHasMore && <div ref={buildersEnd} className="lke-more" aria-hidden="true" />}
      {buildersLoading && builders.length > 0 && <p className="lk-meta" role="status">{t('common.loading')}</p>}

      {!q && !following && spotlight && <section className="lk-event-spotlights" aria-label={t('lk.discovery.eventHighlights')}>
        <SectionHead title={t('lk.discovery.eventHighlights')} />
        <EventPick official={!!spotlight.isOfficial} to={'/events/' + encodeURIComponent(spotlight.id)}
          pic={spotlight.cardImage || spotlight.thumbnail ? getAssetUrl(spotlight.cardImage || spotlight.thumbnail) : ''}
          label={t(spotlight.isOfficial ? 'lk.discovery.officialEvent' : 'lk.discovery.communityHighlight')}
          title={spotlight.title}
          meta={spotlight.startDate ? dayAndTime(spotlight.startDate, i18n.language) : ''}
          place={spotlight.isOnline ? t('events.card.online') : venueName(spotlight)}
          reason={spotlight.isOfficial ? t('lk.discovery.hostedByBies') : spotlight.goingCount > 0 ? t('lk.discovery.going', { count: spotlight.goingCount }) : ''} />
      </section>}

    </main>
  );
};

export default Discover;
