import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { flagsApi } from '../services/api';
import { DEFAULT_FLAGS } from '../config/featureSlugs';
import { cleanFlags, flagsFrom } from '../config/flagValues';
import { MEMBER_TEST } from '../config/featureFlags';
import { scopeFlags } from '../config/appScope';
import { isNativePlatform } from '../utils/platform';

/**
 * Runtime feature flags — admin-toggled, fetched from the public
 * GET /api/flags at app boot (works logged-out) and refreshed when the app
 * comes back to the front, on window focus and every few minutes.
 *
 * Only known switches with true/false values are accepted; anything else
 * (an HTML error page, an empty object) is ignored and the last known
 * switches stay. The last answer is remembered, so the app starts with the
 * right pages. With nothing remembered (a first launch), every feature is
 * off and `ready` is false until the first answer: guarded pages wait
 * (FeatureRoute) instead of showing what may be switched off.
 * Unknown slugs default to enabled (`useFeature` treats only an explicit
 * `false` as disabled).
 *
 * `flags` are what this copy of the app runs with: in the store app,
 * nothing outside its scope (config/appScope.js). `serverFlags` are the
 * admin switches as stored, for the admin page that edits them.
 */
const FeatureFlagsContext = createContext({
    flags: DEFAULT_FLAGS,
    serverFlags: DEFAULT_FLAGS,
    loading: true,
    ready: false,
    refresh: () => {},
});

// The last answer, so the app starts with the right pages instead of
// showing everything and then hiding what's off. Only switches, nothing
// personal; the server's answer replaces it a moment later.
const FLAGS_KEY = 'bies_flags';

const REFRESH_MS = 5 * 60 * 1000;
const RETRY_MS = 5 * 1000;
const TIMEOUT_MS = 10 * 1000;

function rememberedFlags() {
    try {
        return cleanFlags(JSON.parse(localStorage.getItem(FLAGS_KEY)));
    } catch {
        return null;
    }
}

const withTimeout = (promise) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
});

export const FeatureFlagsProvider = ({ children }) => {
    const [known, setKnown] = useState(rememberedFlags);
    const [loading, setLoading] = useState(true);
    const inFlight = useRef(false);
    const knownRef = useRef(known);
    const retry = useRef(null);

    const refresh = useCallback(async () => {
        if (inFlight.current) return;
        inFlight.current = true;
        clearTimeout(retry.current);
        try {
            const data = cleanFlags(await withTimeout(flagsApi.get()));
            if (data) {
                knownRef.current = data;
                setKnown(data);
                try { localStorage.setItem(FLAGS_KEY, JSON.stringify(data)); } catch { /* storage off */ }
            }
        } catch {
            // keep the last known switches
        } finally {
            inFlight.current = false;
            setLoading(false);
            // Nothing known yet: try again soon rather than wait for the timer.
            if (!knownRef.current) retry.current = setTimeout(refresh, RETRY_MS);
        }
    }, []);

    useEffect(() => {
        refresh();
        const onFocus = () => refresh();
        const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisible);
        const timer = setInterval(onVisible, REFRESH_MS);
        // The phone app coming back to the front (Capacitor's App plugin).
        const app = window.Capacitor?.Plugins?.App;
        let resume = null;
        let gone = false;
        if (app?.addListener) {
            Promise.resolve(app.addListener('resume', onFocus)).then((h) => {
                if (gone) h?.remove?.();
                else resume = h;
            }).catch(() => {});
        }
        return () => {
            gone = true;
            resume?.remove?.();
            clearInterval(timer);
            clearTimeout(retry.current);
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [refresh]);

    const flags = useMemo(() => flagsFrom(known), [known]);
    const scoped = useMemo(() => {
        const enabled = scopeFlags(flags, isNativePlatform(), MEMBER_TEST);
        return enabled.directories === false ? {...enabled, farms:false, dining:false, health:false, services:false} : enabled;
    }, [flags]);

    return (
        <FeatureFlagsContext.Provider value={{ flags: scoped, serverFlags: flags, loading, ready: known !== null, refresh }}>
            {children}
        </FeatureFlagsContext.Provider>
    );
};

export const useFeatureFlags = () => useContext(FeatureFlagsContext);

/** True unless the slug is explicitly disabled (missing/unknown ⇒ enabled). */
export const useFeature = (slug) => {
    const { flags } = useFeatureFlags();
    return flags[slug] !== false;
};
