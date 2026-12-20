package dev.raffia.agent;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Notifications of the phone app (web side: src/notify.ts): "Raffia is done" and "Raffia needs your approval"
 * while the app is in the background. Tapping one opens the app on that chat (event "open" with the session id).
 * Android 13+ asks the user once for permission (POST_NOTIFICATIONS); it can be turned off in Raffia's settings
 * or in Android's app settings.
 */
@CapacitorPlugin(
    name = "RaffiaNotify",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class NotifyPlugin extends Plugin {
    private static final String CHANNEL = "raffia_chat";
    private static final String EXTRA_SESSION = "raffia_session";

    private String pendingSession;

    @Override
    public void load() {
        // Opened from a notification while the app was closed
        Intent intent = getActivity() != null ? getActivity().getIntent() : null;
        if (intent != null) pendingSession = intent.getStringExtra(EXTRA_SESSION);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String session = intent.getStringExtra(EXTRA_SESSION);
        if (session == null) return;
        JSObject ev = new JSObject();
        ev.put("sessionId", session);
        notifyListeners("open", ev, true);
    }

    private boolean granted() {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) return false;
        return NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
    }

    private JSObject state() {
        JSObject r = new JSObject();
        r.put("granted", granted());
        return r;
    }

    @PluginMethod
    public void check(PluginCall call) {
        call.resolve(state());
    }

    @PluginMethod
    public void request(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterRequest");
            return;
        }
        call.resolve(state());
    }

    @PermissionCallback
    private void afterRequest(PluginCall call) {
        call.resolve(state());
    }

    /** The chat a notification opened while the app was closed (once), or null */
    @PluginMethod
    public void takeOpened(PluginCall call) {
        JSObject r = new JSObject();
        r.put("sessionId", pendingSession);
        pendingSession = null;
        call.resolve(r);
    }

    @PluginMethod
    public void show(PluginCall call) {
        if (!granted()) {
            call.resolve(state());
            return;
        }
        Context ctx = getContext();
        String title = call.getString("title", "Raffia Agent");
        String body = call.getString("body", "");
        String session = call.getString("sessionId", null);
        String channelName = call.getString("channelName", "Chat");
        int id = call.getInt("id", (int) (System.currentTimeMillis() & 0x7fffffff));

        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(new NotificationChannel(CHANNEL, channelName, NotificationManager.IMPORTANCE_DEFAULT));
            }
        }
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (session != null) open.putExtra(EXTRA_SESSION, session);
        PendingIntent tap = PendingIntent.getActivity(ctx, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_raffia)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT);
        try {
            NotificationManagerCompat.from(ctx).notify(id, b.build());
        } catch (SecurityException e) {
            // Permission taken away in the meantime
        }
        call.resolve(state());
    }
}
