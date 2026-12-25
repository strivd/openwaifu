package com.strivd.openwaifu;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

// Android can block network access seconds after the activity pauses.
// Keep only user-initiated, in-flight chat exchanges alive, never idle
// connections or push registration. All state changes run on the main loop.
public final class ChatTransfer extends Service {
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final String CHANNEL = "openwaifu_transfers";
    private static int pending;
    private static ChatTransfer running;
    private static boolean starting;

    static void begin(Context context) {
        main.post(() -> {
            pending++;
            if (!MainActivity.resumed) background(context);
        });
    }

    static void end() {
        main.post(() -> {
            if (--pending == 0) stop();
        });
    }

    static void background(Context context) {
        if (pending == 0 || starting || running != null) return;
        Intent intent = new Intent(context, ChatTransfer.class);
        try {
            starting = true;
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (RuntimeException denied) {
            // A late activity transition can make promotion unavailable.
            starting = false;
        }
    }

    static void stop() {
        if (running == null) return;
        running.stopForeground(STOP_FOREGROUND_REMOVE);
        running.stopSelf();
        running = null;
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        starting = false;
        try {
            Notification.Builder builder;
            if (Build.VERSION.SDK_INT >= 26) {
                getSystemService(NotificationManager.class).createNotificationChannel(
                    new NotificationChannel(CHANNEL, "Sending and receiving", NotificationManager.IMPORTANCE_LOW));
                builder = new Notification.Builder(this, CHANNEL);
            } else builder = new Notification.Builder(this);
            if (Build.VERSION.SDK_INT >= 31)
                builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_DEFERRED);
            Intent open = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startForeground(75, builder.setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle("OpenWaifu").setContentText("Waiting for a reply…")
                .setCategory(Notification.CATEGORY_PROGRESS).setOngoing(true)
                .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
                .build());
            running = this;
            // A fast reply may have finished while Android started the service.
            if (pending == 0 || MainActivity.resumed) stop();
        } catch (RuntimeException denied) {
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @Override public void onTimeout(int startId) { stopSelf(); }
    @Override public void onTimeout(int startId, int type) { stopSelf(); }
    @Override public void onDestroy() {
        if (running == this) running = null;
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
