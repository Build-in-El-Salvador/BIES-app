import { lazy } from 'react';

/**
 * A page that's downloaded (on the web) or read from the app bundle (in the
 * phone app) the first time it's opened, instead of with the whole app at
 * start. `Page.preload()` fetches it ahead of time; App.jsx does that for
 * the pages in the bottom bar once Home is on screen, so tapping them
 * doesn't wait.
 *
 * After a deploy, a web app that was already open still names the old page
 * files, which are gone. The first failure then reloads the app once to get
 * the new version; a failure within the next 30 seconds is a real error, even
 * if other pages loaded in between (so a page that keeps failing can't reload
 * the app over and over). Without session storage it never reloads.
 */
const RELOADED_KEY = 'bies_page_reload';
const RELOAD_WINDOW_MS = 30_000;

/** Whether a failed page may reload the app: no reload in the last 30 seconds. */
export function mayReload(storage, now = Date.now()) {
    try {
        if (now - Number(storage.getItem(RELOADED_KEY) || 0) < RELOAD_WINDOW_MS) return false;
        storage.setItem(RELOADED_KEY, String(now));
        return true;
    } catch {
        return false;
    }
}

export function lazyPage(load) {
    let pending = null;
    const preload = () => {
        if (!pending) {
            pending = load().catch((error) => {
                pending = null;
                throw error;
            });
        }
        return pending;
    };

    const Page = lazy(() => preload().catch((error) => {
        let storage = null;
        try { storage = window.sessionStorage; } catch { /* storage off */ }
        if (storage && mayReload(storage)) {
            window.location.reload();
            return new Promise(() => {});
        }
        throw error;
    }));
    Page.preload = preload;
    return Page;
}
