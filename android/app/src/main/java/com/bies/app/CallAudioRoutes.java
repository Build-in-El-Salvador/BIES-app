package com.bies.app;

import android.content.Context;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "CallAudioRoutes")
public class CallAudioRoutes extends Plugin {
    private AudioManager audio;
    private String session;
    private int previousMode;
    private boolean previousSpeaker;
    private boolean usingSco;
    private final AudioDeviceCallback devices = new AudioDeviceCallback() {
        @Override public void onAudioDevicesAdded(AudioDeviceInfo[] added) { changed(); }
        @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) { changed(); }
    };
    private AudioManager.OnCommunicationDeviceChangedListener routeListener;

    private void changed() { notifyListeners("routesChanged", new JSObject()); }

    private static String kind(int type) {
        switch (type) {
            case AudioDeviceInfo.TYPE_BUILTIN_EARPIECE: return "receiver";
            case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER: return "speaker";
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
            case AudioDeviceInfo.TYPE_BLE_HEADSET:
            case AudioDeviceInfo.TYPE_HEARING_AID: return "bluetooth";
            default: return "headset";
        }
    }
    private JSObject state() {
        JSArray routes = new JSArray();
        String selected = "";
        boolean modern = Build.VERSION.SDK_INT >= 31;
        AudioDeviceInfo[] available = modern
            ? audio.getAvailableCommunicationDevices().toArray(new AudioDeviceInfo[0])
            : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
        AudioDeviceInfo active = modern ? audio.getCommunicationDevice() : null;
        for (AudioDeviceInfo device : available) {
            String kind = kind(device.getType());
            if (!modern && kind.equals("receiver") && audio.isWiredHeadsetOn()) continue;
            if (!modern && kind.equals("headset") && device.getType() != AudioDeviceInfo.TYPE_WIRED_HEADSET
                    && device.getType() != AudioDeviceInfo.TYPE_WIRED_HEADPHONES && device.getType() != AudioDeviceInfo.TYPE_USB_HEADSET) continue;
            String id = String.valueOf(device.getId());
            String label = kind.equals("receiver") ? "Phone" : kind.equals("speaker") ? "Speaker" : device.getProductName().toString();
            JSObject row = new JSObject();
            row.put("id", id); row.put("kind", kind); row.put("label", label);
            routes.put(row);
            if (modern && active != null && active.getId() == device.getId()) selected = id;
            if (!modern && (kind.equals("speaker") && audio.isSpeakerphoneOn()
                || kind.equals("bluetooth") && audio.isBluetoothScoOn() && !audio.isSpeakerphoneOn()
                || kind.equals("headset") && audio.isWiredHeadsetOn() && !audio.isSpeakerphoneOn()
                || kind.equals("receiver") && !audio.isSpeakerphoneOn() && !audio.isBluetoothScoOn() && !audio.isWiredHeadsetOn())) selected = id;
        }
        JSObject result = new JSObject();
        result.put("routes", routes); result.put("selected", selected);
        return result;
    }
    @PluginMethod public void getRoutes(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String id = call.getString("id");
            if (id == null) { call.reject("Call ID required"); return; }
            if (session == null) {
                audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
                session = id;
                previousMode = audio.getMode();
                previousSpeaker = audio.isSpeakerphoneOn();
                audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
                audio.registerAudioDeviceCallback(devices, new Handler(Looper.getMainLooper()));
                if (Build.VERSION.SDK_INT >= 31) {
                    routeListener = device -> changed();
                    audio.addOnCommunicationDeviceChangedListener(getContext().getMainExecutor(), routeListener);
                }
            }
            if (!session.equals(id)) { call.reject("Call ended"); return; }
            call.resolve(state());
        });
    }
    @PluginMethod public void selectRoute(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (session == null || !session.equals(call.getString("id"))) { call.reject("Call ended"); return; }
            String route = call.getString("route");
            boolean modern = Build.VERSION.SDK_INT >= 31;
            AudioDeviceInfo[] devices = modern ? audio.getAvailableCommunicationDevices().toArray(new AudioDeviceInfo[0])
                : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            for (AudioDeviceInfo device : devices) {
                if (!String.valueOf(device.getId()).equals(route)) continue;
                if (modern) {
                    if (!audio.setCommunicationDevice(device)) break;
                } else {
                    String kind = kind(device.getType());
                    if (kind.equals("bluetooth")) { audio.startBluetoothSco(); audio.setBluetoothScoOn(true); usingSco = true; }
                    else if (usingSco || audio.isBluetoothScoOn()) { audio.stopBluetoothSco(); audio.setBluetoothScoOn(false); usingSco = false; }
                    audio.setSpeakerphoneOn(kind.equals("speaker"));
                }
                call.resolve(); changed(); return;
            }
            call.reject("This audio device is unavailable.");
        });
    }
    private void release() {
        if (session == null) return;
        session = null;
        audio.unregisterAudioDeviceCallback(devices);
        if (Build.VERSION.SDK_INT >= 31) {
            audio.removeOnCommunicationDeviceChangedListener(routeListener);
            audio.clearCommunicationDevice();
        } else {
            if (usingSco) { audio.stopBluetoothSco(); audio.setBluetoothScoOn(false); usingSco = false; }
            audio.setSpeakerphoneOn(previousSpeaker);
        }
        audio.setMode(previousMode);
    }
    @PluginMethod public void finish(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (session != null && session.equals(call.getString("id"))) release();
            call.resolve();
        });
    }
    @Override protected void handleOnDestroy() { release(); super.handleOnDestroy(); }
}
