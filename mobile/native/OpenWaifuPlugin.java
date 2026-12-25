package com.strivd.openwaifu;

import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

@CapacitorPlugin(name = "OpenWaifu")
public class OpenWaifuPlugin extends Plugin {
    // Slow registration retries for offline peers must not queue a new
    // chat behind them as the user switches away.
    private static final ExecutorService chats = Executors.newFixedThreadPool(4);
    private static final ExecutorService transport = Executors.newFixedThreadPool(4);
    static { System.loadLibrary("openwaifu_bridge"); }
    private static native byte[] exchange(byte[] path, byte[] host, byte[] request, Consumer<byte[]> updates);

    private static byte[] cString(String text) {
        return (text + "\0").getBytes(StandardCharsets.UTF_8);
    }

    @PluginMethod public void request(PluginCall call) {
        final String host = call.getString("host", "");
        final String payload = call.getString("request", "");
        if (host.isEmpty() || host.length() > 180 || payload.isEmpty() || payload.length() > 6 * 1024 * 1024 ||
            host.indexOf(0) >= 0 || payload.indexOf(0) >= 0) {
            call.reject("Invalid OpenClaw request.");
            return;
        }
        File key = new File(getContext().getNoBackupFilesDir(), "iroh-identity");
        final String id = call.getString("streamId");
        // Deliver on Capacitor's plugin queue, in order with listener
        // registration, removal and the terminal request result.
        Consumer<byte[]> updates = id == null ? null : data -> {
            String frame = new String(data, StandardCharsets.UTF_8);
            bridge.execute(() -> notifyListeners("replyUpdate", new JSObject().put("id", id).put("frame", frame)));
        };
        final boolean transfer = id != null && call.getString("portrait") != null;
        if (transfer) ChatTransfer.begin(getContext().getApplicationContext());
        (id == null ? transport : chats).execute(() -> {
            try {
                byte[] result = exchange(cString(key.getAbsolutePath()), cString(host), cString(payload), updates);
                if (result == null) throw new IllegalStateException();
                String response = new String(result, StandardCharsets.UTF_8);
                ReplyService.direct(getContext(), call.getString("portrait"), call.getBoolean("pushConfirmed", false), response);
                bridge.execute(() -> call.resolve(new JSObject().put("response", response)));
            } catch (Exception e) {
                call.reject("Iroh did not return a response.");
            } finally {
                if (transfer) ChatTransfer.end();
            }
        });
    }

    private synchronized SecretKey key() throws Exception {
        String alias = getContext().getPackageName() + ".private";
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(alias)) return (SecretKey) store.getKey(alias, null);
        KeyGenerator gen = KeyGenerator.getInstance("AES", "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return gen.generateKey();
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences("openwaifu", Context.MODE_PRIVATE);
    }

    private byte[] encrypt(SecretKey secret, String name, String value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, secret);
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        if (iv.length != 12) throw new IllegalStateException();
        byte[] content = Arrays.copyOf(iv, iv.length + encrypted.length);
        System.arraycopy(encrypted, 0, content, iv.length, encrypted.length);
        return content;
    }

    private String decrypt(SecretKey secret, String name, byte[] content) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secret, new GCMParameterSpec(128, content, 0, 12));
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return new String(cipher.doFinal(content, 12, content.length - 12), StandardCharsets.UTF_8);
    }

    private synchronized void save(PluginCall call, String name) {
        String value = call.getString(name);
        if (value == null) { call.reject("Invalid private value."); return; }
        try {
            SharedPreferences.Editor edit = prefs().edit();
            if (value.isEmpty()) edit.remove(name);
            else edit.putString(name, Base64.encodeToString(encrypt(key(), name, value), Base64.NO_WRAP));
            if (!edit.commit()) throw new IllegalStateException();
            call.resolve();
        } catch (Exception e) { call.reject("Could not save private settings."); }
    }

    private synchronized String privateValue(String name) throws Exception {
        String encoded = prefs().getString(name, "");
        return encoded.isEmpty() ? "" : decrypt(key(), name, Base64.decode(encoded, Base64.NO_WRAP));
    }

    private void read(PluginCall call, String name) {
        try { call.resolve(new JSObject().put(name, privateValue(name))); }
        catch (Exception e) { call.reject("Could not read private settings."); }
    }

    String fishKey() throws Exception { return privateValue("fishKey"); }
    @PluginMethod public void saveFishKey(PluginCall call) { save(call, "fishKey"); }
    @PluginMethod public void fishKeyStatus(PluginCall call) {
        try { call.resolve(new JSObject().put("configured", !fishKey().isEmpty())); }
        catch (Exception e) { call.reject("Could not read private settings."); }
    }

    @PluginMethod public void saveHost(PluginCall call) { save(call, "host"); }
    @PluginMethod public void readHost(PluginCall call) { read(call, "host"); }
    @PluginMethod public void savePush(PluginCall call) { save(call, "push"); }
    @PluginMethod public void readPush(PluginCall call) { read(call, "push"); }
    @PluginMethod public void savePortraits(PluginCall call) {
        String portraits = call.getString("portraits");
        if (portraits == null) { call.reject("Missing portraits."); return; }
        prefs().edit().putString("portraits", portraits).apply();
        call.resolve();
    }
    @PluginMethod public void pushEnabled(PluginCall call) {
        int id = getContext().getResources().getIdentifier("google_app_id", "string", getContext().getPackageName());
        call.resolve(new JSObject().put("enabled", id != 0).put("portraits", id != 0)
            .put("permissionRequired", android.os.Build.VERSION.SDK_INT >= 33));
    }

    // One no-backup database per peer, with each preview authenticated against
    // both the peer digest and the signed alert ID, separate from preferences.
    private static final ExecutorService historyIO = Executors.newFixedThreadPool(2);
    private synchronized File historyRoot() {
        File root = new File(getContext().getNoBackupFilesDir(), "notifications");
        if (!root.isDirectory() && !root.mkdirs()) throw new IllegalStateException();
        return root;
    }

    private File historyFile(PluginCall call) {
        String peer = call.getString("peer", "");
        if (!peer.matches("[a-f0-9]{64}")) throw new IllegalArgumentException();
        return new File(historyRoot(), peer);
    }

    @PluginMethod public void listNotificationHistories(PluginCall call) {
        try {
            String[] peers = historyRoot().list((dir, name) -> name.matches("[a-f0-9]{64}"));
            if (peers == null) throw new IllegalStateException();
            call.resolve(new JSObject().put("peers", new JSArray(peers)));
        } catch (Exception e) { call.reject("Could not list notification histories."); }
    }

    @PluginMethod public void deleteNotificationHistory(PluginCall call) {
        try {
            File file = historyFile(call);
            SQLiteDatabase.deleteDatabase(file);
            if (file.exists()) throw new IllegalStateException();
            call.resolve();
        } catch (Exception e) { call.reject("Could not delete notification history."); }
    }

    @PluginMethod public void saveNotificationHistory(PluginCall call) {
        historyIO.execute(() -> saveAlerts(call));
    }

    private void saveAlerts(PluginCall call) {
        try {
            File file = historyFile(call);
            JSArray entries = call.getArray("entries");
            if (entries == null) throw new IllegalArgumentException();
            SecretKey secret = key();
            boolean changed = false;
            try (SQLiteDatabase db = SQLiteDatabase.openOrCreateDatabase(file, null)) {
                db.execSQL("CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, preview BLOB NOT NULL)");
                db.beginTransaction();
                try (SQLiteStatement exists = db.compileStatement("SELECT COUNT(*) FROM alerts WHERE id = ?");
                     SQLiteStatement insert = db.compileStatement("INSERT OR IGNORE INTO alerts (id, preview) VALUES (?, ?)")) {
                    for (int i = 0; i < entries.length(); i++) {
                        JSONObject row = entries.getJSONObject(i);
                        String id = row.getString("id");
                        String text = row.getString("text");
                        if (!id.matches("[0-9]{13}\\.[a-f0-9]{16}") || text.length() > 1200) throw new IllegalArgumentException();
                        // Resuming can report the same tray repeatedly. Avoid a
                        // fresh hardware-backed encryption for each duplicate.
                        exists.bindString(1, id);
                        if (exists.simpleQueryForLong() != 0) continue;
                        insert.bindString(1, id);
                        insert.bindBlob(2, encrypt(secret, "history:" + file.getName() + ":" + id, text));
                        if (insert.executeInsert() != -1) changed = true;
                    }
                    db.setTransactionSuccessful();
                } finally { db.endTransaction(); }
            }
            call.resolve(new JSObject().put("changed", changed));
        } catch (Exception e) { call.reject("Could not save notification history."); }
    }

    @PluginMethod public void readNotificationHistory(PluginCall call) {
        historyIO.execute(() -> readAlerts(call));
    }

    private void readAlerts(PluginCall call) {
        try {
            File file = historyFile(call);
            int limit = call.getInt("limit", 0);
            if (limit < 1 || limit > 100) throw new IllegalArgumentException();
            JSArray entries = new JSArray();
            // All signed IDs start with a digit and sort before ':'.
            String[] args = { call.getString("before", ":"), Integer.toString(limit) };
            String sql = "SELECT id, preview FROM alerts WHERE id < ? ORDER BY id DESC LIMIT ?";
            if (file.exists()) {
                try (SQLiteDatabase db = SQLiteDatabase.openDatabase(file.getPath(), null, SQLiteDatabase.OPEN_READONLY);
                     Cursor rows = db.rawQuery(sql, args)) {
                    SecretKey secret = key();
                    while (rows.moveToNext()) {
                        String id = rows.getString(0);
                        String text = decrypt(secret, "history:" + file.getName() + ":" + id, rows.getBlob(1));
                        entries.put(new JSObject().put("id", id).put("text", text));
                    }
                }
            }
            call.resolve(new JSObject().put("entries", entries));
        } catch (Exception e) { call.reject("Could not read notification history."); }
    }
}
