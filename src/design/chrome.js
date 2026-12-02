/**
 * What the page tells the app bar, without a provider: the in-page back
 * control it has (the app bar's back key presses it), its own "…" actions
 * and, when it isn't its section's, its own crumb. Each is a stack, so the
 * newest page or sheet wins and an unmounted one drops out.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';

const stacks = { back: [], actions: [], crumb: [] };
const listeners = new Set();
let version = 0;

function emit() {
    version += 1;
    for (const listener of listeners) listener();
}
function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
function push(kind, entry) {
    stacks[kind].push(entry);
    emit();
    return () => {
        const i = stacks[kind].lastIndexOf(entry);
        if (i !== -1) stacks[kind].splice(i, 1);
        emit();
    };
}
const top = (kind) => stacks[kind][stacks[kind].length - 1] || null;

/** For the app bar: re-renders when a page registers or drops something. */
export function useChrome() {
    useSyncExternalStore(subscribe, () => version);
    return { back: top('back'), actions: top('actions')?.get() || null, crumb: top('crumb')?.key || null };
}

/** For BackButton: `press` runs the page's own back (when `enabled`). */
export function useRegisterBack(press, enabled = true) {
    const ref = useRef(press);
    ref.current = press;
    useEffect(() => (enabled ? push('back', { press: () => ref.current() }) : undefined), [enabled]);
}

/**
 * A page's own "…" sheet: { title, tiles, commands, context }. Tiles and
 * commands are { label, icon (lucide component), to | onClick }; a command
 * may be `report: true` (the rose report style). `context: true` says the
 * sheet is about something on the page (a listing, an event), so the bell
 * steps aside, as in the study. Pass null for the section default.
 */
export function usePageActions(actions) {
    const ref = useRef(actions);
    ref.current = actions;
    useEffect(() => push('actions', { get: () => ref.current }), []);
    const shape = actions ? [actions.title, actions.context, actions.tiles?.length, actions.commands?.length].join('|') : '';
    useEffect(() => emit(), [shape]);
}

/**
 * The app bar's crumb for this page, when it isn't its section's: a dining
 * venue opened at /trusted/:id is in Dining, the shortcuts editor in Hub.
 * `labelKey` is an i18n key; null or '' (while the page doesn't know yet)
 * leaves the section's. The guest chrome's own crumb still wins
 * (sections.js, resolveCrumb). Pages that don't call it are unchanged.
 */
export function usePageCrumb(labelKey) {
    useEffect(() => (labelKey ? push('crumb', { key: labelKey }) : undefined), [labelKey]);
}
