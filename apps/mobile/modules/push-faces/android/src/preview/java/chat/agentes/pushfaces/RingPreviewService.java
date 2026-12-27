package chat.agentes.pushfaces;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import expo.modules.notifications.service.NotificationsService;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/** Waits, awake, and hands expo-notifications the push a `RingPreviewActivity` link asks for, as Firebase would. */
public final class RingPreviewService extends Service {
  private static String ringId = "";
  private static String callId = "";
  private static String orgId = "";
  private static String name = "Ana Lima";

  private final Handler handler = new Handler(Looper.getMainLooper());

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    Uri link = intent == null ? null : intent.getData();
    if (link == null) {
      stopSelf(startId);
      return START_NOT_STICKY;
    }
    long wait = number(link, "after", 1, 50) * 1000L;
    PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
    power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "agentes:ring-preview").acquire(wait + 5_000);
    handler.postDelayed(
        () -> {
          try {
            send(link);
          } catch (JSONException e) {
            throw new IllegalStateException(e);
          }
          stopSelf(startId);
        },
        wait);
    return START_NOT_STICKY;
  }

  private void send(Uri link) throws JSONException {
    Map<String, String> data = new HashMap<>();
    JSONObject body = new JSONObject();
    if ("start".equals(link.getHost())) {
      ringId = UUID.randomUUID().toString();
      callId = or(link, "call", UUID.randomUUID().toString());
      orgId = or(link, "org", "");
      name = or(link, "name", "Ana Lima");
      SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
      iso.setTimeZone(TimeZone.getTimeZone("UTC"));
      body.put("kind", "call_incoming").put("notificationId", ringId);
      body.put("endsAt", iso.format(new Date(System.currentTimeMillis() + number(link, "seconds", 45, 45) * 1000L)));
      say(data, link, name + " is calling you", "calls");
    } else if ("miss".equals(link.getHost())) {
      body.put("kind", "call_missed").put("notificationId", UUID.randomUUID().toString()).put("line", ringId);
      say(data, link, "Missed call from " + name, "default");
    } else {
      body.put("kind", "call_ring_over").put("notificationId", ringId).put("ringId", ringId).put("reason", "answered");
    }
    body.put("callId", callId);
    if (!orgId.isEmpty()) body.put("orgId", orgId);
    data.put("body", body.toString());
    NotificationsService.Companion.receive(this, CallRings.INSTANCE.expoNotification(data), null);
  }

  private void say(Map<String, String> data, Uri link, String title, String channel) throws JSONException {
    data.put("title", title);
    data.put("message", or(link, "reason", ""));
    data.put("tag", ringId);
    data.put("channelId", channel);
    data.put("sound", "default");
    data.put("subtitle", or(link, "workspace", "Northwind"));
    String kind = "agent".equals(link.getQueryParameter("kind")) ? "agent" : "person";
    String id = or(link, "id", "preview-" + kind);
    data.put("sender", new JSONObject().put("id", id).put("kind", kind).put("name", name).toString());
  }

  private static String or(Uri link, String key, String otherwise) {
    String value = link.getQueryParameter(key);
    return value == null || value.isEmpty() ? otherwise : value;
  }

  private static int number(Uri link, String key, int otherwise, int most) {
    try {
      return Math.max(1, Math.min(most, Integer.parseInt(or(link, key, ""))));
    } catch (NumberFormatException e) {
      return otherwise;
    }
  }
}
