// Retry-After is normally a delay in seconds, but HTTP also allows a date.
export function retryAfterMs(header, now = Date.now()) {
    if (!header) return 0;
    const value = header.trim();
    const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
    return Number.isFinite(delay) ? Math.min(24 * 3600_000, Math.max(0, delay)) : 0;
}

export function temporaryFailure(error) {
    return !error?.status || error.status === 408 || error.status === 429 || error.status >= 500;
}

// One request and one timer per subscriber. Signals can shorten an idle wait,
// but never a server cooldown. Returning null sleeps until the next signal.
export function createPoll(read, { minInterval = 1000 } = {}) {
    let timer, running = false, closed = false, queued = false;
    let earliest = 0, failures = 0;
    function schedule(delay) {
        clearTimeout(timer);
        if (!closed) timer = setTimeout(run, Math.max(delay, earliest - Date.now(), 0));
    }
    async function run() {
        if (closed || running) return;
        running = true;
        queued = false;
        earliest = Date.now() + minInterval;
        let delay = null;
        try {
            delay = await read();
            failures = 0;
        } catch (error) {
            if (temporaryFailure(error)) {
                const backoff = Math.min(60_000, 2000 * 2 ** Math.min(failures++, 5));
                delay = Math.max(backoff, error?.retryAfterMs || 0);
                earliest = Date.now() + delay;
            }
        } finally {
            running = false;
            if (queued || delay != null) schedule(queued ? 0 : delay);
        }
    }
    function wake() {
        if (closed) return;
        if (running) queued = true;
        else schedule(0);
    }
    return { wake, close() { closed = true; clearTimeout(timer); } };
}
