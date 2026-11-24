package com.bies.app;

import android.util.AtomicFile;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.security.MessageDigest;

@CapacitorPlugin(name = "ChatMediaStore")
public class ChatMediaStore extends Plugin {
    private static final int MAX_BYTES = 8 * 1024 * 1024 + 16;

    private AtomicFile file(PluginCall call, boolean create) throws IOException {
        String owner = call.getString("owner"), id = call.getString("id");
        if (owner == null || id == null || !owner.matches("[0-9a-f]{64}") || !id.matches("[0-9a-f]{64}"))
            throw new IOException("Invalid attachment");
        File folder = new File(new File(getContext().getNoBackupFilesDir(), "chat-media"), owner);
        if (create && !folder.mkdirs() && !folder.isDirectory()) throw new IOException("Storage unavailable");
        return new AtomicFile(new File(folder, id));
    }

    @PluginMethod
    public synchronized void eraseAccount(PluginCall call) {
        try {
            String owner = call.getString("owner");
            if (owner == null || !owner.matches("[0-9a-f]{64}")) throw new IOException("Invalid account");
            File folder = new File(new File(getContext().getNoBackupFilesDir(), "chat-media"), owner);
            if (folder.exists()) {
                File[] files = folder.listFiles();
                if (files == null) throw new IOException("Storage unavailable");
                for (File file : files) if (!file.delete()) throw new IOException("Could not remove attachment");
                if (!folder.delete()) throw new IOException("Could not remove folder");
            }
            call.resolve();
        } catch (Exception e) { call.reject("Could not erase local attachments."); }
    }

    @PluginMethod
    public synchronized void get(PluginCall call) {
        try {
            AtomicFile file = file(call, false);
            JSObject result = new JSObject();
            if (file.getBaseFile().exists() || new File(file.getBaseFile() + ".bak").exists()) {
                byte[] bytes = file.readFully();
                if (bytes.length > MAX_BYTES) throw new IOException("Invalid attachment");
                result.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
            }
            call.resolve(result);
        } catch (Exception e) { call.reject("Could not read the local attachment."); }
    }

    @PluginMethod
    public synchronized void put(PluginCall call) {
        try {
            AtomicFile file = file(call, true);
            String encoded = call.getString("data");
            if (encoded == null || encoded.length() > ((MAX_BYTES + 2) / 3) * 4) throw new IOException("Invalid size");
            byte[] bytes = Base64.decode(encoded, Base64.NO_WRAP);
            StringBuilder hash = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) hash.append(String.format("%02x", b));
            if (bytes.length < 17 || bytes.length > MAX_BYTES || !hash.toString().equals(call.getString("id")))
                throw new IOException("Invalid attachment");
            FileOutputStream output = file.startWrite();
            try {
                output.write(bytes);
                output.getFD().sync();
                file.finishWrite(output);
            } catch (IOException e) {
                file.failWrite(output);
                throw e;
            }
            if (!java.util.Arrays.equals(bytes,file.readFully())) throw new IOException("Incomplete local write");
            call.resolve();
        } catch (Exception e) { call.reject("Could not save the attachment on this device."); }
    }
}
