import { withPreviewProfile } from '../utils/profileComplete';
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useUserMode } from '../context/UserModeContext';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { Menu, ChevronLeft, Search, ChevronDown, LogIn, LogOut, MoreHorizontal, Trophy, X } from 'lucide-react';
import NostrNotifications from './NostrNotifications';
import useMediaQuery from '../hooks/useMediaQuery';
import { addBackHandler } from '../utils/backHandlers';
import { BOUNTIES_ENABLED, COWORK_ENABLED, MARKETPLACE_ENABLED, MEMBER_TEST } from '../config/featureFlags';
import { canPin, MENU_PAGES, MENU_BOTTOM_PAGES, menuPages, pageEnabled } from '../config/navPages';
import logoHorizontalWhite from '../assets/logo-horizontal-white.svg';
import logoIconDark from '../assets/logo-icon-dark.svg';
import useHubLayout from '../hooks/useHubLayout';
import Avatar from './Avatar';
import InitialAvatar from './InitialAvatar';
import AppBar, { MoreSheet, ShortcutDrawer } from '../design/AppChrome';
import { useChrome } from '../design/chrome';
import { sectionOf } from '../design/sections';

const Navbar = ({ chatPreview = false, guestActions }) => {
  const { t } = useTranslation();
  const { mode, selectMode, clearMode } = useUserMode();
  const { user, isAuthenticated, logout, previewProfile } = useAuth();
  const memberProfile = withPreviewProfile(user?.profile, previewProfile);
  const { flags } = useFeatureFlags();
  const featureOn = (slug) => flags[slug] !== false;
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const location = useLocation();
  const navigate = useNavigate();
  // One notifications bell at a time: each opens its own relay subscriptions
  // and lookups, so the hidden one mustn't run (768px matches the CSS below).
  const phoneWidth = useMediaQuery('(max-width: 768px)');
  // Android's Back closes the side menu before it leaves the page.
  useEffect(() => (isMenuOpen ? addBackHandler(() => setIsMenuOpen(false)) : undefined), [isMenuOpen]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      navigate(`/members?q=${encodeURIComponent(searchQuery.trim())}`);
      setIsSearchOpen(false);
      setSearchQuery('');
    }
  };

  // `flag:` ties a link to a runtime feature toggle — disabled features
  // disappear from the nav entirely.
  // `more:` links sit under "More" on desktop, so the bar fits; `squeeze:`
  // links join them there on narrow desktops (under 1024px).
  const navLinks = guestActions ? [
    { label: t('nav.events'), path: '/events' }, { label: t('nav.wallet'), path: '/wallet' },
  ] : [
    { label: t('memberDirectory.title'), path: '/directory', flag: 'directory' },
    { label: t('nav.events'), path: '/events', flag: 'events' },
    { label: t('nav.members'), path: '/members', flag: 'members' },
    { label: t('marketplace.navLabel'), path: '/market', flag: 'marketplace', squeeze: true },
    { label: t('hub.shortTitle'), path: '/hub', flag: 'hub', more: true },
    ...(MEMBER_TEST || chatPreview ? [{ label: t('nav.community'), path: '/community', flag: 'community', more: true }] : []),
    { label: t('nav.messages'), path: '/messages', flag: 'messages', more: true },
    { label: t('nav.leaderboard'), path: '/leaderboard', flag: 'points', more: true },
  ].filter((link) => !link.flag || featureOn(link.flag));
  const moreLinks = navLinks.filter((link) => link.more);
  const squeezeLinks = navLinks.filter((link) => link.squeeze);

  const isActive = (path) => location.pathname === path || location.pathname.startsWith(`${path}/`);
  // The side menu's links: pages whose feature is on, and, signed out, only
  // the ones that don't need an account.
  const [editingPins, setEditingPins] = useState(false);
  const { order, pins, togglePin } = useHubLayout(user?.id);
  const personalMenu = isAuthenticated && !chatPreview;
  const menuLinks = ids => menuPages(ids, page => pageEnabled(page, flags, user) && (!page.auth || isAuthenticated))
    .map(page => ({ to: page.path, label: t(page.labelKey), Icon: page.icon }));
  const mainMenu = personalMenu
    ? menuLinks(order.filter(id => pins.includes(id)))
    : menuLinks(MENU_PAGES);

  // The member app on a phone: the design study's app bar (design/AppChrome.jsx).
  const memberBar = MEMBER_TEST && phoneWidth && !chatPreview && !guestActions;
  // Wider screens keep this navbar; a page's own actions (share, save, edit,
  // report, block: the phone's "…" sheet) get a "…" key here too.
  const { actions: pageActions } = useChrome();
  const [pageSheet, setPageSheet] = useState(false);
  useEffect(() => setPageSheet(false), [location.key]);
  const deskMore = MEMBER_TEST && isAuthenticated && !phoneWidth && Boolean(pageActions);

  // Derive mobile navbar title from route
  const getPageTitle = () => {
    const path = location.pathname;
    if (path === '/' || path === '/feed') return t('pageTitles.biesFeed');
    if (path === '/hub') return t('hub.shortTitle');
    if (path === '/dining' || path === '/dining/new') return t('luma.dining');
    if (path === '/health' || path === '/health/new') return t('luma.health');
    if (path === '/directory') return t('memberDirectory.title');
    if (MEMBER_TEST && path === '/events') return t('nav.events');
    if (path.startsWith('/farms')) return t('pageTitles.farmDirectory');
    if (path.startsWith('/trusted')) return t('pageTitles.certifiedDirectory');
    if (path.startsWith('/talents')) return t('pageTitles.talent');
    if (path.startsWith('/market')) return t('marketplace.title');
    if (path.startsWith('/opportunities')) return t('pageTitles.opportunities');
    if (path.startsWith('/events')) return t('pageTitles.ecosystemEvents');
    if (path.startsWith('/bounties')) return t('pageTitles.bounties');
    if (path.startsWith('/leaderboard')) return t('pageTitles.leaderboard');
    if (path.startsWith('/news')) return t('pageTitles.news');
    if (path.startsWith('/members') || path.startsWith('/investors') || path.startsWith('/builders')) return t('pageTitles.members');
    if (path.startsWith('/media')) return t('pageTitles.media');
    if (path.startsWith('/cowork')) return t('pageTitles.cowork');
    if (path.startsWith('/wallet')) return t('pageTitles.wallet', 'Wallet');
    if (path.startsWith('/profile')) return t('pageTitles.profile');
    if (path.startsWith('/dashboard')) return t('pageTitles.dashboard');
    if (path.startsWith('/notifications')) return t('pageTitles.notifications');
    if (path.startsWith('/community')) return t('nav.community');
    if (path.startsWith('/messages')) return t('pageTitles.messages');
    if (path.startsWith('/settings')) return t('pageTitles.settings');
    if (path.startsWith('/albums')) return t('albums.title');
    if (path.startsWith('/feedback')) return t('pageTitles.feedback');
    if (path.startsWith('/admin')) return t('luma.staff');
    return '';
  };

  if (memberBar) return <AppBar />;

  return (
    <nav className="navbar" style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 100, display: 'flex', flexDirection: 'column' }}>
      <div id="navbar-call" />
      <div className="container flex items-center justify-between" style={{ minHeight: '70px', position: 'relative' }}>

        {/* Logo */}
        <div style={{ display: 'flex', alignItems: 'center' }}>
          {!guestActions && <button className="luma-menu" onClick={() => {setEditingPins(false); setIsMenuOpen(true);}} aria-expanded={isMenuOpen} aria-label={t('nav.openMenu')}><Menu size={22}/></button>}
          {(location.state?.fromPage || location.pathname.startsWith('/admin/')) && <button className="luma-header-back" onClick={() => window.history.state?.idx > 0 ? navigate(-1) : navigate(location.pathname.startsWith('/admin/') ? '/admin' : location.state?.fromPage || '/directory', { replace: true })} aria-label={t('common.back')}><ChevronLeft size={22}/></button>}
          <Link to={guestActions ? "/events" : isAuthenticated ? "/directory" : "/"} className="logo">
            <img src={logoHorizontalWhite} alt="Build in El Salvador" className="logo-desktop" style={{ height: '40px' }} />
            <img src={logoIconDark} alt="BIES" className="logo-mobile-pwa" style={{ height: '36px', display: 'none' }} />
          </Link>
        </div>

        {/* Mobile Page Title (Absolute Centered) */}
        {getPageTitle() && (
          <div className="mobile-page-title" style={{
            position: 'absolute', left: '50%', transform: 'translateX(-50%)',
            color: 'white', fontWeight: 700, fontSize: '1.08rem', fontFamily: 'var(--font-display)',
            display: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
            pointerEvents: 'none'
          }}>
            {getPageTitle()}
          </div>
        )}

        {/* Desktop Nav */}
        <div className="desktop-links flex items-center gap-lg">
          {navLinks.filter((link) => !link.more).map((link) => (
            <Link
              key={link.path}
              to={link.path}
              className={`nav-link ${link.squeeze ? 'squeeze' : ''} ${isActive(link.path) ? 'active' : ''}`}
              style={{ color: 'white', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
            >
              {link.icon && <link.icon size={15} />}
              {link.label}
            </Link>
          ))}
          {moreLinks.length > 0 && (
            <div className="more-menu relative">
              <button
                type="button"
                className={`more-btn ${moreLinks.some((link) => isActive(link.path)) ? 'active' : ''} ${squeezeLinks.some((link) => isActive(link.path)) ? 'squeeze-active' : ''}`}
                onClick={() => setIsMoreOpen(!isMoreOpen)}
                aria-haspopup="menu"
                aria-expanded={isMoreOpen}
              >
                {t('nav.more')}
                <ChevronDown size={14} style={{ transform: isMoreOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }} />
              </button>
              {isMoreOpen && (
                <>
                  <div className="click-outside-overlay" onClick={() => setIsMoreOpen(false)}></div>
                  <div className="dropdown more-dropdown" role="menu">
                    {[...squeezeLinks, ...moreLinks].map((link) => (
                      <Link
                        key={link.path}
                        to={link.path}
                        role="menuitem"
                        className={`more-item ${link.squeeze ? 'squeeze-only' : ''} ${isActive(link.path) ? 'active' : ''}`}
                        onClick={() => setIsMoreOpen(false)}
                      >
                        {link.icon && <link.icon size={15} />}
                        {link.label}
                      </Link>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Right Actions */}
        {guestActions || <div className="actions flex items-center gap-md">
          {!(MEMBER_TEST && ['/events', '/directory'].includes(location.pathname)) && <div className="search-container relative flex items-center">
            {isSearchOpen ? (
              <form onSubmit={handleSearchSubmit} className="search-form flex items-center">
                <input
                  type="text"
                  placeholder={t('common.searchPlaceholder')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="search-input"
                  autoFocus
                  onBlur={() => {
                    // Slight delay to allow submit to fire if they clicked the icon
                    setTimeout(() => {
                      if (!searchQuery) setIsSearchOpen(false);
                    }, 200);
                  }}
                />
                <button type="submit" className="icon-btn search-submit-btn" aria-label="Submit Search">
                  <Search size={20} />
                </button>
              </form>
            ) : (
              <button className="icon-btn" aria-label="Open Search" onClick={() => setIsSearchOpen(true)}>
                <Search size={20} />
              </button>
            )}
          </div>}
          <div className="notifications-menu relative">
            {isAuthenticated && !phoneWidth && <NostrNotifications />}
          </div>
          {deskMore && <button type="button" className="icon-btn" aria-haspopup="dialog" aria-expanded={pageSheet}
            aria-label={pageActions.title || t('lk.actions.more')} title={pageActions.title || t('lk.actions.more')} onClick={() => setPageSheet(true)}>
            <MoreHorizontal size={20} />
          </button>}
          {deskMore && pageSheet && <MoreSheet section={sectionOf(location.pathname, featureOn)} actions={pageActions} isOn={featureOn} onClose={() => setPageSheet(false)} />}

          {/* User Profile / Mode Switcher */}
          {isAuthenticated ? (
            <div className="user-menu relative">
              <button
                className={`profile-btn flex items-center gap-sm ${isUserMenuOpen ? 'active' : ''}`}
                onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
              >
                <div className="avatar">
                  <Avatar src={memberProfile?.avatar} size={32} fallback={<InitialAvatar name={memberProfile?.name} />} />
                </div>
                <div className="flex flex-col items-start hidden-mobile" style={{ lineHeight: 1.2, color: 'white' }}>
                  <span className="text-sm font-semibold">{memberProfile?.name || user?.name || 'Guest'}</span>
                </div>
                <ChevronDown size={14} style={{ transform: isUserMenuOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }} />
              </button>

              {/* Dropdown */}
              {isUserMenuOpen && (
                <>
                  <div className="click-outside-overlay" onClick={() => setIsUserMenuOpen(false)}></div>
                  <div className="dropdown user-dropdown">
                    {/* Top Section */}
                    <div className="dropdown-section vertical-stack">
                      <Link
                        to={user?.role === 'INVESTOR' ? `/investor/${user.id}` : `/builder/${user?.id || ''}`}
                        className="dropdown-item"
                        onClick={() => setIsUserMenuOpen(false)}
                      >
                        {t('nav.profile')}
                      </Link>
                      {featureOn('messages') && (
                        <Link to="/messages" className="dropdown-item" onClick={() => setIsUserMenuOpen(false)}>{t('nav.messages')}</Link>
                      )}
                      {COWORK_ENABLED && featureOn('cowork') && (
                        <Link to="/cowork" className="dropdown-item" onClick={() => setIsUserMenuOpen(false)}>{t('nav.cowork')}</Link>
                      )}
                      {featureOn('zaps') && (
                        <Link to="/wallet" className="dropdown-item" onClick={() => setIsUserMenuOpen(false)}>{t('nav.wallet', 'Wallet')}</Link>
                      )}
                      {featureOn('dashboard') && (
                        <Link to="/dashboard" className="dropdown-item" onClick={() => setIsUserMenuOpen(false)}>{t('nav.dashboard')}</Link>
                      )}
                      {(user?.isAdmin || user?.role === 'MOD') && (
                        <Link to="/admin" className="dropdown-item" onClick={() => setIsUserMenuOpen(false)} style={{ color: 'var(--color-primary)', fontWeight: 600 }}>{t('nav.adminPanel')}</Link>
                      )}
                      <Link to="/settings" className="dropdown-item" onClick={() => setIsUserMenuOpen(false)}>{t('nav.settings')}</Link>
                      {featureOn('feedback') && (
                        <Link to="/feedback" className="dropdown-item" onClick={() => setIsUserMenuOpen(false)}>{t('customNav.pages.feedback')}</Link>
                      )}
                    </div>

                    <div className="dropdown-divider"></div>

                    {isAuthenticated ? (
                      <button onClick={() => { setIsUserMenuOpen(false); navigate('/logout'); }} className="dropdown-item text-error">
                        <LogOut size={14} style={{ marginRight: 8 }} /> {t('common.logOut')}
                      </button>
                    ) : (
                      <Link to="/login" className="dropdown-item" onClick={() => setIsUserMenuOpen(false)}>
                        {t('common.logIn')}
                      </Link>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : !chatPreview && (
            <Link to="/login" className="login-btn flex items-center gap-sm" style={{ color: 'white', fontWeight: 600, fontSize: '0.99rem', padding: '6px 16px', border: '1px solid rgba(255,255,255,0.3)', borderRadius: 'var(--radius-full)' }}>
              <LogIn size={16} />
              <span>{t('common.login')}</span>
            </Link>
          )}

          {/* Mobile Notification Bell + Menu Toggle */}
          <div className="mobile-actions">
            {isAuthenticated && phoneWidth && <NostrNotifications mobile />}

          </div>
        </div>}
      </div>

      {/* Mode Indicator Strip - Removed since it conflicts with the bottom orange border in this layout */}

      {/* Mobile Slide-Out Menu — portalled to <body> so it sits above the bottom bar (the navbar is its own z-index 100 layer) */}
      {isMenuOpen && MEMBER_TEST && !chatPreview && <ShortcutDrawer onClose={() => setIsMenuOpen(false)} />}
      {isMenuOpen && !(MEMBER_TEST && !chatPreview) && createPortal(
        <>
          <div className="mobile-overlay" onClick={() => setIsMenuOpen(false)} />
          <div className="mobile-drawer">
            <div className="mobile-drawer-header">
              <img src={logoIconDark} alt="BIES" style={{ height: '32px' }} />
              <button onClick={() => setIsMenuOpen(false)} aria-label={t('nav.closeMenu')} style={{ display: 'flex', color: 'white', background: 'none', border: 'none', padding: '10px', cursor: 'pointer' }}><X size={24} /></button>
            </div>
            {/* Below the header the menu scrolls as one list, with iOS's bounce at
                either end (always, as in a native list) and without moving the
                page behind it. With room to spare, Settings and Log Out stay at
                the bottom; with more pages than fit, they follow the pages. */}
            <div className="mobile-drawer-scroll">
              <div className="mobile-drawer-body">
                <div style={{ padding: '0.75rem 0', display: 'flex', flexDirection: 'column' }}>
                  {personalMenu && <div className="luma-pins-head"><strong>{t('luma.shortcuts')}</strong><button type="button" aria-expanded={editingPins} onClick={() => setEditingPins(!editingPins)}>{t(editingPins ? 'hub.done' : 'luma.edit')}</button></div>}
                  {editingPins && menuPages(order.filter(canPin), page => pageEnabled(page, flags, user)).map(page => <label className="luma-pin" key={page.id}><page.icon size={19}/>{t(page.labelKey)}<input type="checkbox" checked={pins.includes(page.id)} onChange={() => togglePin(page.id)}/></label>)}
                  {!editingPins && mainMenu.map((link) => {
                    const active = isActive(link.to);
                    const linkStyle = {
                      display: 'flex', alignItems: 'center', gap: '12px',
                      padding: '0.9rem 1.5rem',
                      color: active ? 'white' : 'rgba(255,255,255,0.8)',
                      fontSize: '1.06rem',
                      fontWeight: link.to === '/hub' || active ? 700 : 500,
                      textDecoration: 'none',
                      borderLeft: active ? '3px solid var(--color-secondary)' : '3px solid transparent',
                      background: active ? 'rgba(255,255,255,0.1)' : 'none',
                    };
                    return (
                      <Link key={link.to} to={link.to} style={linkStyle} onClick={() => setIsMenuOpen(false)}>
                        {link.Icon && <link.Icon size={19} aria-hidden="true" />} {link.label}
                      </Link>
                    );
                  })}
                </div>
                <div style={{ marginTop: 'auto', borderTop: '1px solid rgba(255,255,255,0.15)', padding: '0.5rem 0', display: 'flex', flexDirection: 'column', paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}>
                  {/* Bottom Section: Feedback, Settings, Log Out */}
                  {menuLinks(['admin', ...MENU_BOTTOM_PAGES.filter(id => !(personalMenu && pins.includes(id)))]).map(item => (
                    <Link key={item.to} to={item.to} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '0.9rem 1.5rem', color: 'rgba(255,255,255,0.8)', fontSize: '1.06rem', fontWeight: 500, textDecoration: 'none', borderLeft: '3px solid transparent' }} onClick={() => setIsMenuOpen(false)}>
                      <item.Icon size={18} aria-hidden="true" /> {item.label}
                    </Link>
                  ))}
              
                  {isAuthenticated ? (
                    <button onClick={() => { setIsMenuOpen(false); navigate('/logout'); }} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '0.9rem 1.5rem', color: '#ef4444', fontSize: '1.06rem', fontWeight: 500, background: 'none', border: 'none', borderLeft: '3px solid transparent', cursor: 'pointer', fontFamily: 'inherit', width: '100%', textAlign: 'left' }}>
                      <LogOut size={16} /> {t('common.logOut')}
                    </button>
                  ) : (
                    <Link to="/login" style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '0.9rem 1.5rem', color: 'rgba(255,255,255,0.8)', fontSize: '1.06rem', fontWeight: 500, textDecoration: 'none', borderLeft: '3px solid transparent' }} onClick={() => setIsMenuOpen(false)}>
                      <LogIn size={16} /> {t('common.logIn')}
                    </Link>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
        , document.body)}

      {/* Bitcoin Orange Line — bottom box-shadow fills any sub-pixel gap between navbar and page */}
      <div className="navbar-orange-line" style={{ height: '3px', width: '100%', backgroundColor: 'var(--color-secondary)', flexShrink: 0 }} />

      {/* Sub-navigation portal target (Dashboard tab bar renders here on mobile) */}
      <div id="navbar-subnav" />

      <style jsx>{`
        .navbar {
          min-height: 70px;
          padding-top: env(safe-area-inset-top, 0px);
          background: var(--color-primary);
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          z-index: 100;
          box-shadow: var(--shadow-sm);
          -webkit-backface-visibility: hidden;
          backface-visibility: hidden;
        }

        @media (display-mode: standalone) {
          .logo-desktop { display: none !important; }
          .logo-mobile-pwa { display: block !important; }
          .mobile-page-title { display: block !important; }
          #navbar-subnav {
            padding-bottom: 6px;
          }
        }

        /* Use the compact header for phones and portrait tablets. */
        @media (max-width: 1023px) {
          .navbar {
            box-shadow: 0 2px 0 0 var(--color-gray-50);
          }
          .logo-desktop { display: none !important; }
          .logo-mobile-pwa { display: block !important; }
          .mobile-page-title { display: block !important; }
        }

        /* Always match the content background so navbar navy never bleeds through */
        #navbar-subnav {
          background: var(--color-gray-50);
        }

        .logo {
          display: flex;
          align-items: center;
        }

        .logo img {
          height: 40px;
          width: auto;
        }

        .nav-link {
          font-family: var(--font-sans);
          font-weight: 400; /* Regular */
          color: white;
          font-size: 1.01rem;
          padding: 0.5rem 0;
          position: relative;
        }

        /* Links are <Link>s, which styled-jsx doesn't scope */
        .desktop-links :global(a) {
          white-space: nowrap;
        }
        .more-btn {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 0.5rem 0;
          background: none;
          border: none;
          color: white;
          font-family: var(--font-sans);
          font-size: 1.01rem;
          white-space: nowrap;
          cursor: pointer;
        }
        .more-btn.active {
          font-family: var(--font-display);
          font-weight: 700;
        }
        .more-dropdown {
          left: 0;
          right: auto;
        }
        .more-dropdown :global(.more-item) {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 0.65rem 0.9rem;
          border-radius: var(--radius-sm);
          color: var(--color-neutral-dark);
          font-size: 0.99rem;
          text-decoration: none;
          white-space: nowrap;
        }
        .more-dropdown :global(.more-item:hover) {
          background: var(--color-gray-100);
        }
        .more-dropdown :global(.more-item.active) {
          font-weight: 700;
          color: var(--color-primary);
        }
        .more-dropdown :global(.squeeze-only) {
          display: none;
        }
        @media (max-width: 1023px) {
          .desktop-links :global(.squeeze) {
            display: none !important;
          }
          .more-dropdown :global(.squeeze-only) {
            display: flex;
          }
          .more-btn.squeeze-active {
            font-family: var(--font-display);
            font-weight: 700;
          }
        }

        .nav-link:hover {
          color: rgba(255, 255, 255, 0.8);
        }

        .nav-link.active {
          color: white;
          font-family: var(--font-display);
          font-weight: 700;
        }

        .icon-btn {
          padding: 8px;
          color: white;
          border-radius: 50%;
        }
        .icon-btn:hover {
          background: rgba(255, 255, 255, 0.1);
          color: white;
        }


        .search-container {
          height: 36px;
        }

        .search-form {
          background: rgba(255, 255, 255, 0.15);
          border-radius: var(--radius-full);
          border: 1px solid rgba(255, 255, 255, 0.3);
          padding-left: 12px;
          overflow: hidden;
          transition: all 0.2s ease-out;
          width: 200px; /* Expands search to 200px */
        }
        .search-form:focus-within {
          background: rgba(255, 255, 255, 0.25);
          width: 250px;
        }

        .search-input {
          background: transparent;
          border: none;
          color: white;
          width: 100%;
          outline: none;
          font-size: 0.99rem;
          font-family: inherit;
        }
        .search-input::placeholder {
          color: rgba(255, 255, 255, 0.6);
        }

        .search-submit-btn {
          padding: 6px 12px;
        }
        .search-submit-btn:hover {
          background: transparent;
          color: rgba(255, 255, 255, 0.8);
        }

        .profile-btn {
          padding: 4px 8px 4px 4px;
          border: 1px solid rgba(255, 255, 255, 0.2);
          border-radius: var(--radius-full);
          transition: all 0.2s;
          color: white;
        }
        .profile-btn:hover {
          border-color: rgba(255, 255, 255, 0.4);
        }

        /* Their photo from BIES (an /uploads path) needs the API's address in the phone app: Avatar adds it. */
        .avatar :global(img) {
          width: 100%;
          height: 100%;
          border-radius: 50%;
          object-fit: cover;
          display: block;
        }
        .avatar {
          width: 32px;
          height: 32px;
          background: rgba(255, 255, 255, 0.2);
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          color: white;
        }

        /* Dropdown */
        .click-outside-overlay {
            position: fixed;
            top: 0; 
            left: 0; 
            right: 0; 
            bottom: 0; 
            z-index: 99;
        }

        .dropdown {
          display: block;
          position: absolute;
          top: 100%;
          right: 0;
          width: 200px;
          background: var(--color-surface);
          border-radius: var(--radius-md);
          box-shadow: var(--shadow-lg);
          border: 1px solid var(--color-gray-100);
          padding: 0.5rem;
          margin-top: 0.5rem;
          z-index: 100;
          animation: slideDown 0.2s ease-out;
        }

        @keyframes slideDown {
            from { opacity: 0; transform: translateY(-10px); }
            to { opacity: 1; transform: translateY(0); }
        }

        .dropdown-header {
          padding: 0.5rem 1rem;
          color: var(--color-gray-400);
          text-transform: uppercase;
          font-size: 0.79rem;
        }

        .dropdown-item {
          display: flex;
          align-items: center;
          width: 100%;
          padding: 0.75rem 1rem;
          font-size: 0.99rem;
          color: var(--color-neutral-dark);
          border-radius: var(--radius-sm);
          text-align: left;
        }

        .dropdown-item:hover {
          background: var(--color-gray-100);
        }

        .dropdown-item.active {
          background: var(--color-gray-100);
          font-family: var(--font-display);
          font-weight: 700;
        }

        .dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          margin-right: 10px;
        }
        .dot.builder { background: var(--color-primary); }
        .dot.investor { background: var(--color-secondary); }
        .dot.educator { background: #16a34a; }
        .dot.member { background: #7c3aed; }
        .dot.admin { background: var(--color-error); }

        .dropdown-divider {
          height: 1px;
          background: var(--color-gray-200);
          margin: 0.5rem 0;
        }

        .text-error { color: var(--color-error); }

        /* Mode Strip */
        .mode-strip {
          height: 3px;
          width: 100%;
          transition: background 0.3s;
        }
        .mode-strip.builder { background: var(--color-primary); }
        .mode-strip.investor { background: var(--color-secondary); }

        .hidden-mobile { display: block; }
        .mobile-toggle { display: none; color: white; padding: 8px; }
        .mobile-actions { display: none; align-items: center; gap: 4px; }

        /* Mobile Drawer */
        .mobile-overlay {
          position: fixed;
          top: 0; left: 0; right: 0; bottom: 0;
          background: rgba(0,0,0,0.5);
          z-index: 10001; /* above the bottom bar (10000) */
          animation: fadeIn 0.2s ease-out;
        }
        @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }

        .mobile-drawer {
          position: fixed;
          top: 0; right: 0; bottom: 0;
          width: 180px;
          max-width: 60vw;
          background: var(--color-primary);
          z-index: 10002;
          display: flex;
          flex-direction: column;
          animation: slideIn 0.25s ease-out;
          padding: env(safe-area-inset-top, 0) 0 env(safe-area-inset-bottom, 0) 0;
        }
        @keyframes slideIn { from { transform: translateX(100%); } to { transform: translateX(0); } }

        .mobile-drawer-scroll {
          flex: 1;
          min-height: 0; /* a flex item: without this it grows to its links and never scrolls */
          overflow-y: auto;
          overscroll-behavior-y: contain; /* the bounce stays in the menu, the page behind stays put */
          -webkit-overflow-scrolling: touch;
        }
        .mobile-drawer-body {
          min-height: 100%;
          display: flex;
          flex-direction: column;
        }
        /* On touch screens, a pixel taller than the menu, so it always bounces,
           even when everything fits (no 1px scrollbar with a mouse). */
        @media (pointer: coarse) {
          .mobile-drawer-body { min-height: calc(100% + 1px); }
        }

        .mobile-drawer-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 1.25rem 1.5rem;
          border-bottom: 1px solid rgba(255,255,255,0.15);
        }

        .mobile-drawer-links {
          flex: 1;
          overflow-y: auto;
          padding: 0.75rem 0;
        }

        .mobile-drawer-link {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 0.9rem 1.5rem;
          color: rgba(255,255,255,0.85);
          font-size: 1.06rem;
          font-weight: 500;
          text-decoration: none;
          transition: background 0.15s;
          width: 100%;
          border: none;
          background: none;
          cursor: pointer;
          font-family: inherit;
        }
        .mobile-drawer-link:hover,
        .mobile-drawer-link:active {
          background: rgba(255,255,255,0.1);
        }
        .mobile-drawer-link.active {
          color: white;
          font-weight: 700;
          background: rgba(255,255,255,0.1);
          border-left: 3px solid var(--color-secondary);
        }

        .mobile-drawer-footer {
          border-top: 1px solid rgba(255,255,255,0.15);
          padding: 0.5rem 0;
        }

        @media (max-width: 1023px) {
          .desktop-links { display: none; }
          .hidden-mobile { display: none; }
          .mobile-toggle { display: block; }
          .mobile-actions { display: flex; }
          .search-container { display: none; }
          .notifications-menu { display: none; }
          .user-menu { display: none; }
        }


        .vertical-stack {
            display: flex;
            flex-direction: column;
        }
      `}</style>
    </nav>
  );
};

export default Navbar;
