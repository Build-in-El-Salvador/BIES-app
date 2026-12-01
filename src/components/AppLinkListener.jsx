import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { isNativePlatform } from '../utils/platform';
import { publicUrl } from '../utils/publicUrl';
import { MEMBER_TEST } from '../config/featureFlags';
import { appPathFromUrl } from '../utils/appLinks';
import { pathOrNotifications } from '../utils/appPaths';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { OPEN_PATH_EVENT, takeTappedPath } from '../services/pushService';

/**
 * In the phone app, a link to one of the app's pages (a shared farm,
 * business, talent, opportunity or post) opens that page in the app instead
 * of the browser. Capacitor's App plugin reports the link as `appUrlOpen`,
 * and keeps a link that launched the app until this listener is added, so
 * links that start the app work too. Members-only pages send a signed-out
 * person to sign in, then back to the page (ProtectedRoute).
 *
 * The plugin is read from `window.Capacitor.Plugins`, like openExternal, so
 * the web bundle doesn't import @capacitor/app.
 *
 * A tapped push notification opens its page the same way
 * (services/pushService.js), or the notifications when that page isn't in
 * this copy of the app (utils/appPaths.js).
 */
export default function AppLinkListener() {
    const navigate = useNavigate();
    const navigateRef = useRef(navigate);
    useEffect(() => { navigateRef.current = navigate; }, [navigate]);
    const { flags, ready } = useFeatureFlags();
    const flagsRef = useRef(flags);
    useEffect(() => { flagsRef.current = flags; }, [flags]);
    const readyRef = useRef(ready);
    const openRef = useRef(() => {});

    useEffect(() => {
        const open = () => {
            // Before the first switches arrive (a first launch), the tapped
            // path stays retained; it opens once they do (below).
            if (!readyRef.current) return;
            const path = takeTappedPath();
            if (path) navigateRef.current(pathOrNotifications(path, flagsRef.current), { state: { sectionEntry: true } });
        };
        // Let the launch route finish its initial redirect before following a
        // notification retained while the session and membership were restored.
        openRef.current = open;
        const launch = window.setTimeout(open, 0);
        window.addEventListener(OPEN_PATH_EVENT, open);
        return () => {
            window.clearTimeout(launch);
            window.removeEventListener(OPEN_PATH_EVENT, open);
        };
    }, []);

    useEffect(() => {
        readyRef.current = ready;
        if (ready) openRef.current();
    }, [ready]);

    useEffect(() => {
        const app = isNativePlatform() ? window.Capacitor?.Plugins?.App : null;
        if (!app?.addListener) return undefined;

        const origin = publicUrl('');
        let handle = null;
        let gone = false;
        Promise.resolve(app.addListener('appUrlOpen', ({ url } = {}) => {
            const path = appPathFromUrl(url, origin, MEMBER_TEST);
            if (path) navigateRef.current(path, { state: { sectionEntry: true } });
        })).then((h) => {
            if (gone) h?.remove?.();
            else handle = h;
        }).catch(() => {});

        return () => {
            gone = true;
            handle?.remove?.();
        };
    }, []);

    return null;
}
