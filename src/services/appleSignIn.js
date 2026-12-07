import { getPlatform, isNativePlatform } from '../utils/platform.js';

/**
 * Sign in with Apple, in the iOS app only (ios/App/App/AppleSignInPlugin.swift;
 * the server's side is server/src/services/appleSignIn.service.ts). Android
 * and the web have no Apple button.
 *
 * The app makes a random nonce for each request. Apple gets its SHA-256 (the
 * plugin hashes it) and puts that in the identity token; the server gets the
 * nonce itself and checks the two agree. Tokens and codes go only to the
 * server, in a request body: never into a URL or a log.
 */

let plugin = null;
const loadPlugin = async () => {
    if (!plugin) {
        const { registerPlugin } = await import('@capacitor/core');
        plugin = registerPlugin('AppleSignIn');
    }
    return plugin;
};

/** Whether this device can sign in with Apple: the iOS app, with the plugin. */
export function appleSignInAvailable() {
    return isNativePlatform() && getPlatform() === 'ios' &&
        !!window.Capacitor?.isPluginAvailable?.('AppleSignIn');
}

/**
 * Whether this account confirms with Apple instead of an emailed code
 * (deleting it, taking its key, approving a remote sign-in): it signs in
 * with Apple, and this is the iOS app. Its email may be Apple's private
 * relay, which only forwards mail from senders registered with Apple.
 */
export const confirmsWithApple = (user) => !!user?.appleId && !!user?.hostedKey && appleSignInAvailable();

/** A random nonce: 32 bytes, as hex. */
export function newNonce() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Apple's sheet, for this nonce. Resolves { identityToken, authorizationCode,
 * givenName?, familyName? }, or null when the member closes it. Throws an
 * error with `data.reason` 'apple_failed' when Apple fails.
 */
export async function askApple(nonce) {
    try {
        return await (await loadPlugin()).signIn({ nonce });
    } catch (err) {
        if (err?.code === 'cancelled') return null;
        const error = new Error('Sign in with Apple failed');
        error.data = { reason: 'apple_failed' };
        throw error;
    }
}

/**
 * Confirm a request with Apple: the server's challenge is the nonce.
 * Resolves the proof the server takes ({ identityToken, authorizationCode }),
 * or null when the member closes the sheet.
 */
export async function confirmWithApple(nonce) {
    const answer = await askApple(nonce);
    return answer && { identityToken: answer.identityToken, authorizationCode: answer.authorizationCode };
}
