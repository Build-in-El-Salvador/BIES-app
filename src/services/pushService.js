/**
 * Native push (APNs / FCM) service.
 *
 * Web push is handled elsewhere (public/sw.js + notificationManager). This
 * module is the native counterpart: it obtains the platform device token via
 * the Capacitor PushNotifications plugin and registers it with the backend so
 * the server can deliver push through APNs on iOS.
 *
 * IMPORTANT: like the rest of the shared code, this file never imports any
 * @capacitor/* package. The plugin is reached only through the runtime
 * `window.Capacitor.Plugins` registry the native shell injects, so the web
 * bundle stays unchanged and this is a complete no-op on web (and on any
 * native shell that doesn't bundle the PushNotifications plugin).
 */

import { isNativePlatform, getPlatform } from '../utils/platform';
import { notificationsApi } from './api';
import { ANDROID_PUSH_ENABLED } from '../config/featureFlags';
import { isAppPath } from '../utils/appPaths';
import { appPathFromUrl } from '../utils/appLinks';
import { publicUrl } from '../utils/publicUrl';

// initNativePush runs on every login and session restore, so guard the
// listener binding with a module-level flag — otherwise a single tap would
// fire multiple navigations.
let binding;

// What this copy of the app pushes, by its feature switches (App.jsx sets it
// once they're known): while an admin has Notifications switched off the app
// icon has no badge, and, unless chat (Messages, Community) still sends its
// alerts, the phone isn't registered for push and iOS isn't asked. Until the
// switches are known (a first launch), a registration waits for them.
let scope = null;
let waiting = null; // 'init' | 'register', asked for before the switches were known

/** Set what's pushed: `{ push, badge }` (see `scope`). */
export function setPushScope({ push = true, badge = true } = {}) {
    const badgeBack = badge && scope?.badge === false;
    scope = { push: !!push, badge: !!badge };
    if (!scope.badge) setNativeBadge(0);
    // Back on: the icon shows the unread count again.
    else if (badgeBack) window.dispatchEvent(new Event('bies:notifications-changed'));
    const next = scope.push ? waiting : null;
    waiting = null;
    if (next === 'init') initNativePush();
    else if (next === 'register') registerNativePushIfAllowed();
}

/** Whether this phone or browser should be registered for push (yes while the switches aren't known). */
export const pushWanted = () => scope?.push !== false;

// Whether a registration may go ahead now; if the switches aren't known yet, it waits for them.
function pushAllowed(kind) {
    if (scope) return scope.push;
    if (waiting !== 'init') waiting = kind;
    return false;
}

// Last device token we captured, so logout can best-effort unregister it.
// Kept across launches too: logout must be able to send it even before this
// launch's registration has answered.
let lastToken = null;
const TOKEN_KEY = 'bies_push_token';
const rememberToken = (value) => {
    lastToken = value;
    try { if (value) localStorage.setItem(TOKEN_KEY, value); else localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ }
};

/** Fired on window when this phone's notification permission may have changed. */
export const PERMISSION_EVENT = 'bies:push-permission';

/** Fired on window when a tapped notification has a page to open (takeTappedPath). */
export const OPEN_PATH_EVENT = 'bies:push-open';

// The page the last tapped notification opens, until the app's router takes
// it: a tap that launches the app arrives before the router is up.
let tappedPath = null;

/** The page a tapped notification opens, once (AppLinkListener navigates to it). */
export function takeTappedPath() {
    const path = tappedPath;
    tappedPath = null;
    return path;
}

/** A notification's link as an in-app path: "/feed?post=…", or this site's full address. */
function tappedLinkPath(url) {
    if (isAppPath(url)) return url;
    return appPathFromUrl(url, publicUrl(''));
}

/**
 * Android shows a notification by its channel: only a channel of high
 * importance pops up on screen. BIES's (the one the server names,
 * fcm.service.ts, and the app's manifest defaults to) is made here before
 * registering; making it again changes nothing.
 */
const ANDROID_CHANNEL = { id: 'bies_alerts', name: 'BIES', description: 'Messages, events and other BIES alerts', importance: 4, sound: 'default', vibration: true };
async function ensureAndroidChannel(push) {
    if (getPlatform() !== 'android' || !push.createChannel) return;
    try {
        await push.createChannel(ANDROID_CHANNEL);
    } catch (err) {
        console.warn('[Push] Could not make the Android channel:', err);
    }
}

/** The runtime PushNotifications plugin, or null on web / older shells. */
function getPlugin() {
    return (typeof window !== 'undefined' && window.Capacitor?.Plugins?.PushNotifications) || null;
}

// Wait for each native listener before registration can emit its token.
function bindListeners(push) {
    if (binding) return binding;
    const handles = [];
    const pending = [];
    const bind = (event, callback) => pending.push(Promise.resolve(push.addListener(event, callback))
        .then(handle => handles.push(handle)));
    binding = (async () => {
        bind('registration', (token) => {
            const value = token?.value;
            if (!value) return;
            rememberToken(value);
            notificationsApi.deviceTokenRegister(value, getPlatform()).catch(error => {
                console.warn('[Push] Could not register this device with BIES:', error?.status);
            });
        });

        bind('registrationError', (err) => {
            console.warn('[Push] Native registration error:', err?.error || err);
        });

        // Tapping a delivered notification opens its page (getNotificationUrl
        // on the server) in the app, through its router: no reload, and the
        // signed-in app stays as it was. Anything else isn't followed.
        bind('pushNotificationReceived', notification => {
            window.dispatchEvent(new Event('bies:notifications-changed'));
            if (notification?.data?.type === 'NEW_MESSAGE') window.dispatchEvent(new Event('bies:direct-message'));
        });
        bind('pushNotificationActionPerformed', (action) => {
            if (action?.actionId === 'dismiss') return;
            const path = tappedLinkPath(action?.notification?.data?.url);
            if (!path) return;
            tappedPath = path;
            window.dispatchEvent(new Event(OPEN_PATH_EVENT));
        });
        const results = await Promise.allSettled(pending);
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
    })().catch(async error => {
        await Promise.allSettled(pending);
        await Promise.allSettled(handles.map(handle => handle?.remove?.()));
        binding = undefined;
        throw error;
    });
    return binding;
}

/**
 * Register this device for native push and send the token to the backend.
 * Safe to call repeatedly; no-op unless running in a native shell that has the
 * PushNotifications plugin. Never throws.
 */
export async function initNativePush() {
    if (!isNativePlatform() || !pushAllowed('init')) return;
    // Android push needs Firebase (google-services.json) and server-side FCM,
    // neither of which exists yet. Skip rather than call register() without it.
    if (getPlatform() === 'android' && !ANDROID_PUSH_ENABLED) return;

    const push = getPlugin();
    if (!push) return; // Plugin not installed in this shell — silently skip.

    try {
        await bindListeners(push);
    } catch (err) {
        console.warn('[Push] Failed to bind native push listeners:', err);
        return;
    }

    try {
        let status = await push.checkPermissions();
        if (status?.receive === 'prompt' || status?.receive === 'prompt-with-rationale') {
            status = await push.requestPermissions();
        }
        if (status?.receive === 'granted') {
            await ensureAndroidChannel(push);
            await push.register();
        }
    } catch (err) {
        console.warn('[Push] Native push init failed:', err);
    }
    // Settings → Notifications may be open while iOS asks: tell it the answer.
    window.dispatchEvent(new Event(PERMISSION_EVENT));
}

/**
 * This device's push token, or null on the web. Logout sends it with the
 * logout request, so the server removes it while ending the session.
 */
export function nativePushToken() {
    if (!isNativePlatform()) return null;
    if (lastToken) return lastToken;
    try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

/** After logout: the server no longer has this phone's token for anyone. */
export function forgetNativePushToken() {
    rememberToken(null);
}

/**
 * Register this phone when iOS already allows BIES, without asking: after
 * the member allowed it in iPhone Settings, say. Settings → Notifications
 * calls it when it sees the permission granted. (Not initNativePush: that
 * fires PERMISSION_EVENT, which Settings listens to.)
 */
export async function registerNativePushIfAllowed() {
    if (!isNativePlatform() || !pushAllowed('register')) return;
    if (getPlatform() === 'android' && !ANDROID_PUSH_ENABLED) return;
    const push = getPlugin();
    if (!push) return;
    try {
        await bindListeners(push);
        const { receive } = await push.checkPermissions();
        if (receive === 'granted') {
            await ensureAndroidChannel(push);
            await push.register();
        }
    } catch (err) {
        console.warn('[Push] Native registration failed:', err);
    }
}

/**
 * This phone's notification permission for BIES: 'granted', 'denied',
 * 'prompt' (not asked yet) or 'unavailable' (web, or a shell without push).
 */
export async function nativePushPermission() {
    if (!isNativePlatform()) return 'unavailable';
    if (getPlatform() === 'android' && !ANDROID_PUSH_ENABLED) return 'unavailable';
    const push = getPlugin();
    if (!push) return 'unavailable';
    try {
        const { receive } = await push.checkPermissions();
        return receive === 'granted' || receive === 'denied' ? receive : 'prompt';
    } catch {
        return 'unavailable';
    }
}

/**
 * Settings → Notifications on: ask iOS if it hasn't been asked, register
 * this phone, and say where that left the permission.
 */
export async function enableNativePush() {
    await initNativePush();
    return nativePushPermission();
}

/**
 * Open where this phone's notifications for BIES can be allowed again: BIES's
 * page in iPhone Settings (the WebView hands the app-settings: URL to iOS), or
 * BIES's notification settings on Android (NotificationSettingsPlugin.java).
 */
export function openNativeAppSettings() {
    if (getPlatform() === 'android') {
        const cap = window.Capacitor;
        if (!cap?.isPluginAvailable?.('NotificationSettings')) return;
        const plugin = cap.Plugins?.NotificationSettings || cap.registerPlugin?.('NotificationSettings');
        Promise.resolve(plugin?.open?.()).catch(() => {});
        return;
    }
    window.location.href = 'app-settings:';
}

/** Reconcile the iPhone icon with the server's unread count, including zero (none while Notifications is off). */
export function setNativeBadge(count) {
    if (getPlatform() !== 'ios' || !Number.isSafeInteger(count) || count < 0) return;
    window.Capacitor?.Plugins?.AppBadge?.setCount({ count: scope?.badge === false ? 0 : count }).catch(() => {});
}
