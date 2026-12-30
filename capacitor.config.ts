import type { CapacitorConfig } from '@capacitor/cli';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Capacitor configuration for the BIES native shell.
 *
 * NOTE: `appId` must match the Bundle Identifier registered in your Apple
 * Developer account (App Store Connect). If you registered a different
 * identifier there, change it here BEFORE running `npx cap add ios` —
 * see docs/IOS_TESTFLIGHT.md.
 *
 * Build the web bundle with the native env first:
 *   npx vite build --mode native   (uses .env.native — see .env.native.example)
 * then sync it into the iOS project:
 *   npx cap sync ios
 */
// Capacitor copy runs in a different process from Vite. Use the flavor of the
// actual bundle being copied, including when no build variables are exported.
const indexFile = join(__dirname, 'dist/index.html');
const bundledFlavor = existsSync(indexFile)
    ? readFileSync(indexFile, 'utf8').match(/<meta name="bies-native-flavor" content="(public|member|live)"/)?.[1]
    : undefined;
const requestedMember = process.env.VITE_MEMBER_TEST === '1';
if (bundledFlavor && process.env.VITE_MEMBER_TEST !== undefined && requestedMember !== (bundledFlavor === 'member')) {
    throw new Error('The native bundle and VITE_MEMBER_TEST disagree. Rebuild the intended native bundle before copying.');
}
if (bundledFlavor && process.env.VITE_MEMBER_LIVE !== undefined && (process.env.VITE_MEMBER_LIVE === '1') !== (bundledFlavor === 'live')) {
    throw new Error('The native bundle and VITE_MEMBER_LIVE disagree. Rebuild the intended native bundle before copying.');
}
const member = bundledFlavor ? bundledFlavor === 'member' : requestedMember;
const config: CapacitorConfig = {
    appId: 'com.bies.app',
    appName: 'BIES',
    webDir: 'dist',
    ...(member ? { server: { hostname: 'member-test.localhost' } } : {}),
    ios: {
        // The app already uses viewport-fit=cover + env(safe-area-inset-*) CSS
        // throughout, so the WebView should extend edge-to-edge and let CSS
        // handle the notch/home-indicator insets itself.
        contentInset: 'never',
        // Matches the Deep Navy (#121E5A) launch screen and index.html's splash so the WebView
        // never flashes white behind the boot splash.
        backgroundColor: '#121E5A',
    },
    plugins: {
        // The launch screen (the BIES logo, LaunchScreen.storyboard) stays up
        // while the app starts: until it knows who's signed in and has drawn
        // its first page, Home or signing in (App.jsx hides it). index.html
        // hides it too on a boot error, at the Reload prompt, and after 15 s.
        ...(member || bundledFlavor === 'live' ? {
            PushNotifications: { presentationOptions: ['banner', 'list', 'sound', 'badge'] },
        } : {}),
        SplashScreen: {
            launchAutoHide: false,
        },
    },
};

export default config;
