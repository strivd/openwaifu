package com.strivd.openwaifu;

import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.UUID;
import org.junit.Test;
import static org.junit.Assert.*;

public class ReplyServiceTest {
    @Test public void portraitHasTransparentCornersAndAnOpaqueCenter() {
        Bitmap square = Bitmap.createBitmap(192, 192, Bitmap.Config.ARGB_8888);
        square.eraseColor(Color.MAGENTA);
        Bitmap icon = ReplyService.roundPortrait(square);
        for (int x : new int[]{0, 191}) {
            for (int y : new int[]{0, 191}) assertEquals(0, Color.alpha(icon.getPixel(x, y)));
        }
        assertEquals(Color.MAGENTA, icon.getPixel(96, 96));
    }

    private static boolean transferring(Context app) {
        for (android.app.ActivityManager.RunningServiceInfo entry :
                app.getSystemService(android.app.ActivityManager.class).getRunningServices(100)) {
            if (entry.service.getClassName().equals(ChatTransfer.class.getName()) && entry.foreground)
                return true;
        }
        return false;
    }

    @Test public void backgroundTransferEndsOnlyAfterTheLastReply() {
        android.app.Instrumentation test = InstrumentationRegistry.getInstrumentation();
        Context app = test.getTargetContext();
        app.startActivity(new Intent(app, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        long deadline = SystemClock.elapsedRealtime() + 10000;
        while (!MainActivity.resumed && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
        assertTrue(MainActivity.resumed);
        ChatTransfer.begin(app);
        ChatTransfer.begin(app);
        test.waitForIdleSync();
        assertFalse(transferring(app));
        test.getUiAutomation().performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_HOME);
        deadline = SystemClock.elapsedRealtime() + 5000;
        while (!transferring(app) && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
        ChatTransfer.end();
        test.waitForIdleSync();
        try {
            assertTrue("Second reply still in flight", transferring(app));
        } finally {
            ChatTransfer.end();
        }
        deadline = SystemClock.elapsedRealtime() + 5000;
        while (transferring(app) && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
        assertFalse("Left a foreground service running", transferring(app));
    }

    @Test public void backgroundReplyUsesOnlyItsOwnLocalProfile() throws Exception {
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        String key = UUID.randomUUID().toString();
        Context context = new android.content.ContextWrapper(app) {
            @Override public android.content.SharedPreferences getSharedPreferences(String name, int mode) {
                return app.getSharedPreferences(key, mode);
            }
        };
        NotificationManager manager = app.getSystemService(NotificationManager.class);
        context.getSharedPreferences("openwaifu", 0).edit().putString("portraits",
            "{\"one\":{\"name\":\"First\",\"image\":\"\"},\"two\":{\"name\":\"Second\",\"image\":\"\"}}").commit();
        InstrumentationRegistry.getInstrumentation().getUiAutomation().performGlobalAction(
            android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_HOME);
        long deadline = SystemClock.elapsedRealtime() + 5000;
        while (MainActivity.resumed && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
        assertFalse(MainActivity.resumed);
        String response = "{\"text\":\"" + key + "\",\"alertId\":\"remote\"}";
        try {
            ReplyService.direct(context, "one", true, response);
            ReplyService.direct(context, "muted", false, response);
            ReplyService.direct(context, "two", false, response);
            SystemClock.sleep(1000);
            int count = 0;
            for (StatusBarNotification entry : manager.getActiveNotifications()) {
                android.os.Bundle extras = entry.getNotification().extras;
                if (!key.equals(extras.getString("android.text"))) continue;
                count++;
                assertEquals("Second", extras.getString("android.title"));
                assertFalse(extras.containsKey("openwaifu"));
            }
            assertEquals(1, count);
        } finally {
            app.deleteSharedPreferences(key);
            for (StatusBarNotification entry : manager.getActiveNotifications())
                if (key.equals(entry.getNotification().extras.getString("android.text"))) manager.cancel(entry.getTag(), 0);
        }
    }

    @Test public void foregroundReplyReachesMessagesChannel() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        assertTrue("Grant POST_NOTIFICATIONS before testing", manager.areNotificationsEnabled());
        String ref = UUID.randomUUID().toString();
        context.startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        long startDeadline = SystemClock.elapsedRealtime() + 10000;
        while (!MainActivity.resumed && SystemClock.elapsedRealtime() < startDeadline) SystemClock.sleep(100);
        assertTrue("App did not resume", MainActivity.resumed);
        try {
            context.sendBroadcast(new Intent("com.google.android.c2dm.intent.RECEIVE")
                .setClassName(context, "com.google.firebase.iid.FirebaseInstanceIdReceiver")
                .putExtra("openwaifuPortrait", "0123456789abcdef0123456789abcdef")
                .putExtra("openwaifu", ref)
                .putExtra("openwaifuText", "Foreground reply"));
            long deadline = SystemClock.elapsedRealtime() + 5000;
            while (SystemClock.elapsedRealtime() < deadline) {
                for (StatusBarNotification entry : manager.getActiveNotifications()) {
                    if (!ref.equals(entry.getTag())) continue;
                    assertEquals("openwaifu_messages", entry.getNotification().getChannelId());
                    assertEquals("Foreground reply", entry.getNotification().extras.getString("openwaifuText"));
                    assertNotNull(entry.getNotification().contentIntent);
                    return;
                }
                SystemClock.sleep(100);
            }
            fail("No foreground reply notification");
        } finally {
            manager.cancel(ref, 0);
        }
    }
}
