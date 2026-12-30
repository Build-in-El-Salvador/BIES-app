import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { authService } from '../services/authService';
import { BiesWebSocket, communityApi, notificationsApi } from '../services/api';
import { notifyIncomingMessage, subscribeToPush, unsubscribeFromPush } from '../utils/notificationManager';
import { isNativePlatform } from '../utils/platform';
import { initNativePush, nativePushToken, forgetNativePushToken, setNativeBadge, registerNativePushIfAllowed, pushWanted } from '../services/pushService';
import { nostrSigner } from '../services/nostrSigner';
import { toSignerError, signerErrorKey, MAX_SIGNER_MESSAGE } from '../services/signerError';
import i18n from '../i18n';
import { keytrService } from '../services/keytrService';
import { PASSKEY_ENABLED, MEMBER_TEST, hasCommunityAccess } from '../config/featureFlags';
import PasskeyMigratePrompt from '../components/PasskeyMigratePrompt';
import PushPermissionPrompt from '../components/PushPermissionPrompt';
import TermsGate from '../components/moderation/TermsGate';
import ProfileGate from '../components/ProfileGate';
import { needsProfile } from '../utils/profileComplete';

/** Login-screen text for a remote-signer failure (string rejections included). */
function signerErrorText(err) {
    const error = toSignerError(err);
    const known = signerErrorKey(error);
    // Error objects pass through toSignerError untouched, and some carry signer
    // text too (nostr-tools quotes the bunker's reply), so cap them here.
    return known ? i18n.t(known.key, known.params) : String(error.message ?? '').slice(0, MAX_SIGNER_MESSAGE);
}

const AuthContext = createContext();

export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children, membershipPair = false }) => {
    const [user, setUser] = useState(null);
    // For handlers registered once, which would otherwise see the first `user`.
    const userRef = useRef(null);
    useEffect(() => { userRef.current = user; }, [user]);
    const [loading, setLoading] = useState(true);
    const [wsClient, setWsClient] = useState(null);
    // The member app decides by membership alone; ATTENDEE is an older-app role.
    const liveConnectionAllowed = (who) => Boolean(who?.id) && !membershipPair && hasCommunityAccess(who) && (MEMBER_TEST || who.role !== 'ATTENDEE');
    const [notifications, setNotifications] = useState([]);
    const [unreadCount, setUnreadCount] = useState(0);
    // When they last opened their notifications (the server's): the bell and the
    // app icon count the unread ones after it. null: every unread one.
    const [notificationsSeenAt, setNotificationsSeenAt] = useState(null);
    const [showMigratePrompt, setShowMigratePrompt] = useState(false);
    const [showPushPrompt, setShowPushPrompt] = useState(false);

    // The terms of use come before everything else, once per version; then
    // a name and photo, for members who don't have both yet.
    const termsPending = !!user && user.termsAccepted === false;
    // Deleting the account needs neither the terms nor a name: that page
    // holds the two sheets back while it's open (DeleteAccount.jsx).
    const [gatesHeld, holdGates] = useState(false);
    const [linkingMembership, setLinkingMembership] = useState(membershipPair);
    const profilePending = !MEMBER_TEST && user?.role !== 'ATTENDEE' && hasCommunityAccess(user) && !termsPending && needsProfile(user);
    const [preview, setPreview] = useState(null);
    const previewKey = MEMBER_TEST && hasCommunityAccess(user) && !termsPending && needsProfile(user) ? user.nostrPubkey : null;
    useEffect(() => {
        if (!previewKey) return undefined;
        let cancelled = false;
        communityApi.read('profile').then(({ profile }) => {
            if (!cancelled) setPreview({ key: previewKey, profile });
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [previewKey]);
    const previewProfile = preview && preview.key === previewKey ? preview.profile : null;
    useEffect(() => {
        // A request refused for want of the current terms (api.js).
        const onTermsRequired = (e) => setUser((prev) => (prev
            ? { ...prev, termsAccepted: false, termsVersion: e.detail?.termsVersion || prev.termsVersion }
            : prev));
        window.addEventListener('bies:terms-required', onTermsRequired);
        return () => window.removeEventListener('bies:terms-required', onTermsRequired);
    }, []);
    // Work that has to wait for the terms (a profile is public): resolves
    // true once they are accepted, false if the member signs out instead.
    const termsWaiters = useRef([]);
    const settleTermsWaiters = (accepted) => {
        termsWaiters.current.splice(0).forEach((resolve) => resolve(accepted));
    };
    const whenTermsAccepted = useCallback((forUser) => {
        if (!forUser || forUser.termsAccepted !== false) return Promise.resolve(!!forUser);
        return new Promise((resolve) => termsWaiters.current.push(resolve));
    }, []);
    const handleTermsAccepted = useCallback((updated) => {
        setUser((prev) => {
            const next = prev ? { ...prev, ...updated } : updated;
            authService.setCachedUser(next);
            return next;
        });
        settleTermsWaiters(true);
    }, []);

    // Saving a new passkey is opt-in from Settings → Nostr key only: keytr
    // 0.8.0 registration needs PRF, which many browsers and password managers
    // lack, so it is not offered after login. Existing passkeys keep working.

    // ─── KiH → PRF migration prompt ─────────────────────────────────────────

    /**
     * After an explicit passkey login, offer to upgrade legacy KiH (v=3)
     * credentials to PRF. Silent when PRF is unavailable (KiH login keeps
     * working), snoozed for 7 days on dismissal.
     */
    const maybePromptKihMigration = useCallback(async () => {
        if (!PASSKEY_ENABLED) return;
        const info = keytrService.getLastLoginKihInfo();
        if (!info?.hasKih) return;
        if (sessionStorage.getItem('bies_kih_migration_prompt_dismissed')) return;
        const snooze = Number(localStorage.getItem('bies_kih_migration_snooze_until') || 0);
        if (Date.now() < snooze) return;

        const prf = await keytrService.checkPrfSupport();
        if (!prf.supported) return;

        setShowMigratePrompt(true);
    }, []);

    const dismissMigratePrompt = useCallback(() => {
        sessionStorage.setItem('bies_kih_migration_prompt_dismissed', '1');
        localStorage.setItem('bies_kih_migration_snooze_until', String(Date.now() + 7 * 24 * 3600 * 1000));
        setShowMigratePrompt(false);
    }, []);

    const handleMigrated = useCallback(() => {
        setShowMigratePrompt(false);
    }, []);

    // ─── Session restore on mount ──────────────────────────────────────────

    useEffect(() => {
        let mounted = true;

        authService.restoreSession({ atLaunch: true })
            .then((user) => {
                if (!mounted) return;
                if (user) {
                    setUser(user);
                    initWebSocket(user);
                    // Notifications: the bell fetches them when it mounts.
                    // Warm up the NIP-46 connection so the first signing action
                    // doesn't stall on a cold reconnect. Guarded to bunker mode
                    // only — tryRestore() for 'nsec' would fire a WebAuthn prompt.
                    if (!membershipPair && nostrSigner.storedMethod === 'bunker') {
                        nostrSigner.tryRestore().catch(() => {});
                    }
                }
            })
            .finally(() => {
                if (mounted) setLoading(false);
            });

        // The session ended without a logout here: the server said so (ban,
        // expiry, logout elsewhere) or another tab signed out. Forget this
        // device's secrets too, as logout does.
        const handleUnauthorized = () => {
            if (userRef.current) {
                // Tell the server too (best effort), so this phone stops getting
                // the account's notifications, and stop this browser's.
                authService.logout({ pushToken: nativePushToken() }).catch(() => { });
                forgetNativePushToken();
                if (!isNativePlatform()) unsubscribeFromPush().catch(() => { });
            }
            setUser(null);
            setNotifications([]);
            setUnreadCount(0);
            setNotificationsSeenAt(null);
            setShowPushPrompt(false);
            setWsClient((prev) => { prev?.disconnect(); return null; });
        };
        window.addEventListener('bies:unauthorized', handleUnauthorized);

        // Tabs share localStorage: when another tab signs out (or site data is
        // cleared), sign out here as well.
        const handleStorage = (e) => {
            if ((e.key === 'bies_token' || e.key === null) && !localStorage.getItem('bies_token')) {
                handleUnauthorized();
            }
        };
        window.addEventListener('storage', handleStorage);

        return () => {
            mounted = false;
            window.removeEventListener('bies:unauthorized', handleUnauthorized);
            window.removeEventListener('storage', handleStorage);
        };
    }, []);

    // ─── Push subscription ─────────────────────────────────────────────────
    //
    // Three cases after login:
    //   1. Permission already granted — silently (re)subscribe, no UI.
    //   2. Permission default (never asked) — show the non-blocking banner
    //      so the user can enable it with a click (required by browsers;
    //      Notification.requestPermission() needs a user gesture).
    //   3. Permission denied — do nothing; respect the user's choice.
    //
    // The banner is sessionStorage-gated so it only shows once per session.

    const initPushSubscription = useCallback(async () => {
        // Native shells have no Service Worker / PushManager — use the APNs
        // (Capacitor PushNotifications) path instead and skip the entire
        // web-push / PushPermissionPrompt flow below.
        if (isNativePlatform()) { initNativePush(); return; }
        if (MEMBER_TEST || !pushWanted()) return;

        if (!('Notification' in window) || !('PushManager' in window)) return;

        if (Notification.permission === 'granted') {
            try {
                const { publicKey } = await notificationsApi.getVapidKey();
                if (!publicKey) return;
                const subscription = await subscribeToPush(publicKey);
                if (subscription) await notificationsApi.pushSubscribe(subscription);
            } catch {
                // Push is best-effort — silent failure
            }
            return;
        }

        if (Notification.permission === 'default') {
            if (sessionStorage.getItem('bies_push_prompt_dismissed')) return;
            setShowPushPrompt(true);
        }
    }, []);

    const dismissPushPrompt = useCallback(() => {
        sessionStorage.setItem('bies_push_prompt_dismissed', '1');
        setShowPushPrompt(false);
    }, []);

    // ─── WebSocket setup ───────────────────────────────────────────────────

    const notificationRequest = useRef(0);
    const fetchInitialNotifications = useCallback(async () => {
        const owner = userRef.current?.id;
        const request = ++notificationRequest.current;
        try {
            const result = await notificationsApi.list({ limit: 50 });
            if (request !== notificationRequest.current || userRef.current?.id !== owner) return;
            const list = result?.data || result;
            if (Array.isArray(list)) {
                const count = result.unreadCount ?? list.filter(n => !n.isRead).length;
                setNotifications(list);
                setUnreadCount(count);
                setNativeBadge(count);
                if (result && 'seenAt' in result) setNotificationsSeenAt(result.seenAt || null);
            }
        } catch { /* Keep the last confirmed count while offline. */ }
    }, []);

    // They opened their notifications, showing those up to `upTo` (the newest
    // on the list): the badge starts again from zero, as on Facebook. Each one
    // stays unread (highlighted) until it's opened.
    const markNotificationsSeen = useCallback(async (upTo) => {
        const owner = userRef.current?.id;
        if (!owner || !Number.isFinite(Date.parse(upTo))) return;
        try {
            await notificationsApi.seen(upTo);
        } catch { /* Refresh from the server when marking seen fails. */ }
        if (userRef.current?.id === owner) await fetchInitialNotifications();
    }, [fetchInitialNotifications]);

    const memberId = hasCommunityAccess(user) ? user.id : null;
    useEffect(() => {
        if (loading) return;
        if (!memberId) {
            setNativeBadge(0);
            return;
        }
        const resume = () => {
            if (document.visibilityState !== 'visible') return;
            fetchInitialNotifications();
            registerNativePushIfAllowed();
        };
        fetchInitialNotifications();
        window.addEventListener('bies:notifications-changed', fetchInitialNotifications);
        document.addEventListener('visibilitychange', resume);
        return () => {
            notificationRequest.current++;
            window.removeEventListener('bies:notifications-changed', fetchInitialNotifications);
            document.removeEventListener('visibilitychange', resume);
        };
    }, [memberId, loading, fetchInitialNotifications]);

    // Asking for push waits until the terms and the name step are done: on a
    // first sign-in the system prompt would open over them (App Review 4.5.4).
    const pushMember = !termsPending && !profilePending ? memberId : null;
    useEffect(() => {
        if (!loading && pushMember) initPushSubscription();
    }, [pushMember, loading, initPushSubscription]);

    const initWebSocket = useCallback((user) => {
        if (!liveConnectionAllowed(user)) return null;
        let connectedBefore = false;
        const ws = new BiesWebSocket(
            // onMessage
            (msg) => {
                if (msg.type === 'audio_call') window.dispatchEvent(new Event('bies:call-changed'));
                // Admins: a WhatsApp chat on the BIES number changed (Staff → Buildy → WhatsApp inbox).
                if (msg.type === 'buildy_chat') window.dispatchEvent(new CustomEvent('bies:buildy-chat', { detail: { kind: msg.kind, id: msg.id } }));
                if (msg.type === 'notification') {
                    setNotifications((prev) => [msg.notification, ...prev]);
                    fetchInitialNotifications();
                    if (msg.notification.type === 'NEW_MESSAGE') window.dispatchEvent(new Event('bies:direct-message'));
                }
                // Play sound + browser notification for incoming DMs (app-wide)
                if (msg.type === 'new_message' && msg.message) {
                    const m = msg.message;
                    notifyIncomingMessage(
                        m.id || m.nostrEventId || ('ws-' + Date.now()),
                        m.senderName || 'New message',
                        m.content || 'You have a new message',
                        () => { window.location.href = '/messages'; }
                    );
                }
                // Gamification broadcasts (level-ups, monthly winners) → global toast
                if (msg.type === 'gamification') {
                    window.dispatchEvent(new CustomEvent('bies:gamification', { detail: msg }));
                }
            },
            // onConnect: after a reconnect (the socket closes when its token
            // expires, every 15 minutes), catch up on what came in meanwhile.
            () => {
                if (connectedBefore) fetchInitialNotifications();
                connectedBefore = true;
            },
            // onDisconnect
            null
        );
        ws.connect();
        setWsClient(ws);

        return ws;
    }, [membershipPair, initPushSubscription]);

    // Access can arrive after the app has started (a membership linked, an
    // admin's grant) or go away: the live connection follows it, not only
    // sign-in and restore.
    useEffect(() => {
        const allowed = liveConnectionAllowed(user);
        if (allowed && !wsClient) initWebSocket(user);
        else if (!allowed && wsClient) setWsClient((prev) => { prev?.disconnect(); return null; });
    }, [user?.id, user?.communityAccess, user?.role, wsClient, initWebSocket]);

    // ─── Auth actions ──────────────────────────────────────────────────────

    const loginWithNostr = async () => {
        try {
            const user = await authService.loginWithNostr();
            setUser(user);
            initWebSocket(user);
            return { success: true, user };
        } catch (error) {
            return { success: false, reason: error.data?.reason, error: error.message };
        }
    };

    /**
     * Email sign-in, step 1: send a 6-digit code. Errors carry the server's
     * `reason` and `retryAfterSeconds` so the screen can explain a wait.
     */
    const requestEmailCode = async (email, lang) => {
        try {
            const result = await authService.requestEmailCode(email, lang);
            return { success: true, ...result };
        } catch (error) {
            return { success: false, ...(error.data || {}), error: error.message };
        }
    };

    /**
     * Email sign-in, step 2: the code. Creates the account the first time.
     * Errors carry `reason` ('invalid_code' | 'code_expired' | …) and
     * `attemptsLeft`.
     */
    const loginWithEmailCode = async (email, code) => {
        try {
            const { user, isNewUser } = await authService.loginWithEmailCode(email, code);
            setUser(user);
            initWebSocket(user);
            return { success: true, user, isNewUser };
        } catch (error) {
            return { success: false, ...(error.data || {}), error: error.message };
        }
    };

    /**
     * Invite-only sign-up: the email code was right, but a new account needs
     * an invite code. `signupTicket` came with that answer.
     */
    const signUpWithInvite = async (email, signupTicket, inviteCode) => {
        try {
            const { user, isNewUser } = await authService.signUpWithInvite(email, signupTicket, inviteCode);
            setUser(user);
            initWebSocket(user);
            return { success: true, user, isNewUser };
        } catch (error) {
            return { success: false, ...(error.data || {}), error: error.message };
        }
    };

    const loginWithNsec = async (nsec, options) => {
        try {
            const user = await authService.loginWithNsec(nsec, options);
            setUser(user);
            initWebSocket(user);
            return { success: true, user };
        } catch (error) {
            return { success: false, reason: error.data?.reason, error: error.message };
        }
    };

    const loginWithSeedPhrase = async (mnemonic) => {
        try {
            const user = await authService.loginWithSeedPhrase(mnemonic);
            setUser(user);
            initWebSocket(user);
            return { success: true, user };
        } catch (error) {
            return { success: false, reason: error.data?.reason, error: error.message };
        }
    };



    const loginWithBunker = async (bunkerInput) => {
        try {
            const user = await authService.loginWithBunker(bunkerInput);
            setUser(user);
            initWebSocket(user);
            return { success: true, user };
        } catch (error) {
            return { success: false, reason: error.data?.reason, error: signerErrorText(error) };
        }
    };


    /**
     * Adopt a user whose JWT was already established outside AuthContext
     * (the Amber NIP-55 callback route — authService.finishAmberLogin).
     * Wires React state + WebSocket and returns the post-login target path.
     */
    const completeExternalLogin = (user) => {
        setUser(user);
        initWebSocket(user);
        return '/directory';
    };

    /**
     * Login with an already-paired BunkerSigner (nostrconnect:// QR flow).
     * Same pipeline as loginWithBunker, minus the pairing step.
     */
    const loginWithNostrConnect = async (signer) => {
        try {
            const user = await authService.loginWithConnectedBunker(signer);
            setUser(user);
            initWebSocket(user);
            return { success: true, user };
        } catch (error) {
            return { success: false, reason: error.data?.reason, error: signerErrorText(error) };
        }
    };

    const loginWithPasskey = async () => {
        try {
            const user = await authService.loginWithPasskey();
            setUser(user);
            initWebSocket(user);
            maybePromptKihMigration();
            return { success: true, user };
        } catch (error) {
            if (error.cancelled) return { success: false, cancelled: true };
            return { success: false, reason: error.data?.reason, error: error.message };
        }
    };

    const logout = () => {
        settleTermsWaiters(false);
        wsClient?.disconnect();
        setWsClient(null);
        // The logout request also removes this phone's push registration; a
        // browser stops its own push subscription.
        authService.logout({ pushToken: nativePushToken() });
        forgetNativePushToken();
        if (!isNativePlatform()) unsubscribeFromPush().catch(() => { });
        setUser(null);
        setShowPushPrompt(false);
        setNotifications([]);
        setUnreadCount(0);
        setNotificationsSeenAt(null);
    };

    const updateRole = async (role) => {
        const result = await authService.updateRole(role);
        setUser((prev) => ({ ...prev, role: result.role }));
        return result;
    };

    const applyAccess = useCallback((id, communityAccess, live) => {
        const isAdmin = live?.isAdmin === true;
        const role = live?.role ?? 'MEMBER';
        const cached = authService.getCachedUser();
        if (cached?.id === id && (cached.communityAccess !== communityAccess || cached.isAdmin !== isAdmin || cached.role !== role)) {
            authService.setCachedUser({ ...cached, communityAccess, isAdmin, role });
        }
        setUser(current => {
            if (current?.id !== id || (current.communityAccess === communityAccess && current.isAdmin === isAdmin && current.role === role)) return current;
            return { ...current, communityAccess, isAdmin, role };
        });
    }, []);

    const refreshUser = async () => {
        const updated = await authService.restoreSession();
        if (updated) setUser(updated);
        return updated;
    };

    const clearNotificationCount = () => setUnreadCount(0);

    return (
        <AuthContext.Provider value={{
            user, previewProfile,
            loading,
            wsClient,
            notifications,
            unreadCount,
            notificationsSeenAt,
            markNotificationsSeen,
            clearNotificationCount,
            refreshNotifications: fetchInitialNotifications,
            loginWithNostr,
            loginWithNsec,
            loginWithSeedPhrase,
            loginWithBunker,
            loginWithNostrConnect,
            completeExternalLogin,
            loginWithPasskey,
            requestEmailCode,
            loginWithEmailCode,
            signUpWithInvite,
            logout,
            updateRole,
            refreshUser, applyAccess,
            whenTermsAccepted,
            holdGates,
            setLinkingMembership,
            isAuthenticated: !!user,
            isBuilder: user?.role === 'BUILDER',
            isInvestor: user?.role === 'INVESTOR',
            isMod: user?.role === 'MOD',
            isAdmin: !!user?.isAdmin,
            isStaff: !!user?.isAdmin || user?.role === 'MOD',
        }}>
            {children}
            {termsPending && !gatesHeld && (
                <TermsGate user={user} onAccepted={handleTermsAccepted} onSignOut={logout} />
            )}
            {profilePending && !gatesHeld && !linkingMembership && (
                <ProfileGate key={user.id} user={user} onDone={refreshUser} onSignOut={logout} />
            )}
            {showMigratePrompt && !linkingMembership && !termsPending && !profilePending && (
                <PasskeyMigratePrompt
                    onClose={dismissMigratePrompt}
                    onMigrated={handleMigrated}
                />
            )}
            {showPushPrompt && !linkingMembership && !showMigratePrompt && !termsPending && !profilePending && (
                <PushPermissionPrompt onClose={dismissPushPrompt} />
            )}
        </AuthContext.Provider>
    );
};
