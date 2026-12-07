import React, { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import AppGlyph from './AppGlyph';
import { User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTranslation } from 'react-i18next';
import { useBottomNav } from '../context/BottomNavContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { NAV_PAGES_BY_ID, pageEnabled, visibleTabs } from '../config/navPages';
import { prefetchLists } from '../utils/prefetchLists';
import useKeyboardOpen from '../hooks/useKeyboardOpen';
import useSlidingTab from '../hooks/useSlidingTab';
import { MEMBER_TEST } from '../config/featureFlags';
import { BottomMist } from '../design/AppChrome';

// How long after sign-in (the first page being up) the bar's lists are fetched.
const PREFETCH_AFTER_MS = 1500;

const MobileBottomNav = ({ preview = false, guestOnly = false }) => {
  const location = useLocation();
  const { isAuthenticated, user } = useAuth();
  const { t } = useTranslation();

  // While typing, the keyboard covers where the bar is (index.css hides it).
  useKeyboardOpen();

  const { tabs: tabIds } = useBottomNav();
  const { flags } = useFeatureFlags();
  // Runtime feature toggles exclude disabled pages even from user-customized
  // tab sets (the stored preference is untouched, so re-enabling restores them);
  // the default bar fills the gaps they leave.
  // A guest's dock: Events and Tickets (or the wallet) while they're on, then Account.
  const enabledTabs = guestOnly ? [NAV_PAGES_BY_ID.events, NAV_PAGES_BY_ID.wallet].filter((tab) => pageEnabled(tab, flags, user))
    : visibleTabs(tabIds, (tab) => pageEnabled(tab, flags, user));
  // When logged out, auth-gated tabs collapse into a single Login entry —
  // rendering one Login link per gated tab would duplicate it.
  const firstAuthIdx = enabledTabs.findIndex((tab) => tab.auth);
  const showMemberTabs = guestOnly || preview || isAuthenticated;
  const tabs = showMemberTabs ? enabledTabs : enabledTabs.filter((tab, i) => !tab.auth || i === firstAuthIdx);

  const isActive = (path) => location.pathname === path || location.pathname.startsWith(path + '/');

  // The highlight slides to the tab you tap instead of jumping there.
  const navRef = useRef(null);
  const pillRef = useRef(null);
  useSlidingTab(navRef, pillRef, location.pathname + '|' + tabs.map((tab) => tab.id).join() + '|' + showMemberTabs);

  // Once signed in, the lists behind the bar's tabs are fetched quietly, so
  // the first tap on Businesses, Farms, Opportunities or Members shows its
  // list at once. Members too when it isn't a tab: it's Home's first card.
  // Once per sign-in.
  const tabsRef = useRef(enabledTabs);
  tabsRef.current = enabledTabs;
  const prefetched = useRef(false);
  useEffect(() => {
    if (!isAuthenticated || guestOnly) {
      prefetched.current = false;
      return undefined;
    }
    if (prefetched.current) return undefined;
    const timer = setTimeout(() => {
      prefetched.current = true;
      prefetchLists([...new Set([...tabsRef.current.map((tab) => tab.id), 'members'])]);
    }, PREFETCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [isAuthenticated, guestOnly]);

  return <>{MEMBER_TEST && <BottomMist />}<nav ref={navRef} className="mobile-bottom-nav has-pill" aria-label={t('customNav.title')}>
    <span ref={pillRef} className="mobile-bottom-nav-pill" aria-hidden="true" />
    {tabs.map(tab => {
      const locked = tab.auth && !showMemberTabs;
      const active = !locked && isActive(tab.path);
      return <Link key={tab.id} to={locked ? '/login' : tab.path} state={{sectionEntry: true}}
        data-testid={'bottom-nav-' + tab.id} aria-current={active ? 'page' : undefined}>
        {/* A guest's dock draws plain line icons, as in the design study. */}
        {locked ? <User size={21} /> : guestOnly ? <tab.icon size={21} aria-hidden="true" /> : <AppGlyph page={tab} />}
        <span>{locked ? t('common.login') : t(tab.labelKey)}</span>
      </Link>;
    })}
    {guestOnly && <Link to="/account" state={{sectionEntry: true}} aria-current={!isActive('/events') && !isActive('/wallet') && !isActive('/settings/wallet') ? 'page' : undefined}>
      <User size={21} aria-hidden="true"/><span>{t('luma.account')}</span></Link>}
  </nav></>;
};
export default MobileBottomNav;
