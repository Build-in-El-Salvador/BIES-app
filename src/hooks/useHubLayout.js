import { useMemo, useSyncExternalStore } from 'react';
import { canPin, hubLayout, moveApp } from '../config/navPages';

const eventName = 'bies:hub-layout';
const memory = new Map();

function subscribe(notify) {
    window.addEventListener(eventName, notify);
    window.addEventListener('storage', notify);
    return () => {
        window.removeEventListener(eventName, notify);
        window.removeEventListener('storage', notify);
    };
}
function read(key) {
    if (memory.has(key)) return memory.get(key);
    try { return localStorage.getItem(key); }
    catch { return memory.get(key) ?? null; }
}
function parse(value) {
    try { return hubLayout(JSON.parse(value)); }
    catch { return hubLayout(); }
}

export default function useHubLayout(userId) {
    const key = 'bies_hub_layout:' + (userId || 'visitor');
    const snapshot = useSyncExternalStore(subscribe, () => read(key));
    const layout = useMemo(() => parse(snapshot), [snapshot]);
    function update(change) {
        if (!userId) return;
        const next = JSON.stringify(change(parse(read(key))));
        try { localStorage.setItem(key, next); memory.delete(key); }
        catch { memory.set(key, next); }
        window.dispatchEvent(new Event(eventName));
    }
    return {
        ...layout,
        setView(view) { update(old => ({ ...old, view })); },
        move(id, target) { update(old => ({ ...old, order: moveApp(old.order, id, target) })); },
        togglePin(id) {
            if (canPin(id)) update(old => ({ ...old, pins: old.pins.includes(id)
                ? old.pins.filter(pin => pin !== id) : [...old.pins, id] }));
        },
    };
}
