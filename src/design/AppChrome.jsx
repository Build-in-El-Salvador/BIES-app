// The member app's chrome on phones, as in the design study: a transparent
// app bar over the top mist (menu and back on the left, the section's name in
// the middle, the bell and "…" on the right), the left shortcut drawer and
// the "…" top sheet. Guests get the bar without menu, bell or "…".
import { useEffect, useLayoutEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Bookmark, Check, ChevronLeft, ChevronRight, Flag, LogOut, Menu, MessageSquare, MoreHorizontal, Pencil, Settings, Shield, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { canPin, menuPages, NAV_PAGES_BY_ID, pageEnabled } from '../config/navPages';
import { withPreviewProfile } from '../utils/profileComplete';
import { ticketsOnly } from '../utils/storeBuild';
import useHubLayout from '../hooks/useHubLayout';
import Avatar from '../components/Avatar';
import InitialAvatar from '../components/InitialAvatar';
import AppGlyph from '../components/AppGlyph';
import NostrNotifications from '../components/NostrNotifications';
import { Row, SettingRow, STROKE } from './kit';
import { SideSheet, TopSheet } from './sheets';
import { useChrome } from './chrome';
import { crumbKey, defaultActions, isSectionHome, parentPath, sectionOf, tileTone } from './sections';

const ICONS = { Bookmark, Users, Flag };

/** The page has a back key: a page of its own, or one pushed within its section. */
function usePushed(pathname, back) {
    const read = () => {
        const state = window.history.state;
        return Number.isInteger(state?.idx) && Number.isInteger(state?.biesSectionStart) && state.idx > state.biesSectionStart;
    };
    const [deep, setDeep] = useState(read);
    // The section's start is recorded in App's layout effect, after this renders.
    useEffect(() => { setDeep(read()); });
    return Boolean(back) || !isSectionHome(pathname) || deep;
}

export function TopMist() {
    return <div className="lk-topmist" aria-hidden="true" />;
}
export function BottomMist() {
    return <div className="lk-bottommist" aria-hidden="true" />;
}

export default function AppBar({ guest = false, crumb }) {
    const { t } = useTranslation();
    const location = useLocation();
    const navigate = useNavigate();
    const { flags } = useFeatureFlags();
    const { isAuthenticated } = useAuth();
    const isOn = (flag) => flags[flag] !== false;
    const { back, actions } = useChrome();
    const [sheet, setSheet] = useState('');
    const section = sectionOf(location.pathname, isOn);
    const pushed = usePushed(location.pathname, back);
    const member = !guest && isAuthenticated;
    // The study hides "…" on staff pages, and the bell while "…" is about
    // something on the page (a listing, an event).
    const showMore = member && section !== 'staff';
    const showBell = member && isOn('notifications') && !(showMore && actions?.context);

    // While the bar is up, a page's own back button steps aside (luma-kit.css):
    // the bar's back key presses it.
    useLayoutEffect(() => {
        document.documentElement.classList.add('lk-has-appbar');
        return () => document.documentElement.classList.remove('lk-has-appbar');
    }, []);
    useEffect(() => setSheet(''), [location.key]);

    function goBack() {
        if (back) return back.press();
        const state = window.history.state;
        if (state?.idx > (state?.biesSectionStart ?? state.idx)) return navigate(-1);
        return navigate(parentPath(location.pathname, isOn), { replace: true });
    }

    return <>
        <header className="lk-appbar-wrap">
            <div id="navbar-call" />
            <div className="lk-appbar">
                <div className="lk-head-left">
                    {member && <button type="button" className="lk-key" data-lk-key="menu" aria-label={t('lk.openMenu')}
                        aria-haspopup="dialog" aria-expanded={sheet === 'menu'} onClick={() => setSheet('menu')}>
                        <Menu strokeWidth={STROKE} aria-hidden="true" /></button>}
                    {pushed && <button type="button" className="lk-key lk-back" data-lk-key="back" aria-label={t('lk.back')} onClick={goBack}>
                        <ChevronLeft strokeWidth={STROKE} aria-hidden="true" /></button>}
                </div>
                <span className="lk-crumb">{crumb ?? t(crumbKey(section, { ticketsOnly: ticketsOnly(), pathname: location.pathname }))}</span>
                <div className="lk-app-actions">
                    {showBell && <NostrNotifications appBar />}
                    {showMore && <button type="button" className="lk-key lk-more" data-lk-key="more"
                        aria-label={actions?.title || t('lk.actions.more')} title={actions?.title || t('lk.actions.more')}
                        aria-haspopup="dialog" aria-expanded={sheet === 'more'} onClick={() => setSheet('more')}>
                        <MoreHorizontal strokeWidth={STROKE} aria-hidden="true" /></button>}
                </div>
            </div>
            <div id="navbar-subnav" />
        </header>
        <TopMist />
        {sheet === 'menu' && <ShortcutDrawer onClose={() => setSheet('')} />}
        {sheet === 'more' && <MoreSheet section={section} actions={actions} isOn={isOn} onClose={() => setSheet('')} />}
    </>;
}

/** The "…" top sheet: the page's own actions, or its section's defaults. */
export function MoreSheet({ section, actions, isOn, onClose }) {
    const { t } = useTranslation();
    const fallback = defaultActions(section, isOn);
    const title = actions?.title || t(fallback.titleKey);
    const tiles = actions?.tiles || fallback.tiles.map((x) => ({ ...x, label: t(x.labelKey), icon: ICONS[x.icon] }));
    const commands = actions?.commands || fallback.commands.map((x) => ({ ...x, label: t(x.labelKey), icon: ICONS[x.icon] }));
    const pick = (item) => (e) => { item.onClick?.(e); onClose(); };
    const report = commands.filter((c) => c.report);
    const ordinary = commands.filter((c) => !c.report);
    const command = (c) => {
        const Icon = c.icon;
        const inner = <>{Icon && <Icon strokeWidth={STROKE} aria-hidden="true" />}<span>{c.label}{c.detail && <small>{c.detail}</small>}</span>
            <ChevronRight className="lk-menu-chev" strokeWidth={STROKE} aria-hidden="true" /></>;
        const cls = 'lk-menu-command' + (c.report ? ' lk-report-option' : '');
        return c.to ? <Link key={c.id || c.label} className={cls} to={c.to} onClick={pick(c)}>{inner}</Link>
            : <button key={c.id || c.label} type="button" className={cls} onClick={pick(c)}>{inner}</button>;
    };
    return <TopSheet title={title} onClose={onClose} className="lk-actions-sheet">
        {tiles.length > 0 && <div className="lk-menu-tiles">{tiles.map((x) => {
            const Icon = x.icon;
            const inner = <>{Icon && <Icon strokeWidth={STROKE} aria-hidden="true" />}<span>{x.label}</span></>;
            return x.to ? <Link key={x.id || x.label} className="lk-quick-action" to={x.to} onClick={pick(x)}>{inner}</Link>
                : <button key={x.id || x.label} type="button" className="lk-quick-action" onClick={pick(x)}>{inner}</button>;
        })}</div>}
        {ordinary.map(command)}
        {report.length > 0 && <div className="lk-safety-actions">{report.map(command)}</div>}
    </TopSheet>;
}

/** The shortcut menu: the member's card, their pinned shortcuts, then Settings, Staff, Feedback and Log out. */
export function ShortcutDrawer({ onClose }) {
    const { t } = useTranslation();
    const location = useLocation();
    const { user, isAuthenticated, previewProfile } = useAuth();
    const { flags } = useFeatureFlags();
    const profile = withPreviewProfile(user?.profile, previewProfile);
    const { order, pins, togglePin } = useHubLayout(user?.id);
    const [editing, setEditing] = useState(false);
    const isOn = (page) => pageEnabled(page, flags, user) && (!page.auth || isAuthenticated);
    // In the order they were pinned, as in the study.
    const shortcuts = menuPages(pins, isOn);
    const active = (path) => location.pathname === path || location.pathname.startsWith(path + '/');
    const name = profile?.name || user?.name || '';
    const row = (page, icon, label) => isOn(page) && <Row key={page.id} to={page.path} onClick={onClose} title={label}
        lead={(() => { const Icon = icon; return <Icon className="lk-row-icon" strokeWidth={STROKE} aria-hidden="true" />; })()} />;
    return <SideSheet title={t('lk.drawer.title')} onClose={onClose} closeLabel={t('nav.closeMenu')}>
        <Link className="lk-drawer-identity" to="/profile" onClick={onClose}>
            <span className="lk-avatar lk-tone-rose"><Avatar src={profile?.avatar} fallback={<InitialAvatar name={name} />} /></span>
            <span><strong>{name || t('lk.sections.profile')}</strong><small>{t('lk.drawer.viewProfile')}</small></span>
            <ChevronRight strokeWidth={STROKE} aria-hidden="true" />
        </Link>
        <div className="lk-drawer-section">
            <h3>{t('lk.drawer.shortcuts')}</h3>
            <button type="button" className="lk-textlink" aria-expanded={editing} onClick={() => setEditing(!editing)}>
                {editing ? <Check strokeWidth={STROKE} aria-hidden="true" /> : <Pencil strokeWidth={STROKE} aria-hidden="true" />}
                {t(editing ? 'lk.drawer.done' : 'lk.drawer.edit')}
            </button>
        </div>
        {editing
            ? <div className="lk-list">{menuPages(order.filter(canPin), (page) => pageEnabled(page, flags, user)).map((page) =>
                <SettingRow key={page.id} label={t('lk.drawer.pin', { page: t(page.labelKey) })} checked={pins.includes(page.id)} onChange={() => togglePin(page.id)} />)}</div>
            : <nav className="lk-drawer-shortcuts" aria-label={t('lk.drawer.shortcuts')}>
                {shortcuts.map((page) => <Link key={page.id} to={page.path} state={{ sectionEntry: true }} onClick={onClose}
                    aria-current={active(page.path) ? 'page' : undefined}>
                    <span className={'lk-app-tile lk-tone-' + tileTone(page.id)}><AppGlyph page={page} /></span>
                    <span>{t(page.labelKey)}</span>
                </Link>)}
            </nav>}
        <div className="lk-drawer-more">
            {!pins.includes('settings') && row(NAV_PAGES_BY_ID.settings, Settings, t('nav.settings'))}
            {row(NAV_PAGES_BY_ID.admin, Shield, t('luma.staff'))}
            {row(NAV_PAGES_BY_ID.feedback, MessageSquare, t('customNav.pages.feedback'))}
            <Row to="/logout" onClick={onClose} title={t('settings.logOut')}
                lead={<LogOut className="lk-row-icon" strokeWidth={STROKE} aria-hidden="true" />} />
        </div>
    </SideSheet>;
}

