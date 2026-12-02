import { getPlatform } from '../utils/platform';

export function watchCallAudioRoutes(id, audio, onChange) {
    const devices = navigator.mediaDevices;
    const platform = getPlatform();
    const pluginName = platform === 'ios' ? 'MemberCalls' : 'CallAudioRoutes';
    const hasNative = platform !== 'web' && window.Capacitor?.isPluginAvailable?.(pluginName);
    let native, listener, closed = false, revision = 0;

    async function read() {
        if (closed) return;
        const version = ++revision;
        let state = {routes: [], selected: '', label: 'Device audio'};
        if (native) {
            state = await native.getRoutes({id});
        } else if (!hasNative && typeof audio.setSinkId === 'function' && devices?.enumerateDevices) {
            const outputs = (await devices.enumerateDevices()).filter(device => device.kind === 'audiooutput' && device.deviceId);
            state.routes = outputs.map((device, i) => ({
                id: device.deviceId, label: device.label || (device.deviceId === 'default' ? 'System default' : 'Output ' + (i + 1)),
            }));
            state.selected = audio.sinkId || 'default';
            state.canChoose = typeof devices.selectAudioOutput === 'function';
        }
        if (!closed && version === revision) onChange(state);
    }
    const refresh = () => { read().catch(() => {}); };
    async function listen() {
        if (hasNative) {
            const {registerPlugin} = await import('@capacitor/core');
            if (closed) return;
            native = registerPlugin(pluginName);
            listener = await native.addListener('routesChanged', refresh);
            if (closed) { listener.remove(); return; }
        } else devices?.addEventListener?.('devicechange', refresh);
        refresh();
    }
    listen().catch(() => {});
    return {
        async select(route) {
            if (native) await native.selectRoute({id, route});
            else {
                const deviceId = route ?? (await devices.selectAudioOutput()).deviceId;
                if (!closed) await audio.setSinkId(deviceId);
            }
            if (!closed) await read();
        },
        close() {
            closed = true;
            listener?.remove();
            devices?.removeEventListener?.('devicechange', refresh);
            if (native && platform === 'android') native.finish({id}).catch(() => {});
            if (!hasNative && audio.sinkId) audio.setSinkId('').catch(() => {});
        },
    };
}
