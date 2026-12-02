import { test, expect } from '@playwright/test';

const people = [
    { id: 'mike', key: '1'.repeat(64), name: 'Diego Morales', tone: 440 },
    { id: 'luis', key: '2'.repeat(64), name: 'Sofia Castillo', tone: 880 },
];

// Measure the sound decoded at the other end of the call. Each microphone has
// a distinct pitch, so a loopback or a silent but connected track cannot pass.
function installToneMicrophone(person) {
    localStorage.setItem('bies_token', 'test.' + btoa(JSON.stringify({ exp: Date.now() / 1000 + 3600 })) + '.local');
    localStorage.setItem('bies.encryption-notice.' + person.id, '1');
    localStorage.setItem('i18nextLng', 'en');
    let context, source, analyser, destination, oscillator;
    document.addEventListener('click', () => {
        context ??= new AudioContext();
        void context.resume();
    }, { capture: true, once: true });
    // Keep WebKit's mediaDevices wrapper alive so capture uses the test microphone.
    const devices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', { value: devices, configurable: true });
    window.microphoneOpens = 0;
    devices.getUserMedia = async () => {
        window.microphoneOpens++;
        destination = context.createMediaStreamDestination();
        oscillator = context.createOscillator();
        oscillator.frequency.value = person.tone;
        const gain = context.createGain();
        gain.gain.value = 0.2;
        oscillator.connect(gain).connect(destination);
        oscillator.start();
        return destination.stream;
    };
    window.interruptTestMicrophone = () => {
        oscillator.stop();
        const track = destination.stream.getAudioTracks()[0];
        track.stop();
        // stop() is silent. A device or OS ending capture also dispatches ended.
        track.dispatchEvent(new Event('ended'));
    };
    window.receivedPitch = () => {
        const audio = document.querySelector('audio[autoplay]');
        if (!audio?.srcObject || audio.paused || !audio.currentTime) return null;
        if (!analyser) {
            source = context.createMediaStreamSource(audio.srcObject);
            analyser = context.createAnalyser();
            analyser.fftSize = 4096;
            analyser.smoothingTimeConstant = 0;
            // Some engines pull samples only from graphs connected to an output.
            const silent = context.createGain();
            silent.gain.value = 0;
            source.connect(analyser).connect(silent).connect(context.destination);
        }
        const bins = new Float32Array(analyser.frequencyBinCount);
        analyser.getFloatFrequencyData(bins);
        const level = Math.max(...bins);
        return level < -60 ? 0 : Math.round(bins.indexOf(level) * context.sampleRate / analyser.fftSize);
    };
}

test('call audio reaches both participants and mute silences only its sender', async ({ browser, baseURL }) => {
    const relayUrl = process.env.BIES_TEST_TURN_URL;
    const ice = relayUrl ? {
        iceTransportPolicy: 'relay',
        iceServers: [{ urls: relayUrl, username: process.env.BIES_TEST_TURN_USERNAME, credential: process.env.BIES_TEST_TURN_CREDENTIAL }],
    } : { iceServers: [] };
    let invitation;
    async function openParticipant(person, peer) {
        // Each caller has allowed the microphone, as in the app; Chromium then offers
        // every local address for the call, loopback included, not just the default route.
        const page = await browser.newPage({ baseURL, serviceWorkers: 'block', permissions: ['microphone'] });
        await page.addInitScript(installToneMicrophone, person);
        const directory = { rooms: [], people: [{ id: peer.key, userId: peer.id, name: peer.name, followsYou: true, following: true }], groups: [], categories: [], permissions: {} };
        await page.route('**/*', async route => {
            const req = route.request();
            const url = new URL(req.url());
            if (url.origin !== new URL(baseURL).origin) return route.abort();
            if (!url.pathname.startsWith('/api/')) return route.continue();
            const path = url.pathname.slice(4);
            let json = { data: [], count: 0, flags: {}, notifications: [] };
            // Switches answer with known slugs; until one does, guarded pages wait.
            if (path === '/flags') json = { messages: true, community: true };
            if (path === '/auth/me') json = { id: person.id, nostrPubkey: person.key, hostedKey: true, termsAccepted: true, communityAccess: true, role: 'BUILDER', profile: { name: person.name } };
            if (path === '/community/rooms') json = directory;
            if (path === '/community/history') json = { directory, messages: [] };
            if (path === '/community/calls/ice') json = ice;
            if (path === '/community/calls' && req.method() === 'POST') invitation = req.postDataJSON();
            if (path === '/community/calls/current') json = { call: invitation && { ...invitation, outgoing: person === people[0], name: peer.name, peer: peer.key, validForMs: 95000 } };
            if (path.endsWith('/answer')) invitation.answer = req.postDataJSON().answer;
            if (path.endsWith('/end')) invitation = null;
            return route.fulfill({ json });
        });
        await page.goto('/messages?contact=' + peer.id);
        return page;
    }
    async function expectPitch(page, pitch) {
        await expect.poll(async () => {
            const received = await page.evaluate(() => window.receivedPitch());
            return received === null ? Infinity : Math.abs(received - pitch);
        }, { message: 'Expected remote playback at ' + pitch + ' Hz', timeout: 12000 }).toBeLessThan(20);
    }
    const wake = page => page.evaluate(() => window.dispatchEvent(new Event('bies:call-changed')));
    const [caller, callee] = await Promise.all([openParticipant(people[0], people[1]), openParticipant(people[1], people[0])]);
    try {
        await caller.getByRole('button', { name: 'Call ' + people[1].name, exact: true }).click();
        await expect.poll(() => Boolean(invitation), { timeout: 20000 }).toBe(true);
        await wake(callee);
        await callee.getByRole('button', { name: 'Answer', exact: true }).click();
        await expect.poll(() => Boolean(invitation?.answer), { timeout: 20000 }).toBe(true);
        if (relayUrl) {
            for (const description of [invitation.offer, invitation.answer]) {
                expect(description).toMatch(/a=candidate:.* typ relay/);
                expect(description).not.toMatch(/a=candidate:.* typ (host|srflx)/);
            }
        }
        await wake(caller);
        await Promise.all([expectPitch(caller, people[1].tone), expectPitch(callee, people[0].tone)]);
        await callee.evaluate(() => window.interruptTestMicrophone());
        await expect.poll(() => callee.evaluate(() => window.microphoneOpens)).toBe(2);
        await expectPitch(caller, people[1].tone);
        await caller.getByRole('button', { name: 'Minimize call' }).click();
        await caller.getByRole('button', { name: 'Mute', exact: true }).click();
        await Promise.all([expectPitch(caller, people[1].tone), expectPitch(callee, 0)]);
        await caller.evaluate(() => window.interruptTestMicrophone());
        await caller.getByRole('button', { name: 'Unmute', exact: true }).click();
        await expect.poll(() => caller.evaluate(() => window.microphoneOpens)).toBe(2);
        await expectPitch(callee, people[0].tone);
        await caller.evaluate(() => document.querySelector('audio[autoplay]').pause());
        await expect(caller.getByText('Tap to hear call')).toBeVisible();
        await caller.getByRole('button', { name: 'Return to call with ' + people[1].name }).click();
        await expectPitch(caller, people[1].tone);
        await caller.getByRole('button', { name: 'End call' }).click();
        await expect.poll(() => invitation).toBeNull();
        await wake(callee);
        await expect(callee.getByRole('button', { name: 'Done' })).toBeVisible();
    } finally {
        await Promise.all([caller.close(), callee.close()]);
    }
});
