package chat.agentes.pushfaces

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Parcelable
import android.os.SystemClock
import android.provider.Settings
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import chat.agentes.callservice.CallService
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.model.NotificationAction
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.NotificationResponse
import expo.modules.notifications.notifications.model.RemoteNotificationContent
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.ExpoHandlingDelegate
import org.json.JSONObject
import java.util.Date
import java.util.concurrent.CopyOnWriteArraySet
import expo.modules.notifications.notifications.model.Notification as ExpoNotification

/**
 * A call that rings this phone with the app away (ADR 0298, "An Android phone rings by itself"): `RingBook` decides,
 * this does it. The ring is one notification that Android itself keeps sounding (`FLAG_INSISTENT`, on a channel whose
 * sound is the phone's ringtone), so silent mode, Do Not Disturb, a normal phone call and the volume are Android's to
 * follow, and it is Android that stops it at its time (`setTimeoutAfter`), also with the app's process gone. Android 7
 * can't stop it by itself, so there it sounds once.
 *
 * A ring is handed around as its push's data (strings alone): it crosses to a `PendingIntent` and back whole, where
 * some versions of Android lose any class of the app's own.
 */
internal object CallRings {
  const val CHANNEL = "calls_ring"

  /** Where a call's page comes back from (`comeBack`): full screen takes a channel that matters, this one without a sound. */
  private const val BACK_CHANNEL = "calls_back"
  private const val BACK_MS = 5_000L

  /** The channel the app makes for calls pushed again and again (`ensureCallsChannel`), and its sound there. */
  private const val OLD_CHANNEL = "calls"
  private const val ANSWER = "answer"
  /** Android says the process has left the screen this long after its last activity did, and a bit more. */
  private const val COVER_MS = 1_000L
  /** From Android 16 an update of a ring that says it already alerted stops its vibration as well as its sound. */
  private const val UPDATE_STOPS_BOTH = 36
  private const val KEPT_IN = "chat.agentes.call_rings"
  private const val KEPT_AS = "rings"
  private const val THEME = "theme"
  private const val WORD = "word."
  private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")
  private val VIBRATION = longArrayOf(0, 1000, 1000)

  private class Posted(val built: Notification, val data: Map<String, String>, val from: Sender, var silenced: Boolean = false)

  private var book: RingBook? = null
  private var watching = false
  private val heard = HashMap<String, Map<String, String>>()
  private val posted = HashMap<String, Posted>()

  /** Hears each ring that ended, by its id: the full-screen ring closes. */
  val ended = CopyOnWriteArraySet<(String) -> Unit>()

  /** The app's own code, while it runs, hears each ring a push or the lock screen ended. */
  @Volatile var tellApp: ((Map<String, String>) -> Unit)? = null

  private var overLock: Activity? = null
  private var uncovered = -COVER_MS

  // ── A push ────────────────────────────────────────────────────────────────

  fun dataOf(notification: ExpoNotification): Map<String, String>? =
    (notification.notificationRequest.trigger as? FirebaseNotificationTrigger)?.remoteMessage?.data

  private fun bodyOf(data: Map<String, String>) = runCatching { JSONObject(data["body"] ?: "{}") }.getOrDefault(JSONObject())

  private fun JSONObject.id(key: String) = optString(key).takeIf { ID.matches(it) }

  /** The ring's id: also its notification's, as every push of it names it. */
  fun idOf(data: Map<String, String>): String? = bodyOf(data).id("notificationId")

  /** A ring that goes on by itself: its push says when it ends. */
  fun isRing(data: Map<String, String>?): Boolean {
    val body = bodyOf(data ?: return false)
    return body.optString("kind") == "call_incoming" && body.id("notificationId") != null && body.optString("endsAt") != ""
  }

  /** What this push does. A ring's end, and a missed call's ring, are over by the time this answers. */
  fun push(context: Context, notification: ExpoNotification): RingBook.Act {
    val data = dataOf(notification) ?: return RingBook.Act.AS_TODAY
    val body = bodyOf(data)
    val kind = body.optString("kind")
    val over = if (kind == "call_ring_over") body.id("ringId") else if (kind == "call_missed") body.id("line") else null
    if (over != null) {
      end(context, over)
      tell(body, over)
    }
    val act = synchronized(this) {
      val id = body.id("notificationId")
      keep(context) {
        push(kind, id, body.optString("endsAt"), body.id("line"), body.id("ringId"), inFront(), now())
      }.also { if (id != null && (it == RingBook.Act.APP || it == RingBook.Act.RING)) heard[id] = data }
    }
    if (act == RingBook.Act.APP || act == RingBook.Act.RING) watch(context)
    return act
  }

  /** A ring or a call over the lock screen comes in front, or leaves: the app itself isn't there then. */
  @Synchronized
  fun cover(activity: Activity, on: Boolean) {
    if (on) {
      overLock = activity
    } else if (overLock === activity) {
      overLock = null
      uncovered = SystemClock.elapsedRealtime()
    }
  }

  /** The app itself is on screen, so its own code hears its pushes. */
  @Synchronized
  fun inFront() =
    overLock == null && SystemClock.elapsedRealtime() - uncovered > COVER_MS &&
      ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

  /** The ring's own screen in the app went quiet as the app left: the notification takes it from there. */
  private fun watch(context: Context) {
    synchronized(this) {
      if (watching) return
      watching = true
    }
    val app = context.applicationContext
    val leaves = object : DefaultLifecycleObserver {
      override fun onStop(owner: LifecycleOwner) {
        val on = synchronized(this@CallRings) { bookOf(app).goOn(now()).mapNotNull { heard[it] } }
        for (data in on) NotificationsService.present(app, expoNotification(data))
      }
    }
    Handler(Looper.getMainLooper()).post { ProcessLifecycleOwner.get().lifecycle.addObserver(leaves) }
  }

  // ── The notification ──────────────────────────────────────────────────────

  /** Rings: `built` is what expo-notifications made of the push, whose tap, icon and data stay. */
  fun ring(context: Context, data: Map<String, String>, built: Notification) {
    val id = idOf(data) ?: return
    val from = callerOf(data, built)
    // Before the lock: a photo may take a moment, and the ring's end mustn't wait for it.
    Faces.soon(context, from)
    ensureChannel(context)
    synchronized(this) {
      if (!bookOf(context).isUp(id, now())) return
      heard[id] = data
      posted[id] = Posted(built, data, from)
      show(context, id)
      keep(context) { shown(id, true) }
    }
    RingService.start(context)
  }

  /**
   * Stops the sound and the vibration of what rings, which stays up to answer: a call begins on this phone, or a volume
   * key where Android doesn't do it by itself (`RingService`).
   */
  @Synchronized
  fun silence(context: Context) {
    for ((id, it) in posted) {
      if (it.silenced || !isUp(context, id)) continue
      it.silenced = true
      // Before Android 16 an update stops the sound alone, never the vibration: only its going does both.
      if (Build.VERSION.SDK_INT < UPDATE_STOPS_BOTH) notices(context).cancel(id, 0)
      show(context, id)
    }
  }

  /** Its notification is there still: one the person swiped away never comes back. */
  private fun isUp(context: Context, id: String) = notices(context).activeNotifications.any { it.tag == id }

  /** Another call that rings here, for the full-screen ring to show once its own ended. */
  @Synchronized
  fun next(context: Context): Map<String, String>? =
    bookOf(context).showing(now()).firstNotNullOfOrNull { id -> posted[id]?.takeIf { isUp(context, id) }?.data }

  /** The app's own ring screen sounds from here on: the notification goes, the ring doesn't. */
  @Synchronized
  fun here(context: Context, id: String) {
    posted.remove(id)
    if (id in bookOf(context).showing(now())) notices(context).cancel(id, 0)
    keep(context) { shown(id, false) }
    RingService.check(context)
  }

  /** That ring is over on this phone. True when it was going on. */
  fun end(context: Context, id: String): Boolean {
    val was = synchronized(this) {
      val was = keep(context) { end(id, now()) }
      heard.remove(id)
      // Never one that was over already: its missed call may be up in its place.
      if (posted.remove(id) != null || was) notices(context).cancel(id, 0)
      // Android kept any other ring mute while this one sounded, and decides again only as it is posted.
      if (was) for ((other, it) in posted) if (!it.silenced && isUp(context, other)) show(context, other)
      was
    }
    for (hear in ended) hear(id)
    RingService.check(context)
    return was
  }

  /** How long this phone still rings for something (ms), and for this ring. */
  @Synchronized
  fun left(context: Context): Long = bookOf(context).showing(now()).maxOfOrNull { bookOf(context).left(it, now()) } ?: 0

  @Synchronized
  fun left(context: Context, id: String): Long = bookOf(context).left(id, now())

  private fun show(context: Context, id: String) {
    val it = posted[id] ?: return
    val left = bookOf(context).left(id, now())
    if (left <= 0) return
    try {
      notices(context).notify(id, 0, dress(context, id, it, left, plain = false))
    } catch (e: IllegalArgumentException) {
      // This phone's Android wants more for a call's own style than its source says: the plain one always goes.
      notices(context).notify(id, 0, dress(context, id, it, left, plain = true))
    }
  }

  /**
   * What the person chose for calls on a locked phone, on this channel or the one before it: hidden words, or nothing.
   * An app can't carry it from one channel to another, so each notification says it. Null: they left it alone.
   */
  private fun hiddenWhenLocked(context: Context): Int? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
    return listOf(CHANNEL, OLD_CHANNEL)
      .mapNotNull { notices(context).getNotificationChannel(it)?.lockscreenVisibility }
      .filter { it == Notification.VISIBILITY_PRIVATE || it == Notification.VISIBILITY_SECRET }
      .minOrNull()
  }

  private fun dress(context: Context, id: String, it: Posted, left: Long, plain: Boolean): Notification {
    val hidden = hiddenWhenLocked(context)
    // Posted anew only to be quiet (`silence`): it comes up over nothing again.
    val anew = it.silenced && Build.VERSION.SDK_INT < UPDATE_STOPS_BOTH
    // From Android 10 it needs the permission, and without it a call's own style is refused.
    val full = hidden == null && !anew && (Build.VERSION.SDK_INT < 29 || asksFullScreen(context))
    val rings = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
    val face = Faces.kept(context, it.from)
    val decline = declineIntent(context, id, it.data)
    val answer = RingActivity.pending(context, id, it.data, RingActivity.ANSWER)
    val builder = Notification.Builder.recoverBuilder(context, it.built)
      .setCategory(Notification.CATEGORY_CALL)
      .setVisibility(hidden ?: Notification.VISIBILITY_PUBLIC)
      .setContentTitle(it.from.name)
      .setContentText(null)
      .setOngoing(rings)
      // A tap opens the app, whose ring screen puts this away once it sounds (`here`).
      .setAutoCancel(false)
      // On an update with this and FLAG_INSISTENT, Android stops what it was playing.
      .setOnlyAlertOnce(it.silenced)
      // A group of its own: Android folds an app's ungrouped ones together, and two calls would show as one.
      .setGroup(id)
    if (full) builder.setFullScreenIntent(RingActivity.pending(context, id, it.data, RingActivity.SHOW), true)
    if (rings) {
      // Posted anew, only a group that leaves the sound to a summary, which it doesn't have, keeps it quiet.
      builder.setChannelId(CHANNEL).setTimeoutAfter(left)
        .setGroupAlertBehavior(if (anew) Notification.GROUP_ALERT_SUMMARY else Notification.GROUP_ALERT_ALL)
    } else {
      @Suppress("DEPRECATION")
      builder.setSound(Settings.System.DEFAULT_RINGTONE_URI, RINGTONE).setVibrate(VIBRATION)
        .setPriority(Notification.PRIORITY_MAX)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !plain && RingBook.callStyle(Build.VERSION.SDK_INT, full)) {
      val person = Person.Builder().setKey(it.from.key).setName(it.from.name).setIcon(Icon.createWithBitmap(face)).build()
      val colors = RingColors(night(context))
      builder.setStyle(
        Notification.CallStyle.forIncomingCall(person, decline, answer)
          .setDeclineButtonColorHint(colors.danger).setAnswerButtonColorHint(colors.ink),
      )
    } else {
      val text = context.getString(androidx.core.R.string.call_notification_incoming_text)
      builder.setContentText(text).setStyle(Notification.BigTextStyle().bigText(text)).setLargeIcon(face).setActions(
        action(context.getString(androidx.core.R.string.call_notification_decline_action), decline),
        action(context.getString(androidx.core.R.string.call_notification_answer_action), answer),
      )
    }
    return builder.build().apply { if (rings) flags = flags or Notification.FLAG_INSISTENT }
  }

  private fun action(title: String, intent: PendingIntent) = Notification.Action.Builder(null as Icon?, title, intent).build()

  /**
   * The ring's channel, made once: a channel's sound can't be changed after. What the person chose for calls on the
   * one before it is carried over: turned off or down, no sound, a sound of their own, no vibration.
   */
  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = notices(context)
    if (manager.getNotificationChannel(CHANNEL) != null) return
    val name = context.getString(androidx.core.R.string.call_notification_incoming_text)
    val before = manager.getNotificationChannel(OLD_CHANNEL)
    val importance = minOf(before?.importance ?: NotificationManager.IMPORTANCE_HIGH, NotificationManager.IMPORTANCE_HIGH)
    val channel = NotificationChannel(CHANNEL, name, importance)
    val chose = before != null && before.sound != Settings.System.DEFAULT_NOTIFICATION_URI
    channel.setSound(if (chose) before?.sound else Settings.System.DEFAULT_RINGTONE_URI, RINGTONE)
    channel.enableVibration(before?.shouldVibrate() ?: true)
    if (channel.shouldVibrate()) channel.vibrationPattern = VIBRATION
    manager.createNotificationChannel(channel)
  }

  private val RINGTONE: AudioAttributes by lazy {
    AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
  }

  /** Who calls, and the workspace where the push names it. A push without a sender still says who in its title. */
  fun callerOf(data: Map<String, String>, built: Notification? = null): Sender =
    Sender.of(data) ?: Sender(
      id = "",
      agent = false,
      name = data["title"]?.trim()?.takeIf { it.isNotEmpty() }
        ?: built?.extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.takeIf { it.isNotBlank() } ?: "?",
      line = null,
      photo = null,
      workspace = data["subtitle"]?.trim()?.takeIf { it.isNotEmpty() }?.take(80),
      orgId = null,
    )

  // ── Decline and Answer ────────────────────────────────────────────────────

  private fun declineIntent(context: Context, id: String, data: Map<String, String>): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      0,
      Intent(context, DeclineReceiver::class.java).setData(uriOf(id)).putExtras(bundleOf(data))
        .addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

  /** Silent and gone at once, then told to the server by the app's own code, once however often it is pressed. */
  fun decline(context: Context, data: Map<String, String>) {
    val id = idOf(data) ?: return
    if (end(context, id)) DeclineService.start(context, data["body"] ?: return)
  }

  /**
   * Answer, from a ring over the lock screen or its notification. Locked, the call alone goes over the lock screen
   * (`LockedCallActivity`); anything else is the app's, which opens on the call as from any notification's button, once
   * the phone is unlocked. Until then it rings on. Also where the microphone isn't allowed yet: only the app asks.
   */
  fun answer(activity: Activity, data: Map<String, String>) {
    val id = idOf(data) ?: return
    val locked = keyguard(activity).isDeviceLocked
    val mic = ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO)
    if (!locked || mic != PackageManager.PERMISSION_GRANTED) return openUnlocked(activity, data)
    LockedCallActivity.open(activity, data)
    silence(activity)
    // Its screen in the app, if one is up behind the lock, closes: the call is answered here.
    tell(bodyOf(data), id)
    end(activity, id)
    activity.finish()
  }

  /** Opens the app on this ring's call, answered, once the phone is unlocked; `activity` goes with it. */
  fun openUnlocked(activity: Activity, data: Map<String, String>) {
    val open = {
      // Any other call that rings goes on without a sound: this phone is about to be in one.
      silence(activity)
      idOf(data)?.let { end(activity, it) }
      openApp(activity, data)
      activity.finish()
    }
    val keyguard = keyguard(activity)
    if (!keyguard.isKeyguardLocked || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return open()
    keyguard.requestDismissKeyguard(
      activity,
      object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() = open()
      },
    )
  }

  /** As expo-notifications' own forwarder does for a button that opens the app: the app hears "answer" on this push. */
  private fun openApp(activity: Activity, data: Map<String, String>) {
    val notification = expoNotification(data)
    val action = NotificationAction(ANSWER, null, true)
    ExpoHandlingDelegate.openAppToForeground(activity, NotificationResponse(action, notification))
    val pressed = Intent()
      .putExtra(NotificationsService.NOTIFICATION_KEY, notification as Parcelable)
      .putExtra(NotificationsService.NOTIFICATION_ACTION_KEY, action as Parcelable)
    activity.sendBroadcast(NotificationsService.createNotificationResponseBroadcastIntent(activity.applicationContext, pressed))
  }

  private fun tell(body: JSONObject, ringId: String) {
    val ring = mapOf("ringId" to ringId, "callId" to body.optString("callId"), "orgId" to body.optString("orgId"))
    tellApp?.invoke(ring)
  }

  /**
   * Has Android open `page` behind the lock. It refuses an app that starts one itself as it goes out of sight, also one
   * still in view for the half second after the launcher says the person goes home, but opens what a notification asks
   * for full screen while the phone is locked. This one makes no sound, and goes as the page is back (`cameBack`).
   * False where that isn't sure: the phone gives the app no full screen, the person turned this channel down, or Do Not
   * Disturb is on, which lets some calls through and never says which.
   */
  @RequiresApi(Build.VERSION_CODES.O)
  fun comeBack(context: Context, page: Intent, from: Sender): Boolean {
    if (!asksFullScreen(context) || fullScreenHeld(context)) return false
    val ongoing = context.getString(androidx.core.R.string.call_notification_ongoing_text)
    val channel = NotificationChannel(BACK_CHANNEL, ongoing, NotificationManager.IMPORTANCE_HIGH)
    channel.setSound(null, null)
    channel.enableVibration(false)
    notices(context).createNotificationChannel(channel)
    val kept = notices(context).getNotificationChannel(BACK_CHANNEL) ?: return false
    if (kept.importance < NotificationManager.IMPORTANCE_HIGH) return false
    val asked = Intent(page).setAction(BACK_CHANNEL)
    val back = PendingIntent.getActivity(context, 0, asked, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    notices(context).notify(
      BACK_CHANNEL,
      0,
      Notification.Builder(context, BACK_CHANNEL)
        .setSmallIcon(CallService.smallIcon(context))
        .setContentTitle(from.name)
        .setContentText(ongoing)
        .setCategory(Notification.CATEGORY_CALL)
        .setVisibility(hiddenWhenLocked(context) ?: Notification.VISIBILITY_PUBLIC)
        .setGroup(BACK_CHANNEL)
        .setTimeoutAfter(BACK_MS)
        .setFullScreenIntent(back, true)
        .build(),
    )
    return kept.canBypassDnd() || notices(context).currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
  }

  /** The page as Android opened it, not as it started itself: a home screen may still come over that one. */
  fun isComeBack(page: Intent) = page.action == BACK_CHANNEL

  fun cameBack(context: Context) = notices(context).cancel(BACK_CHANNEL, 0)

  // ── The words and the theme ───────────────────────────────────────────────

  /** What the open app's ring screen says, in the app's language (`ringWords`), kept for when none of its code runs. */
  fun keepWords(context: Context, words: Map<String, String>) =
    store(context).edit().apply { for ((key, value) in words) putString("$WORD$key", value) }.apply()

  fun word(context: Context, key: String): String? = store(context).getString("$WORD$key", null)

  /** The ring's line under the name, as the open app says it; in Android's words before the app kept its own. */
  fun lineOf(context: Context, from: Sender): String {
    val kept = if (from.workspace == null) word(context, "ringing") else word(context, "ringingIn")?.replace("%s", from.workspace)
    val incoming = context.getString(androidx.core.R.string.call_notification_incoming_text)
    return kept ?: listOfNotNull(incoming, from.workspace).joinToString(", ")
  }

  /**
   * Why an agent calls, its push's text. On a locked phone only where the person lets notifications show what they say:
   * not known is no.
   */
  fun reasonOf(context: Context, data: Map<String, String>, from: Sender): String? {
    if (!from.agent) return null
    val shows = hiddenWhenLocked(context) == null && runCatching {
      // "Don't show any notifications" leaves the second as it was, and a device policy leaves both.
      fun on(name: String) = Settings.Secure.getInt(context.contentResolver, name, 0) == 1
      val held = context.getSystemService(DevicePolicyManager::class.java).getKeyguardDisabledFeatures(null)
      val hides = DevicePolicyManager.KEYGUARD_DISABLE_SECURE_NOTIFICATIONS or
        DevicePolicyManager.KEYGUARD_DISABLE_UNREDACTED_NOTIFICATIONS
      on("lock_screen_show_notifications") && on("lock_screen_allow_private_notifications") && (held and hides) == 0
    }.getOrDefault(false)
    if (!shows && keyguard(context).isKeyguardLocked) return null
    return data["message"]?.trim()?.takeIf { it.isNotEmpty() }
  }

  /** "light", "dark" or "system": the app's own choice, kept for when none of its code runs. */
  fun keepTheme(context: Context, preference: String) = store(context).edit().putString(THEME, preference).apply()

  fun night(context: Context): Boolean = when (store(context).getString(THEME, null)) {
    "dark" -> true
    "light" -> false
    else -> context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
  }

  // ── Full screen ───────────────────────────────────────────────────────────

  /** Whether this build asks for full screen (`RINGS_FULL_SCREEN` in app.config.ts). */
  fun asksFullScreen(context: Context): Boolean =
    runCatching {
      @Suppress("DEPRECATION")
      context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions
        ?.contains(Manifest.permission.USE_FULL_SCREEN_INTENT) == true
    }.getOrDefault(false)

  /** This build asks for it and the phone withholds it, which only its settings change (from Android 14). */
  fun fullScreenHeld(context: Context): Boolean =
    Build.VERSION.SDK_INT >= 34 && asksFullScreen(context) && !notices(context).canUseFullScreenIntent()

  // ── Small things ──────────────────────────────────────────────────────────

  fun uriOf(id: String): Uri = Uri.parse("ring:$id")

  fun bundleOf(data: Map<String, String>) = Bundle().apply { for ((key, value) in data) putString(key, value) }

  fun dataOf(bundle: Bundle?): Map<String, String> =
    bundle?.keySet().orEmpty().mapNotNull { key -> bundle?.getString(key)?.let { key to it } }.toMap()

  /** The push again from its data, as expo-notifications reads one off the wire. */
  fun expoNotification(data: Map<String, String>): ExpoNotification {
    val id = data["tag"] ?: idOf(data) ?: "ring"
    val message = RemoteMessage.Builder("ring").setMessageId(id).setData(data).build()
    val request = NotificationRequest(id, RemoteNotificationContent(message), FirebaseNotificationTrigger(message))
    return ExpoNotification(request, Date())
  }

  private fun now() = System.currentTimeMillis()

  private fun notices(context: Context) = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  fun keyguard(context: Context) = context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager

  private fun store(context: Context) = context.applicationContext.getSharedPreferences(KEPT_IN, Context.MODE_PRIVATE)

  @Synchronized
  private fun bookOf(context: Context): RingBook =
    book ?: RingBook.read(store(context).getString(KEPT_AS, "") ?: "").also { book = it }

  @Synchronized
  private fun <T> keep(context: Context, change: RingBook.() -> T): T {
    val book = bookOf(context)
    return book.change().also { store(context).edit().putString(KEPT_AS, book.saved()).apply() }
  }
}
