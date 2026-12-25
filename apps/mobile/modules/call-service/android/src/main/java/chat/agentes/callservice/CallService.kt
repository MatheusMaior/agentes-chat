package chat.agentes.callservice

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat

/**
 * The call's ongoing notification: while it shows, Android keeps the call's microphone (and its camera, while on) open
 * with the app in the background. A tap opens the call; Hang up is told to the app, whose own code leaves the call and
 * stops this. Started and stopped by `CallServiceModule`.
 *
 * Android 12 and later draw it as a call (`CallStyle`), which the system refuses, throwing, outside a foreground
 * service or a full-screen intent: it is only ever posted through `startForeground`. Earlier, androidx makes the same
 * a plain notification with the same button. The system words the button and "Ongoing call", in the phone's language.
 */
class CallService : Service() {
  private var onCall = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val callId = intent?.data?.lastPathSegment ?: ""
    if (intent?.action == HANG_UP) {
      val tell = onHangUp
      // No call: pressed just as it ended, the press started the service anew. No one to tell: the app's code is gone.
      if (onCall && tell != null) tell(callId) else stopSelf(startId)
      return START_NOT_STICKY
    }
    onCall = true
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: ""
    val types = typesOf(intent?.getBooleanExtra(EXTRA_MIC, false) == true, intent?.getBooleanExtra(EXTRA_CAMERA, false) == true)
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, text, NotificationManager.IMPORTANCE_LOW))
    }
    // The call in both intents' address, so one call's button never hangs up the next one.
    val call = callUri(callId)
    val pending = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val view = Intent(Intent.ACTION_VIEW, call)
      .setPackage(packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    val hangUp = Intent(this, CallService::class.java).setAction(HANG_UP).setData(call)
    val place = intent?.getStringExtra(EXTRA_PLACE) ?: text
    val since = intent?.getLongExtra(EXTRA_SINCE, 0L) ?: 0L
    val notification = NotificationCompat.Builder(this, CHANNEL)
      .setStyle(
        NotificationCompat.CallStyle.forOngoingCall(
          Person.Builder().setName(place).build(),
          PendingIntent.getService(this, 0, hangUp, pending),
        ),
      )
      .setSmallIcon(smallIcon())
      .setOngoing(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      // The status bar's call chip counts from here too, and has no clock at 0. The card's own has to be turned off:
      // Android 16 counts a 0 from when this was posted.
      .setWhen(since)
      .setShowWhen(since > 0L)
      .setUsesChronometer(since > 0L)
      .setContentIntent(PendingIntent.getActivity(this, 0, view, pending))
      .build()
    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, types)
    } catch (e: Exception) {
      // Refused (a permission withdrawn meanwhile). A service started this way that stops before going foreground
      // crashes the app, so it goes foreground as playback, which needs no permission at run time; the call then goes
      // on while the app is in view.
      try {
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, playbackType())
      } catch (again: Exception) {
        stopSelf()
      }
    }
    return START_NOT_STICKY
  }

  /** The notifications' own icon (expo-notifications makes it), else the app's. */
  private fun smallIcon(): Int =
    resources.getIdentifier("notification_icon", "drawable", packageName).takeIf { it != 0 } ?: applicationInfo.icon

  companion object {
    const val CHANNEL = "calls_ongoing"
    const val NOTIFICATION_ID = 4417
    const val HANG_UP = "chat.agentes.callservice.HANG_UP"
    const val EXTRA_TEXT = "text"
    const val EXTRA_PLACE = "place"
    const val EXTRA_SINCE = "since"
    const val EXTRA_MIC = "mic"
    const val EXTRA_CAMERA = "camera"

    /** Hears Hang up with the call's id, while the app's code runs (`CallServiceModule`). */
    @Volatile var onHangUp: ((String) -> Unit)? = null

    /** The call's own screen in the app. */
    fun callUri(callId: String): Uri = Uri.parse("agenteschat://call/${Uri.encode(callId)}")

    /** The service's types: what the call uses now. Listen-only (no microphone allowed), it plays only. */
    fun typesOf(mic: Boolean, camera: Boolean): Int {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return 0
      var types = 0
      if (mic) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      if (camera) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
      return if (types == 0) playbackType() else types
    }

    fun playbackType(): Int =
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) 0 else ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
  }
}
