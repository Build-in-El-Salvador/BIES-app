import SwipeContent from './components/SwipeContent';
import React, { Suspense, useEffect, useRef, useState } from 'react';
import { BrowserRouter as Router, Routes, Route, NavLink, Navigate, useLocation, useParams } from 'react-router-dom';
import { UserModeProvider, useUserMode } from './context/UserModeContext';
import { SatlantisWalletProvider } from './context/SatlantisWalletContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { ViewProvider, useViewPreference } from './context/ViewContext';
import { LightboxProvider } from './context/LightboxContext';
import { BottomNavProvider, useBottomNav } from './context/BottomNavContext';
import { FeatureFlagsProvider, useFeature, useFeatureFlags } from './context/FeatureFlagsContext';
import { createPoll } from './utils/recoveringPoll';
import AudioCall from './components/community/AudioCall';
import { BOUNTIES_ENABLED, COWORK_ENABLED, CUSTOM_BOTTOM_NAV_ENABLED, COURSES_ENABLED, MARKETPLACE_ENABLED, LIVE_MEMBERS, MEMBER_TEST, hasCommunityAccess } from './config/featureFlags';
import { preferencesApi, authApi } from './services/api';
import { setPushScope } from './services/pushService';
import useScrollMemory from './hooks/useScrollMemory';
import i18n from './i18n';
import Navbar from './components/Navbar';
import MobileBottomNav from './components/MobileBottomNav';
import ModeSelectionModal from './components/ModeSelectionModal';
import VersionIndicator from './components/VersionIndicator';
import GamificationToast from './components/GamificationToast';
import SignerToast from './components/SignerToast';
import AppLinkListener from './components/AppLinkListener';
import BackButtonListener from './components/BackButtonListener';
import useSectionSwipeBack from './hooks/useSectionSwipeBack';
import SystemBarsSync from './components/SystemBarsSync';
import BootSplash from './components/BootSplash';
import { hideLaunchScreen } from './utils/launchScreen';
import { isNativePlatform } from './utils/platform';
import { ticketsOnly } from './utils/storeBuild';
import { lazyPage } from './utils/lazyPage';
import { rememberPage } from './utils/lastPage';
import { Loader2 } from 'lucide-react';

// Pages. Hub and signing in come with the app; every other page is
// fetched the first time it's opened (utils/lazyPage.js), so the app starts
// with about a third of the code. The bottom-bar pages are fetched in the
// background once Hub is up (PRELOAD below).
import Landing from './pages/Landing';
const Feed = lazyPage(() => import('./pages/Feed'));
import BuildersHub from './pages/BuildersHub';
const Discover = lazyPage(() => import('./pages/Discover'));
const Events = lazyPage(() => import('./pages/Events'));
const ProposeForm = lazyPage(() => import('./pages/ProposeForm'));
const EventDetail = lazyPage(() => import('./pages/EventDetail'));
const EventForm = lazyPage(() => import('./pages/EventForm'));
const CreateEvent = lazyPage(() => import('./pages/events/CreateEvent'));
const YourEvents = lazyPage(() => import('./pages/events/YourEvents'));
const EventTickets = lazyPage(() => import('./pages/events/EventSubpages').then((m) => ({ default: m.EventTickets })));
const EventAttendees = lazyPage(() => import('./pages/events/EventSubpages').then((m) => ({ default: m.EventAttendees })));
const EventHost = lazyPage(() => import('./pages/events/EventSubpages').then((m) => ({ default: m.EventHost })));
const MyEvents = lazyPage(() => import('./pages/MyEvents'));
const PublicProfile = lazyPage(() => import('./pages/PublicProfile'));
const FollowList = lazyPage(() => import('./pages/FollowList'));
const Profile = lazyPage(() => import('./pages/Profile'));
const ProfileEdit = lazyPage(() => import('./pages/ProfileEdit'));
const Messages = lazyPage(() => import('./pages/Messages'));
const GuestEvents = lazyPage(() => import('./pages/GuestEvents'));
const GuestAccount = lazyPage(() => import('./pages/GuestAccount'));
const GuestChrome = lazyPage(() => import('./components/GuestChrome'));
const CalendarAction = lazyPage(() => import('./pages/CalendarAction'));
const WalletSettings = lazyPage(() => import('./pages/settings/WalletSettings'));
const MembershipSettings = lazyPage(() => import('./pages/settings/MembershipSettings'));
const MemberAccess = lazyPage(() => import('./pages/settings/MemberAccess'));
// The design study's onboarding screens (member app).
const Welcome = lazyPage(() => import('./pages/onboarding/Welcome'));
const MembershipPending = lazyPage(() => import('./pages/onboarding/MembershipPending'));
const ProfileSetup = lazyPage(() => import('./pages/onboarding/ProfileSetup'));
const ShortcutsEdit = lazyPage(() => import('./pages/settings/ShortcutsEdit'));
const WalletRecovery = lazyPage(() => import('./pages/settings/WalletRecovery'));
const AttendeeWallet = lazyPage(() => import('./pages/AttendeeWallet'));
const MemberChat = lazyPage(() => import('./pages/MemberChat'));
const ChatPilot = import.meta.env.MODE === 'chat-pilot' ? lazyPage(() => import('./pilots/chat/ChatPilot')) : null;
const Settings = lazyPage(() => import('./pages/Settings'));
const PrivateAccount = lazyPage(() => import('./pages/PrivateAccount'));
const DeleteAccount = lazyPage(() => import('./pages/settings/DeleteAccount'));
const TakeYourKey = lazyPage(() => import('./pages/settings/TakeYourKey'));
const BlockedMembers = lazyPage(() => import('./pages/settings/BlockedMembers'));
const CommunityAlertSettings = lazyPage(() => import('./pages/settings/CommunityAlertSettings'));
const NotificationSettings = lazyPage(() => import('./pages/settings/NotificationSettings'));
const NostrKeys = lazyPage(() => import('./pages/settings/NostrKeys'));
const NostrSettings = lazyPage(() => import('./pages/settings/NostrSettings'));
const PrivacySettings = lazyPage(() => import('./pages/settings/PrivacySettings'));
const AlbumPage = lazyPage(() => import('./pages/AlbumPage'));
const CustomizeNavbar = lazyPage(() => import('./pages/CustomizeNavbar'));
const Wallet = lazyPage(() => import('./pages/Wallet'));
const Notifications = lazyPage(() => import('./pages/Notifications'));
import Login from './pages/Login';
const MembershipConnect = lazyPage(() => import('./pages/MembershipConnect'));
const Signup = lazyPage(() => import('./pages/Signup'));
const AmberCallback = lazyPage(() => import('./pages/AmberCallback'));
const Dashboard = lazyPage(() => import('./pages/Dashboard'));
const Leaderboard = lazyPage(() => import('./pages/Leaderboard'));
const Overview = lazyPage(() => import('./pages/Overview'));
const Following = lazyPage(() => import('./pages/Following'));
const NotFound = lazyPage(() => import('./pages/NotFound'));

const MemberDiscovery = lazyPage(() => import('./pages/discovery/MemberDiscovery'));
const DirectoryList = lazyPage(() => import('./pages/directory/DirectoryList'));
const ListingDetail = lazyPage(() => import('./pages/directory/ListingDetail'));
const CreateListing = lazyPage(() => import('./pages/directory/CreateListing'));

const TalentList = lazyPage(() => import('./pages/talent/TalentList'));
const TalentDetail = lazyPage(() => import('./pages/talent/TalentDetail'));
const TalentForm = lazyPage(() => import('./pages/talent/TalentForm'));
const SharePreview = lazyPage(() => import('./pages/SharePreview'));
const ListingPreview = lazyPage(() => import('./pages/directory/ListingPreview'));
const OpportunityList = lazyPage(() => import('./pages/opportunities/OpportunityList'));
const OpportunityDetail = lazyPage(() => import('./pages/opportunities/OpportunityDetail'));
const OpportunityForm = lazyPage(() => import('./pages/opportunities/OpportunityForm'));

const MarketplaceList = lazyPage(() => import('./pages/marketplace/MarketplaceList'));
const MarketListingDetail = lazyPage(() => import('./pages/marketplace/MarketListingDetail'));
const CreateMarketListing = lazyPage(() => import('./pages/marketplace/CreateMarketListing'));

const Analytics = lazyPage(() => import('./pages/builder/Analytics'));
const MyCourses = lazyPage(() => import('./pages/educator/MyCourses'));
const NewCourse = lazyPage(() => import('./pages/educator/NewCourse'));
const CourseBuilder = lazyPage(() => import('./pages/educator/CourseBuilder'));
const CourseExtras = lazyPage(() => import('./pages/educator/CourseExtras'));
const LessonEditor = lazyPage(() => import('./pages/educator/LessonEditor'));
const CourseCatalog = lazyPage(() => import('./pages/courses/CourseCatalog'));
const CourseDetail = lazyPage(() => import('./pages/courses/CourseDetail'));
const LessonPlayer = lazyPage(() => import('./pages/courses/LessonPlayer'));

// Admin pages
const AdminDashboard = lazyPage(() => import('./pages/admin/AdminDashboard'));
const AdminBuildy = lazyPage(() => import('./pages/admin/AdminBuildy'));
const AdminExplorer = lazyPage(() => import('./pages/admin/AdminExplorer'));
const AdminBuildyInbox = lazyPage(() => import('./pages/admin/AdminBuildyInbox'));
const AdminMediaLeads = lazyPage(() => import('./pages/admin/AdminMediaLeads'));
const AdminExplorerSettings = lazyPage(() => import('./pages/admin/AdminExplorerSettings'));
const AdminCrm = lazyPage(() => import('./pages/admin/AdminCrm'));
const AdminOverview = lazyPage(() => import('./pages/admin/AdminOverview'));
const AdminProjects = lazyPage(() => import('./pages/admin/AdminProjects'));
const AdminEvents = lazyPage(() => import('./pages/admin/AdminEvents'));
const AdminUsers = lazyPage(() => import('./pages/admin/AdminUsers'));
const AdminPoints = lazyPage(() => import('./pages/admin/AdminPoints'));
const AdminAuditLog = lazyPage(() => import('./pages/admin/AdminAuditLog'));
const AdminFeedback = lazyPage(() => import('./pages/admin/AdminFeedback'));
const AdminReports = lazyPage(() => import('./pages/admin/AdminReports'));
const AdminCourses = lazyPage(() => import('./pages/admin/AdminCourses'));
const AdminFeatures = lazyPage(() => import('./pages/admin/AdminFeatures'));
const Feedback = lazyPage(() => import('./pages/Feedback'));

// While a page's code arrives: nothing for the first moment (it's usually
// instant), then a spinner, so a quick load doesn't flash.
const PageLoading = () => {
    const [show, setShow] = useState(false);
    useEffect(() => {
        const timer = setTimeout(() => setShow(true), 300);
        return () => clearTimeout(timer);
    }, []);
    if (!show) return null;
    return (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '3rem' }}>
            <Loader2 size={32} role="status" aria-label="Loading" style={{ animation: 'spin 1s linear infinite', color: 'var(--color-gray-400)' }} />
        </div>
    );
};

// The pages most people open next, fetched quietly once the app is up.
const PRELOAD = [Feed, Discover, DirectoryList, ListingDetail, OpportunityList, OpportunityDetail,
    TalentList, TalentDetail, PublicProfile, Profile, Notifications, Messages, Settings];

function preloadPages() {
    const run = () => PRELOAD.forEach((page) => page.preload().catch(() => {}));
    if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 3000 });
    else setTimeout(run, 1500);
}

// Protected Route Wrapper
const ProtectedRoute = ({ children }) => {
    const { user, loading } = useAuth();
    const location = useLocation();

    if (loading) return <div className="p-10 text-center">Loading...</div>;

    if (!user) {
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    return children;
};

// A page members share (a business, farm, opportunity or talent): the page
// itself when signed in; for anyone else its public preview, whose "See all
// details" signs in and comes back here.
const MemberOrPreview = ({ section, children }) => {
    const { user, loading } = useAuth();

    if (loading) return <div className="p-10 text-center">Loading...</div>;
    if (!user) return <SharePreview section={section} />;

    return children;
};

// Public Route (redirects to dashboard if logged in)
const PublicRoute = ({ children }) => {
    const { user, loading } = useAuth();
    if (loading) return null;
    if (user) return <Navigate to="/directory" replace />;
    return children;
};

// Admin/Mod Route Guard
const AdminRoute = ({ children }) => {
    const { user, loading, isStaff } = useAuth();
    const location = useLocation();

    if (loading) return <div className="p-10 text-center">Loading...</div>;
    if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
    if (!isStaff) return <Navigate to="/directory" replace />;

    return children;
};

// Runtime feature gate — renders the 404 page while an admin has the
// feature toggled off (matching the catch-all's ProtectedRoute + NotFound,
// so the URL is indistinguishable from a route that never existed).
// Admin routes are never wrapped: staff must always reach the toggles.
const FeatureRoute = ({ flag, children }) => {
    const enabled = useFeature(flag);
    const { ready } = useFeatureFlags();
    // First launch: wait for the switches rather than say "unavailable".
    if (!ready) return <PageLoading />;
    if (!enabled) {
        return <ProtectedRoute><NotFound /></ProtectedRoute>;
    }
    return children;
};

/** An event's page, started afresh for each event (a link from one event to another). */
// Membership, and the wallet's settings: none of those in the store apps,
// where the wallet is Tickets (utils/storeBuild.js).
function walletSettingsRoutes(signedIn) {
    const guard = page => signedIn ? page : <Navigate to="/login" replace />;
    return <>
        <Route path="/settings/membership" element={guard(<MembershipSettings />)} />
        <Route path="/settings/membership/access" element={guard(<MemberAccess />)} />
        <Route path="/settings/membership/pending" element={guard(<MembershipPending />)} />
        {!ticketsOnly() && <>
            <Route path="/settings/wallet" element={guard(LIVE_MEMBERS ? <Wallet personalOnly /> : <WalletSettings />)} />
            <Route path="/settings/wallet/recovery" element={guard(<WalletRecovery />)} />
            <Route path="/settings/wallet/backup" element={guard(<TakeYourKey back="/settings/wallet" />)} />
            <Route path="/settings/wallet/connected" element={guard(<Wallet nwcOnly />)} />
        </>}
    </>;
}

function calendarRoutes(member, fallback) {
    return <>
        <Route path="/events" element={member ? <MemberDiscovery events /> : <GuestEvents />} />
        <Route path="/events/new" element={member ? <CreateEvent /> : <CalendarAction member={false} />} />
        <Route path="/events/create" element={member ? <EventForm key="new" /> : <CalendarAction member={false} />} />
        <Route path="/events/propose" element={member ? <ProposeForm key="new" /> : <CalendarAction member={false} />} />
        {member && <Route path="/events/edit/:id" element={<EventForm key="edit" />} />}
        {member && <Route path="/events/propose/:id" element={<ProposeFormById />} />}
        <Route path="/events/my" element={member ? <YourEvents /> : <Navigate to="/events" replace />} />
        <Route path="/events/:id" element={<EventDetailById />} />
        <Route path="/events/:id/tickets" element={<EventTickets />} />
        <Route path="/events/:id/host" element={<EventHost />} />
        {member && <Route path="/events/:id/attendees" element={<EventAttendees />} />}
        <Route path="*" element={fallback ?? <Navigate to="/events" replace />} />
    </>;
}

const EventDetailById = () => {
    const { id } = useParams();
    return <EventDetail key={id} />;
};

/** A proposed meetup's form, started afresh for each one edited. */
const ProposeFormById = () => {
    const { id } = useParams();
    return <ProposeForm key={id} />;
};

/**
 * A link from before the directories and the marketplace had their own pages
 * (/discover/farms/…, /discover/certified/…): the same place at its new path.
 */
const Moved = ({ from, to }) => {
    // The rest of the path after the old prefix, from the URL itself: a route's
    // `*` param can be a parent route's when this one has none (/discover).
    const { pathname, search } = useLocation();
    const rest = pathname.startsWith(from) ? pathname.slice(from.length).replace(/^\/+/, '') : '';
    return <Navigate to={`${to}${rest ? `/${rest}` : ''}${search}`} replace />;
};

/** The old "add a listing" link, /discover/directory/new?type=farm|provider. */
const LegacyNewListing = () => {
    const { search } = useLocation();
    return <Navigate to={new URLSearchParams(search).get('type') === 'provider' ? '/trusted/new' : '/farms/new'} replace />;
};

/** A project's old page, /project/:id: it's an opportunity now. */
const ProjectMoved = () => {
    const { id } = useParams();
    return <Navigate to={`/opportunities/${id}`} replace />;
};

/** The old "new project" form (?edit=<id> to edit one): the opportunity form. */
const LegacyNewProject = () => {
    const edit = new URLSearchParams(useLocation().search).get('edit');
    return <Navigate to={edit ? `/opportunities/${edit}/edit` : '/opportunities/new?type=investment'} replace />;
};

function DirectoryHome() {
    const { flags } = useFeatureFlags();
    if (flags.directory === false) {
        const next = [['events','/events'], ['members','/members'], ['hub','/hub']].find(([flag]) => flags[flag]);
        return <Navigate to={next?.[1] || '/settings'} replace />;
    }
    return <ProtectedRoute><MemberDiscovery /></ProtectedRoute>;
}

function MemberWallet() {
    const enabled = useFeature('wallet');
    const { user } = useAuth();
    const serverWallet = useFeature('zaps');
    if (!enabled) return <NotFound />;
    if (user?.websiteApplicant && !isNativePlatform()) return <Wallet personalOnly={!serverWallet} />;
    return <FeatureRoute flag="zaps"><ProtectedRoute><Wallet /></ProtectedRoute></FeatureRoute>;
}

// Where a guest (or an account without a membership) starts: Events, or
// Account while Events is switched off. On a first launch it waits for the
// switches.
function GuestHome() {
    const { flags, ready } = useFeatureFlags();
    if (!ready) return <PageLoading />;
    return <Navigate to={flags.events !== false ? '/events' : '/account'} replace />;
}

// A guest's page while its feature is on; otherwise where a guest starts.
const GuestFeature = ({ flag, children }) => {
    const enabled = useFeature(flag);
    const { ready } = useFeatureFlags();
    if (!ready) return <PageLoading />;
    return enabled ? children : <GuestHome />;
};

function AttendeeApp() {
    const { user, logout } = useAuth();
    const { flags, ready } = useFeatureFlags();
    // Only the sections that are switched on (the wallet as MemberWallet has it).
    const eventsOn = flags.events !== false;
    const walletOn = flags.wallet !== false && flags.zaps !== false;
    return <>
        <AppLinkListener /><BackButtonListener /><SystemBarsSync />
        <nav className="attendee-nav" aria-label="BIES">
            {eventsOn && <NavLink to="/events">{i18n.t('events.page.title')}</NavLink>}
            {walletOn && <NavLink to="/wallet">{i18n.t('settings.openWalletLabel', 'BIES Wallet')}</NavLink>}
            <NavLink to="/settings">{i18n.t('nav.settings')}</NavLink>
        </nav>
        <Suspense fallback={<PageLoading />}>
            <Routes>
                <Route path="/events" element={<FeatureRoute flag="events"><Events /></FeatureRoute>} />
                <Route path="/events/:id" element={<FeatureRoute flag="events"><EventDetailById /></FeatureRoute>} />
                <Route path="/wallet" element={<MemberWallet />} />
                <Route path="/membership-connect" element={<MembershipConnect />} />
                <Route path="/settings" element={<main className="p-10 attendee-settings">
                    <h1>{i18n.t('nav.settings')}</h1>
                    {user.hostedKey && <NavLink to="/settings/your-key">{i18n.t('settings.yourKey', 'Your Nostr key')}</NavLink>}
                    <NavLink to="/settings/delete-account">{i18n.t('settings.deleteAccount', 'Delete account')}</NavLink>
                    <button type="button" onClick={logout}>{i18n.t('settings.logOut')}</button>
                </main>} />
                <Route path="/settings/your-key" element={<TakeYourKey />} />
                <Route path="/settings/delete-account" element={<DeleteAccount />} />
                <Route path="*" element={!ready ? <PageLoading /> : <Navigate to={eventsOn ? '/events' : '/settings'} replace />} />
            </Routes>
        </Suspense>
    </>;
}

const AppContent = () => {
    const { user, loading, applyAccess } = useAuth();
    const location = useLocation();
    const { setTheme } = useTheme();
    const { setDefaultView } = useViewPreference();
    const { applyServerTabs } = useBottomNav();
    const pointsEnabled = useFeature('points');
    const messagesOn = useFeature('messages');
    const eventsOn = useFeature('events');
    // Push and the app icon's badge follow the switches (pushService.setPushScope):
    // no badge while Notifications is off; the phone registers for push while
    // Notifications, Messages or Community is on (chat alerts are pushed too).
    const { flags: switches, ready: switchesKnown } = useFeatureFlags();
    useEffect(() => {
        if (!switchesKnown) return;
        const notices = switches.notifications !== false;
        setPushScope({ badge: notices, push: notices || switches.messages !== false || switches.community !== false });
    }, [switchesKnown, switches.notifications, switches.messages, switches.community]);
    const [access, setAccess] = useState(null);
    const membershipCheck = useRef(null);
    useEffect(() => {
        if (!MEMBER_TEST) return;
        if (!user) { setAccess(null); return; }
        const id = user.id;
        let active = true, revision = 0;
        const apply = live => {
            const member = hasCommunityAccess(live);
            setAccess({ id, member });
            applyAccess(id, member, live);
        };
        const poll = createPoll(async () => {
            if (document.hidden) return null;
            const call = revision;
            try {
                const live = await authApi.me();
                if (active && call === revision) {
                    if (live?.id !== id || typeof live.communityAccess !== 'boolean') throw new Error('Membership check incomplete');
                    apply(live);
                }
            } catch (error) {
                if (!active || call !== revision) return null;
                // Only an explicit membership decision changes navigation. Session expiry
                // is handled independently by the authenticated request client.
                setAccess(previous => previous?.id === id ? previous : {id, pending:true});
                if (error.status === 401 || error.status === 403) return 5000;
                throw error;
            }
            return 30_000;
        });
        const denied = () => { ++revision; apply(null); };
        const check = () => { if (!document.hidden) poll.wake(); };
        membershipCheck.current = check;
        check();
        window.addEventListener('focus',check);
        window.addEventListener('online',check);
        document.addEventListener('visibilitychange',check);
        window.addEventListener('bies:membership-checked',check);
        window.addEventListener('bies:membership-required',denied);
        return () => {
            active=false;
            poll.close();
            membershipCheck.current=null;
            window.removeEventListener('focus',check);
            window.removeEventListener('online',check);
            document.removeEventListener('visibilitychange',check);
            window.removeEventListener('bies:membership-checked',check);
            window.removeEventListener('bies:membership-required',denied);
        };
    }, [user?.id, applyAccess]);
    const member = !MEMBER_TEST || (user && access?.id === user.id && access.member);

    // Restore user preferences from backend on login. Keyed to the user id so
    // switching accounts without a full reload restores the right user's prefs.
    useEffect(() => {
        if (!user?.id || !member) return;
        let active = true;
        preferencesApi.get().then(prefs => {
            if (!active) return;
            if (prefs.theme) setTheme(prefs.theme);
            if (prefs.language) i18n.changeLanguage(prefs.language);
            if (prefs.projectsView) { localStorage.setItem('bies_projects_view', prefs.projectsView); setDefaultView(prefs.projectsView); }
            if (prefs.membersView) localStorage.setItem('bies_members_view', prefs.membersView);
            if (prefs.eventsView) localStorage.setItem('bies_events_view', prefs.eventsView);
            if (prefs.mediaView) localStorage.setItem('bies_media_view', prefs.mediaView);
            if (Array.isArray(prefs.bottomNavTabs)) applyServerTabs(prefs.bottomNavTabs);
        }).catch(() => {});
        return () => { active = false; };
    }, [user?.id, member]);

    // Back returns to the same place on the page, a list included; any other
    // move starts at the top.
    useScrollMemory();
    useSectionSwipeBack();

    // Report / Feedback starts on the page the member was on (utils/lastPage.js).
    useEffect(() => { rememberPage(location.pathname); }, [location.pathname]);

    // The phone app's launch screen (the BIES logo) goes once it's known who's
    // signed in and their first page has drawn: Hub, or signing in, with
    // nothing in between. "/" only sends them on, so it waits for that page.
    useEffect(() => {
        if (loading || (location.pathname === '/' && !access?.pending)) return undefined;
        const frame = requestAnimationFrame(hideLaunchScreen);
        return () => cancelAnimationFrame(frame);
    }, [loading, location.pathname, access?.pending]);

    // Once someone is signed in and their first page is up, fetch the pages
    // they're likely to open next, so those open without waiting.
    const preloaded = useRef(false);
    useEffect(() => {
        if (loading || !user || !member || user.role === 'ATTENDEE' || preloaded.current) return;
        preloaded.current = true;
        preloadPages();
    }, [loading, user, member]);

    // Until it's known who's signed in, no page: the logo (in a browser too,
    // where there's no launch screen). It stays over "/" while that sends
    // them on to Home or to sign in.
    if (ChatPilot && location.pathname === '/') return <Navigate to="/community" replace />;
    if (ChatPilot && ['/community', '/messages', '/settings/navbar'].includes(location.pathname)) {
        const customize = location.pathname === '/settings/navbar';
        return <>
            <BackButtonListener />
            <SystemBarsSync />
            <Navbar chatPreview />
            <SwipeContent key={user?.id || 'guest'}>
                <Suspense fallback={<PageLoading />}>
                    {customize ? <CustomizeNavbar backTo="/community" /> : <ChatPilot />}
                </Suspense>
            </SwipeContent>
            {!customize && <MobileBottomNav preview />}
        </>;
    }
    if (loading || (MEMBER_TEST && user && access?.id !== user.id)) return <BootSplash />;

    if (MEMBER_TEST && user && access?.pending && user.communityAccess !== false) return <>
        <AppLinkListener /><BackButtonListener /><SystemBarsSync />
        {user.communityAccess === true && <Navbar />}
        <main className="membership-retry" role="status">
            <p>{i18n.t('membershipReconnecting')}</p>
            <button type="button" onClick={() => membershipCheck.current?.()}>{i18n.t('buildyAdmin.retry')}</button>
        </main>
        {user.communityAccess === true && <MobileBottomNav />}
    </>;

    if (MEMBER_TEST && !member) return <>
        <AppLinkListener /><BackButtonListener /><SystemBarsSync />
        <Suspense fallback={<PageLoading />}><GuestChrome>
        {user && access?.pending && <aside className="membership-retry" role="status">
            <p>{i18n.t('membershipConnection')}</p>
            <button type="button" onClick={() => membershipCheck.current?.()}>{i18n.t('buildyAdmin.retry')}</button>
        </aside>}
        <Routes>
            {/* The calendar while Events is on; else other paths go to Account.
                While membership is being checked, an unknown path waits on a page of its own. */}
            {eventsOn ? calendarRoutes(false, access?.pending ? <GuestEvents /> : <GuestHome />)
                : <Route path="*" element={access?.pending ? <GuestAccount /> : <GuestHome />} />}
            {walletSettingsRoutes(!!user)}
            {/* Signed out, the app starts on the design study's Welcome. */}
            <Route path="/" element={user ? <GuestHome /> : <Navigate to="/welcome" replace />} />
            <Route path="/welcome" element={user ? <GuestHome /> : <Welcome />} />
            <Route path="/profile-setup" element={user ? <ProfileSetup /> : <Navigate to="/login" replace />} />
            <Route path="/account" element={<GuestAccount />} />
            {/* A listing someone shared: its public preview (the study's publicPreview). */}
            <Route path="/trusted/:id" element={<ListingPreview section="trusted" />} />
            <Route path="/farms/:id" element={<ListingPreview section="farms" />} />
            <Route path="/talents/:id" element={<ListingPreview section="talents" />} />
            <Route path="/opportunities/:id" element={<ListingPreview section="opportunities" />} />
            <Route path="/settings" element={<GuestAccount settings />} />
            <Route path="/settings/delete-account" element={user ? <DeleteAccount /> : <Navigate to="/login" replace />} />
            <Route path="/wallet" element={<GuestFeature flag="wallet"><AttendeeWallet key={user?.id || 'visitor'} /></GuestFeature>} />
            <Route path="/membership-connect" element={<MembershipConnect />} /><Route path="/invite" element={<Navigate to="/login" replace />} /><Route path="/login" element={<Login guest />} /><Route path="/login/nostr" element={<Login nostr guest />} />
            <Route path="/login/private" element={<PrivateAccount />} />
            <Route path="/signup" element={<Signup />} /><Route path="/amber-callback" element={<AmberCallback />} />
        </Routes></GuestChrome></Suspense><SignerToast />
    </>;
    if (!MEMBER_TEST && user?.role === 'ATTENDEE') return <AttendeeApp />;

    return (
        <>
            {location.pathname === '/' && <BootSplash />}
            <AppLinkListener />
            <BackButtonListener />
            <SystemBarsSync />
            {/* Calls belong to Messages: nothing polls or rings while it's off. */}
            {MEMBER_TEST && user && messagesOn && <AudioCall key={'calls-'+user.id}/>}
            {user && <Navbar />}
            <SwipeContent key={user?.id || 'guest'}>
                <Suspense fallback={<PageLoading />}>
                {MEMBER_TEST && (/^\/events(?:\/|$)/.test(location.pathname) || ['/wallet','/community','/messages'].includes(location.pathname)) ?
                    (location.pathname === '/wallet' ? <FeatureRoute flag="wallet"><AttendeeWallet key={user.id}/></FeatureRoute> : ['/community','/messages'].includes(location.pathname) ? <FeatureRoute flag={location.pathname.slice(1)}><MemberChat/></FeatureRoute> : <FeatureRoute flag="events"><Routes>{calendarRoutes(true)}</Routes></FeatureRoute>) :
                <Routes>
                    {/* Public Routes */}
                    <Route path="/" element={user ? <Navigate to="/directory" replace /> : <Navigate to="/login" replace />} />
                    <Route path="/hub" element={<FeatureRoute flag="hub"><ProtectedRoute><BuildersHub /></ProtectedRoute></FeatureRoute>} />
                    {/* The shortcut menu's pins (the design study's hubEdit): the drawer's Edit opens it, Hub or not. */}
                    {MEMBER_TEST && <Route path="/hub/edit" element={<ProtectedRoute><ShortcutsEdit /></ProtectedRoute>} />}
                    <Route path="/home" element={<Navigate to="/directory" replace />} />
                    <Route path="/feed" element={
                        <FeatureRoute flag="feed"><ProtectedRoute><Feed /></ProtectedRoute></FeatureRoute>
                    } />
                    <Route path="/login" element={<Login />} />
                    <Route path="/login/nostr" element={<Login nostr />} />
                    <Route path="/login/private" element={<PrivateAccount />} />
                    <Route path="/membership-connect" element={<MembershipConnect />} />
                    <Route path="/signup" element={<Signup />} />
                    {/* Invite-only sign-up: enter a code, or land from an invite link (the code after #) */}
                    <Route path="/invite" element={<Navigate to="/login" replace />} />
                    {/* NIP-55 Amber intent callback (public — used mid-login) */}
                    <Route path="/amber-callback" element={<AmberCallback />} />
                    {/* Relay-access voucher redemption + onboarding invite landing (public) */}
                    <Route path="/access/:code" element={<Navigate to="/membership-connect" replace />} />
                    <Route path="/join/:code" element={<Navigate to="/membership-connect" replace />} />

                    {/* Farm Directory and BIES Trusted: pages of their own, so members can put them in their bottom bar */}
                    <Route path="/directory" element={<DirectoryHome />} />
                    <Route path="/directory/:page/*" element={<DirectoryHome />} />
                    <Route path="/dining" element={<FeatureRoute flag="dining"><ProtectedRoute><DirectoryList key="dining" type="PROVIDER" section="dining" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/dining/new" element={<FeatureRoute flag="dining"><ProtectedRoute><CreateListing key="new-dining" type="PROVIDER" section="dining" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/health" element={<FeatureRoute flag="health"><ProtectedRoute><DirectoryList key="health" type="PROVIDER" section="health" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/health/new" element={<FeatureRoute flag="health"><ProtectedRoute><CreateListing key="new-health" type="PROVIDER" section="health" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/farms" element={<FeatureRoute flag="farms"><ProtectedRoute><DirectoryList type="FARM" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/farms/new" element={<FeatureRoute flag="farms"><ProtectedRoute><CreateListing key="new-farm" type="FARM" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/farms/:id" element={<FeatureRoute flag="farms"><MemberOrPreview section="farms"><ListingDetail /></MemberOrPreview></FeatureRoute>} />
                    <Route path="/farms/:id/edit" element={<FeatureRoute flag="farms"><ProtectedRoute><CreateListing editMode /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/trusted" element={<FeatureRoute flag="services"><ProtectedRoute><DirectoryList key="services" type="PROVIDER" section="services" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/trusted/new" element={<FeatureRoute flag="services"><ProtectedRoute><CreateListing key="new-business" type="PROVIDER" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/trusted/:id" element={<FeatureRoute flag="directories"><MemberOrPreview section="trusted"><ListingDetail /></MemberOrPreview></FeatureRoute>} />
                    <Route path="/trusted/:id/edit" element={<FeatureRoute flag="directories"><ProtectedRoute><CreateListing editMode /></ProtectedRoute></FeatureRoute>} />
                    {/* BIES Talents: members' skills and services, with their proof of work */}
                    <Route path="/talents" element={<FeatureRoute flag="talent"><ProtectedRoute><TalentList /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/talents/new" element={<FeatureRoute flag="talent"><ProtectedRoute><TalentForm key="new-talent" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/talents/:id" element={<FeatureRoute flag="talent"><MemberOrPreview section="talents"><TalentDetail /></MemberOrPreview></FeatureRoute>} />
                    <Route path="/talents/:id/edit" element={<FeatureRoute flag="talent"><ProtectedRoute><TalentForm editMode /></ProtectedRoute></FeatureRoute>} />
                    {/* Opportunities: investments, businesses for sale, jobs, partnerships, programs (the projects flag) */}
                    <Route path="/opportunities" element={<FeatureRoute flag="projects"><ProtectedRoute><OpportunityList /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/opportunities/new" element={<FeatureRoute flag="projects"><ProtectedRoute><OpportunityForm key="new-opportunity" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/opportunities/:id" element={<FeatureRoute flag="projects"><MemberOrPreview section="opportunities"><OpportunityDetail /></MemberOrPreview></FeatureRoute>} />
                    <Route path="/opportunities/:id/edit" element={<FeatureRoute flag="projects"><ProtectedRoute><OpportunityForm editMode /></ProtectedRoute></FeatureRoute>} />
                    {/* Marketplace: its own page too */}
                    {MARKETPLACE_ENABLED && (
                        <>
                            <Route path="/market" element={<FeatureRoute flag="marketplace"><ProtectedRoute><MarketplaceList /></ProtectedRoute></FeatureRoute>} />
                            <Route path="/market/new" element={<FeatureRoute flag="marketplace"><ProtectedRoute><CreateMarketListing /></ProtectedRoute></FeatureRoute>} />
                            <Route path="/market/:naddr/edit" element={<FeatureRoute flag="marketplace"><ProtectedRoute><CreateMarketListing editMode /></ProtectedRoute></FeatureRoute>} />
                            <Route path="/market/:naddr" element={<FeatureRoute flag="marketplace"><ProtectedRoute><MarketListingDetail /></ProtectedRoute></FeatureRoute>} />
                        </>
                    )}
                    {/* Their old paths under /discover (and "Certified", BIES Trusted's old name) still work */}
                    <Route path="/discover/farms/*" element={<Moved from="/discover/farms" to="/farms" />} />
                    <Route path="/discover/trusted/*" element={<Moved from="/discover/trusted" to="/trusted" />} />
                    <Route path="/discover/certified/*" element={<Moved from="/discover/certified" to="/trusted" />} />
                    <Route path="/discover/market/*" element={<Moved from="/discover/market" to="/market" />} />
                    <Route path="/discover/directory/new" element={<LegacyNewListing />} />
                    <Route path="/discover/directory/:id/edit" element={<FeatureRoute flag="directories"><ProtectedRoute><CreateListing editMode /></ProtectedRoute></FeatureRoute>} />
                    {/* Discover was projects and members: now Opportunities and Members (a search goes along) */}
                    <Route path="/discover" element={<Moved from="/discover" to="/members" />} />
                    <Route path="/events" element={<FeatureRoute flag="events"><ProtectedRoute><MemberDiscovery events /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/events/create" element={
                        <FeatureRoute flag="events"><ProtectedRoute><EventForm key="new" /></ProtectedRoute></FeatureRoute>
                    } />
                    <Route path="/events/propose" element={
                        <FeatureRoute flag="events"><ProtectedRoute><ProposeForm key="new" /></ProtectedRoute></FeatureRoute>
                    } />
                    <Route path="/events/propose/:id" element={
                        <FeatureRoute flag="events"><ProtectedRoute><ProposeFormById /></ProtectedRoute></FeatureRoute>
                    } />
                    <Route path="/events/my" element={
                        <FeatureRoute flag="events"><ProtectedRoute><MyEvents /></ProtectedRoute></FeatureRoute>
                    } />
                    <Route path="/events/edit/:id" element={
                        <FeatureRoute flag="events"><ProtectedRoute><EventForm key="edit" /></ProtectedRoute></FeatureRoute>
                    } />
                    <Route path="/events/:id" element={<FeatureRoute flag="events"><MemberOrPreview section="events"><EventDetailById /></MemberOrPreview></FeatureRoute>} />
                    <Route path="/events/new" element={<FeatureRoute flag="events"><ProtectedRoute><CreateEvent /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/events/:id/tickets" element={<FeatureRoute flag="events"><EventTickets /></FeatureRoute>} />
                    <Route path="/events/:id/host" element={<FeatureRoute flag="events"><EventHost /></FeatureRoute>} />
                    <Route path="/events/:id/attendees" element={<FeatureRoute flag="events"><ProtectedRoute><EventAttendees /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/members" element={<FeatureRoute flag="members"><ProtectedRoute><Discover key="members" /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/members/:userId/followers" element={<ProtectedRoute><FollowList key="followers" kind="followers" /></ProtectedRoute>} />
                    <Route path="/members/:userId/following" element={<ProtectedRoute><FollowList key="following" kind="following" /></ProtectedRoute>} />
                    <Route path="/members/:userId/network" element={<ProtectedRoute><FollowList key="network" kind="network" /></ProtectedRoute>} />
                    <Route path="/builders" element={<Navigate to="/members" replace />} />
                    <Route path="/builder/:id" element={<ProtectedRoute><PublicProfile type="builder" /></ProtectedRoute>} />
                    <Route path="/investors" element={<Navigate to="/members" replace />} />
                    <Route path="/investor/:id" element={<ProtectedRoute><PublicProfile type="investor" /></ProtectedRoute>} />
                    <Route path="/leaderboard" element={<FeatureRoute flag="points"><ProtectedRoute><Leaderboard /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/media" element={<Navigate to="/feed" replace />} />
                    <Route path="/news" element={<Navigate to="/feed" replace />} />
                    <Route path="/news/:slug" element={<Navigate to="/feed" replace />} />
                    <Route path="/about" element={<Navigate to="/directory" replace />} />
                    <Route path="/feedback" element={<FeatureRoute flag="feedback"><ProtectedRoute><Feedback /></ProtectedRoute></FeatureRoute>} />
                    <Route path="/cowork" element={<Navigate to="/events" replace />} />
                    {/* No build-time gate: the wallet page must stay reachable for
                        NWC-only users even if Coinos were re-disabled. Runtime-gated
                        by the 'zaps' slug only. */}
                    <Route path="/wallet" element={<MemberWallet />} />
                    {COURSES_ENABLED && (
                        <>
                            <Route path="/courses" element={<FeatureRoute flag="courses"><ProtectedRoute><CourseCatalog /></ProtectedRoute></FeatureRoute>} />
                            <Route path="/courses/:id" element={<FeatureRoute flag="courses"><ProtectedRoute><CourseDetail /></ProtectedRoute></FeatureRoute>} />
                            <Route path="/courses/:id/lesson/:lessonId" element={<FeatureRoute flag="courses"><ProtectedRoute><LessonPlayer /></ProtectedRoute></FeatureRoute>} />
                        </>
                    )}
                    {BOUNTIES_ENABLED && (
                        <>
                            <Route path="/bounties" element={<Navigate to="/opportunities" replace />} />
                            {/* /new must be declared before /:id */}
                            <Route path="/bounties/new" element={<Navigate to="/opportunities/new" replace />} />
                            <Route path="/bounties/:id" element={<Navigate to="/opportunities" replace />} />
                        </>
                    )}

                    {/* Protected Routes */}
                    {/* Specific Dashboard Routes */}
                    <Route path="/dashboard" element={
                        <FeatureRoute flag={/^\/dashboard\/(?:builder\/(?:new-course|course\/)|courses(?:\/|$))/.test(location.pathname) ? "courses" : "dashboard"}>
                            <ProtectedRoute>
                                <Dashboard />
                            </ProtectedRoute>
                        </FeatureRoute>
                    }>
                        <Route index element={<Overview />} />
                        <Route path="projects" element={<Navigate to="/opportunities?mine=1" replace />} />
                        {/* The member app has its own Your events (YourEvents, at /events/my). */}
                        <Route path="events" element={MEMBER_TEST ? <Navigate to="/events/my" replace /> : <FeatureRoute flag="events"><MyEvents /></FeatureRoute>} />
                        <Route path="courses" element={<MyCourses />} />
                        <Route path="following" element={<Following />} />
                        <Route path="messages" element={<FeatureRoute flag="messages"><Messages /></FeatureRoute>} />
                        <Route path="analytics" element={<Analytics />} />
                        <Route path="settings" element={<Settings />} />
                        {/* Sub-routes */}
                        <Route path="builder/new-project" element={<LegacyNewProject />} />
                        {COURSES_ENABLED && (
                            <>
                                <Route path="builder/new-course" element={<NewCourse />} />
                                <Route path="builder/course/:id" element={<CourseBuilder />} />
                                <Route path="builder/course/:id/extras" element={<CourseExtras />} />
                                <Route path="builder/course/:courseId/lesson/new" element={<LessonEditor />} />
                                <Route path="builder/course/:courseId/lesson/:lessonId" element={<LessonEditor />} />
                            </>
                        )}
                    </Route>

                    {/* Admin Routes */}
                    <Route path="/admin" element={
                        <AdminRoute>
                            <AdminDashboard />
                        </AdminRoute>
                    }>
                        <Route index element={<AdminOverview />} />
                        <Route path="buildy/*" element={<AdminBuildy />} />
                        {/* Buildy's Explorer interviews: the queue, each application (/admin/buildy/explorer/:id) and its settings. */}
                        <Route path="buildy/explorer/*" element={<AdminExplorer />} />
                        <Route path="buildy/inbox/*" element={<AdminBuildyInbox />} />
                        {/* Media Engine applicants from the website: the queue, each lead (/admin/buildy/media-leads/:id) and its settings. */}
                        <Route path="buildy/media-leads/*" element={<AdminMediaLeads />} />
                        <Route path="buildy/interview" element={<AdminExplorerSettings />} />
                        {/* Staff → CRM (beta): applicants and contacts with Buildy's profiles (/admin/crm/:id). */}
                        <Route path="crm/*" element={<AdminCrm />} />
                        <Route path="projects" element={<AdminProjects />} />
                        <Route path="events" element={<AdminEvents />} />
                        <Route path="users" element={<AdminUsers />} />
                        <Route path="points" element={<AdminPoints />} />
                        <Route path="audit-log" element={<AdminAuditLog />} />
                        <Route path="reports" element={<AdminReports />} />
                        <Route path="feedback" element={<AdminFeedback />} />
                        <Route path="features" element={<AdminFeatures />} />
                        {COURSES_ENABLED && <Route path="courses" element={<AdminCourses />} />}
                    </Route>

                    <Route path="/project/:id" element={<ProjectMoved />} />

                    {/* The member app's name step is a page (the design study's profileSetup); elsewhere it opens over the app (ProfileGate). */}
                    <Route path="/profile-setup" element={MEMBER_TEST ? <ProtectedRoute><ProfileSetup /></ProtectedRoute> : <Navigate to="/directory" replace />} />
                    {MEMBER_TEST && <Route path="/welcome" element={<Navigate to="/directory" replace />} />}
                    <Route path="/profile" element={
                        <ProtectedRoute>
                            <Profile />
                        </ProtectedRoute>
                    } />
                    <Route path="/profile/edit" element={
                        <ProtectedRoute>
                            <ProfileEdit />
                        </ProtectedRoute>
                    } />
                    <Route path="/messages" element={
                        <FeatureRoute flag="messages">
                            <ProtectedRoute>
                                <Messages />
                            </ProtectedRoute>
                        </FeatureRoute>
                    } />
                    {MEMBER_TEST && walletSettingsRoutes(!!user)}
                    <Route path="/settings" element={
                        <ProtectedRoute>
                            <Settings />
                        </ProtectedRoute>
                    } />
                    <Route path="/settings/your-key" element={
                        <ProtectedRoute>
                            <TakeYourKey />
                        </ProtectedRoute>
                    } />
                    <Route path="/settings/blocked" element={
                        <ProtectedRoute>
                            <BlockedMembers />
                        </ProtectedRoute>
                    } />
                    {MEMBER_TEST && <Route path="/settings/community-notifications" element={<ProtectedRoute><CommunityAlertSettings /></ProtectedRoute>} />}
                    <Route path="/settings/notifications" element={
                        <ProtectedRoute>
                            <NotificationSettings />
                        </ProtectedRoute>
                    } />
                    <Route path="/settings/nostr" element={
                        <ProtectedRoute>
                            <NostrSettings />
                        </ProtectedRoute>
                    } />
                    <Route path="/settings/nostr/identity" element={
                        <ProtectedRoute>
                            <NostrSettings identity />
                        </ProtectedRoute>
                    } />
                    <Route path="/settings/nostr/key" element={
                        <ProtectedRoute>
                            <NostrKeys />
                        </ProtectedRoute>
                    } />
                    <Route path="/settings/privacy" element={
                        <ProtectedRoute>
                            <PrivacySettings />
                        </ProtectedRoute>
                    } />
                    <Route path="/albums/:id" element={<ProtectedRoute><AlbumPage /></ProtectedRoute>} />
                    {CUSTOM_BOTTOM_NAV_ENABLED && (
                        <Route path="/settings/navbar" element={
                            <ProtectedRoute>
                                <CustomizeNavbar />
                            </ProtectedRoute>
                        } />
                    )}
                    <Route path="/notifications" element={
                        <FeatureRoute flag="notifications"><ProtectedRoute><Notifications /></ProtectedRoute></FeatureRoute>
                    } />

                    {/* 404 Catch-all */}
                    <Route path="*" element={
                        <ProtectedRoute><NotFound /></ProtectedRoute>
                    } />
                </Routes>}
                </Suspense>
            </SwipeContent>
            {user && location.pathname !== '/settings/navbar' && <MobileBottomNav />}
            {/* Gamification toasts are part of the `points` feature */}
            {user && pointsEnabled && <GamificationToast />}
            {/* Unconditional: NIP-46 auth-url toasts must show during login, pre-auth */}
            <SignerToast />
            {/* Which build is running: for admins checking a deploy, not for members. */}
            {user?.isAdmin && <VersionIndicator />}
        </>
    );
};

// The wallet and navigation reset when the signed-in identity changes.
// The deletion page must live beyond that reset to display the server's result.
function AccountDeletionScreen() {
    const { loading, user } = useAuth();
    // A member deletes from Settings in the app's own chrome (the design
    // study's deleteAccount); the page hides it once deleting starts.
    const chrome = MEMBER_TEST && hasCommunityAccess(user);
    useSectionSwipeBack();
    useScrollMemory();
    useEffect(() => {
        if (loading) return undefined;
        const frame = requestAnimationFrame(hideLaunchScreen);
        return () => cancelAnimationFrame(frame);
    }, [loading]);
    return <>
        <BackButtonListener /><SystemBarsSync />
        {chrome && <Navbar />}
        <main className={'account-deletion-screen' + (chrome ? ' app-content' : '')}><Suspense fallback={<PageLoading />}><DeleteAccount /></Suspense></main>
        {chrome && <MobileBottomNav />}
    </>;
}

const SessionExit = lazyPage(() => import('./pages/SessionExit'));

function AppScreens() {
    return <Routes>
        <Route path="/logout" element={<Suspense fallback={<PageLoading />}><SessionExit /></Suspense>} />
        <Route path="/settings/delete-account" element={<AccountDeletionScreen />} />
        <Route path="*" element={MEMBER_TEST && !LIVE_MEMBERS ? <SatlantisWalletProvider><AppContent /></SatlantisWalletProvider> : <AppContent />} />
    </Routes>;
}

function App() {
    return (
        <Router basename="/">
        <AuthProvider>
            <ThemeProvider>
                <ViewProvider>
                    <BottomNavProvider>
                        <UserModeProvider>
                            <LightboxProvider>
                                <FeatureFlagsProvider>
                                    <AppScreens />
                                </FeatureFlagsProvider>
                            </LightboxProvider>
                        </UserModeProvider>
                    </BottomNavProvider>
                </ViewProvider>
            </ThemeProvider>
        </AuthProvider>
        </Router>
    );
}

export default App;
