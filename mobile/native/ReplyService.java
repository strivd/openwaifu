package com.strivd.openwaifu;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.content.Intent;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Shader;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import com.google.firebase.messaging.RemoteMessage;
import io.capawesome.capacitorjs.plugins.firebase.messaging.MessagingService;
import java.util.Map;
import org.json.JSONObject;

// Portrait replies arrive as data. FCM also hands us ordinary notification
// payloads in the foreground, where it skips automatic tray display.
public final class ReplyService extends MessagingService {
    private static final String CHANNEL = "openwaifu_messages";

    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        String id = data.get("openwaifuPortrait");
        String ref = data.get("openwaifu");
        String text = data.get("openwaifuText");
        boolean reply = ref != null && text != null && (id != null || message.getNotification() != null);
        // Keep live receipts for verified history and unread counts. Background
        // data replies are picked up by the tray scan when the app resumes.
        if (MainActivity.resumed || !reply) super.onMessageReceived(message);
        if (!reply) return;

        post(this, id, ref, text, message.getMessageId());
    }

    static void direct(Context context, String id, boolean confirmed, String response) {
        if (id == null || MainActivity.resumed) return;
        try {
            JSONObject reply = new JSONObject(response);
            if (reply.has("error") || (confirmed && !reply.optString("alertId").isEmpty())) return;
            if (!(reply.opt("text") instanceof String)) return;
            String text = reply.getString("text").trim();
            if (text.isEmpty()) return;
            post(context, id, null, text.substring(0, text.offsetByCodePoints(0,
                Math.min(180, text.codePointCount(0, text.length())))), null);
        } catch (Exception ignored) { /* A notification failure cannot fail chat. */ }
    }

    private static void post(Context context, String id, String ref, String text, String messageId) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Messages", NotificationManager.IMPORTANCE_HIGH));

        // Use a unique action per reply. Extras alone do not distinguish
        // PendingIntents. Preserve both signed fields for tray and tap checks.
        Bundle alert = new Bundle();
        String tag = ref == null ? java.util.UUID.randomUUID().toString() : ref;
        Intent tap = new Intent(context, MainActivity.class)
            .setAction(context.getPackageName() + ".reply." + tag)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        // Local previews open the app without claiming a signed history entry.
        if (ref != null) {
            alert.putString("openwaifu", ref);
            alert.putString("openwaifuText", text);
            tap.putExtras(alert).putExtra("google.message_id", messageId == null ? ref : messageId);
        }
        Notification.Builder builder = new Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentIntent(PendingIntent.getActivity(context, 0, tap,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
            .setAutoCancel(true).setCategory(Notification.CATEGORY_MESSAGE)
            .setContentTitle("OpenWaifu").setContentText(text).addExtras(alert)
            .setStyle(new Notification.BigTextStyle().bigText(text));

        if (id != null && !addPortrait(context, builder, id, text) && ref == null) return;
        manager.notify(tag, 0, builder.build());
    }

    // Some notification trays display the full square bitmap, including
    // the MessagingStyle sender. Mask both icons, even for cached artwork.
    static Bitmap roundPortrait(Bitmap source) {
        int size = Math.min(source.getWidth(), source.getHeight());
        Bitmap result = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setShader(new BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
        float radius = size / 2f;
        new Canvas(result).drawCircle(radius, radius, radius, paint);
        return result;
    }

    private static boolean addPortrait(Context context, Notification.Builder builder, String id, String text) {
        try {
            JSONObject row = new JSONObject(context.getSharedPreferences("openwaifu", Context.MODE_PRIVATE)
                .getString("portraits", "{}")).getJSONObject(id);
            String name = row.getString("name");
            if (!name.isEmpty()) builder.setContentTitle(name);
            byte[] image = Base64.decode(row.getString("image"), Base64.DEFAULT);
            Bitmap face = BitmapFactory.decodeByteArray(image, 0, image.length);
            if (face != null && !name.isEmpty()) {
                face = roundPortrait(face);
                builder.setLargeIcon(face);
                if (Build.VERSION.SDK_INT >= 28) {
                    Person sender = new Person.Builder().setName(name).setKey(id)
                        .setIcon(Icon.createWithBitmap(face)).build();
                    builder.setStyle(new Notification.MessagingStyle(new Person.Builder().setName("You").build())
                        .setGroupConversation(false).addMessage(text, System.currentTimeMillis(), sender));
                }
            }
        } catch (Exception ignored) { return false; }
        return true;
    }
}
