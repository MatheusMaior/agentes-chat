package chat.agentes.callservice

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat
import androidx.core.graphics.drawable.IconCompat
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/**
 * The call's ongoing notification: while it shows, Android keeps the call's microphone (and its camera, while on) open
 * with the app in the background. A tap opens the call; Hang up and Mute are told to the app, whose own code leaves
 * the call and stops this, or turns the microphone. Started and stopped by `CallServiceModule`.
 *
 * React Native stops the app's timers as its screen goes, and the call's heartbeat with them, after which the media
 * server lets go of this phone: for as long as this runs, so does a task of the app's code that keeps them going, on
 * a clock that goes on where the phone gives an app out of sight no frames (`CallClock`).
 *
 * Android 12 and later draw it as a call (`CallStyle`), which the system refuses, throwing, outside a foreground
 * service or a full-screen intent: it is only ever posted through `startForeground`. Earlier, androidx makes the same
 * a plain notification with the same buttons. The system words Hang up and "Ongoing call", in the phone's language.
 */
class CallService : Service() {
  private var onCall = false
  private var letTimersStop: (() -> Unit)? = null
  private var awake: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val callId = intent?.data?.lastPathSegment ?: ""
    intent?.action?.let { press ->
      val tell = onPress
      // No call: pressed just as it ended, the press started the service anew. No one to tell: the app's code is gone.
      if (onCall && tell != null) tell(press, callId) else stopSelf(startId)
      return START_NOT_STICKY
    }
    val first = !onCall
    onCall = true
    CallClock.hold(this)
    stayAwake()
    keepTimers()
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: ""
    val mic = intent?.getStringExtra(EXTRA_MIC) ?: MIC_BLOCKED
    val types = typesOf(mic != MIC_BLOCKED, intent?.getBooleanExtra(EXTRA_CAMERA, false) == true)
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL) == null) {
      // Android leaves a silent channel's notifications (IMPORTANCE_LOW) out of the lock screen, where Hang up is needed:
      // one that may sound, with no sound. An app can't raise a channel it made, so the old one goes.
      manager.deleteNotificationChannel(SILENT_CHANNEL)
      val channel = NotificationChannel(CHANNEL, text, NotificationManager.IMPORTANCE_DEFAULT)
      channel.setSound(null, null)
      channel.enableVibration(false)
      manager.createNotificationChannel(channel)
    }
    // The call in both intents' address, so one call's button never hangs up the next one.
    val call = callUri(callId)
    val pending = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val view = Intent(Intent.ACTION_VIEW, call)
      .setPackage(packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    fun press(action: String) =
      PendingIntent.getService(this, 0, Intent(this, CallService::class.java).setAction(action).setData(call), pending)
    val place = intent?.getStringExtra(EXTRA_PLACE) ?: text
    val since = intent?.getLongExtra(EXTRA_SINCE, 0L) ?: 0L
    val who = Person.Builder().setName(place).setIcon(faceAt(intent?.getStringExtra(EXTRA_FACE))).build()
    val builder = NotificationCompat.Builder(this, CHANNEL)
      .setStyle(NotificationCompat.CallStyle.forOngoingCall(who, press(HANG_UP)))
      .setVisibility(hiddenWhenLocked(manager) ?: NotificationCompat.VISIBILITY_PUBLIC)
      .setSmallIcon(smallIcon(this))
      .setOngoing(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      // A group of its own: Android folds an app's ungrouped ones into one line, and Hang up with them.
      .setGroup(CHANNEL)
      // The status bar's call chip counts from here too, and has no clock at 0. The card's own has to be turned off:
      // Android 16 counts a 0 from when this was posted.
      .setWhen(since)
      .setShowWhen(since > 0L)
      .setUsesChronometer(since > 0L)
      .setContentIntent(PendingIntent.getActivity(this, 0, view, pending))
    if (mic != MIC_BLOCKED) {
      val icon = if (mic == MIC_OFF) R.drawable.call_mic_off else R.drawable.call_mic
      builder.addAction(icon, intent?.getStringExtra(EXTRA_MUTE), press(MUTE))
    }
    val notification = builder.build()
    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, types)
    } catch (e: Exception) {
      // Refused anew once it runs: it goes on as it was, its microphone open.
      if (!first) return START_NOT_STICKY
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

  override fun onDestroy() {
    CallClock.letGo(this)
    letTimersStop?.invoke()
    awake?.release()
    super.onDestroy()
  }

  /** Muted, with nobody speaking, nothing else keeps a phone with its screen off from sleeping, and the timers with it. */
  private fun stayAwake() {
    if (awake != null) return
    awake = getSystemService(PowerManager::class.java)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:call")
      .apply { acquire() }
  }

  /** `OngoingCall` in lock-screen.ts, ended as this goes. */
  private fun keepTimers() {
    if (letTimersStop != null) return
    val context = (application as? ReactApplication)?.reactHost?.currentReactContext ?: return
    val tasks = HeadlessJsTaskContext.getInstance(context)
    val task = tasks.startTask(HeadlessJsTaskConfig(TASK, Arguments.createMap(), 0, true))
    letTimersStop = { tasks.finishTask(task) }
  }

  /**
   * What the person chose for calls on a locked phone, on the channels a call rings on (`CallRings.hiddenWhenLocked`):
   * hidden words, or nothing. Null: they left it alone, and Hang up shows also where the phone hides what is sensitive.
   */
  private fun hiddenWhenLocked(manager: NotificationManager): Int? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
    return RING_CHANNELS
      .mapNotNull { manager.getNotificationChannel(it)?.lockscreenVisibility }
      .filter { it == NotificationCompat.VISIBILITY_PRIVATE || it == NotificationCompat.VISIBILITY_SECRET }
      .minOrNull()
  }

  /** The face the app saved for whoever the call is with, round; null (the system draws their initial) without one. */
  private fun faceAt(address: String?): IconCompat? {
    val square = Uri.parse(address ?: "").path?.let { BitmapFactory.decodeFile(it) } ?: return null
    val side = FACE_PX.toFloat()
    val round = Bitmap.createBitmap(FACE_PX, FACE_PX, Bitmap.Config.ARGB_8888)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    paint.shader = BitmapShader(square, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
      setLocalMatrix(Matrix().apply { setScale(side / square.width, side / square.height) })
    }
    Canvas(round).drawCircle(side / 2, side / 2, side / 2, paint)
    return IconCompat.createWithBitmap(round)
  }

  companion object {
    const val CHANNEL = "calls_current"
    private const val SILENT_CHANNEL = "calls_ongoing"
    const val NOTIFICATION_ID = 4417
    /** Its buttons, by the event each is told to the app's code as. */
    const val HANG_UP = "onHangUp"
    const val MUTE = "onMute"
    const val EXTRA_TEXT = "text"
    const val EXTRA_PLACE = "place"
    const val EXTRA_SINCE = "since"
    const val EXTRA_FACE = "face"
    /** The microphone (`on`, `off`, or not allowed at all), and what its button says. */
    const val EXTRA_MIC = "mic"
    const val MIC_OFF = "off"
    const val MIC_BLOCKED = "blocked"
    const val EXTRA_MUTE = "mute"
    const val EXTRA_CAMERA = "camera"

    private const val TASK = "OngoingCall"
    private const val FACE_PX = 192
    private val RING_CHANNELS = listOf("calls_ring", "calls")

    /** Hears a button with the call's id, while the app's code runs (`CallServiceModule`). */
    @Volatile var onPress: ((String, String) -> Unit)? = null

    /** The notifications' own icon (expo-notifications makes it), else the app's. */
    fun smallIcon(context: Context): Int =
      context.resources.getIdentifier("notification_icon", "drawable", context.packageName).takeIf { it != 0 }
        ?: context.applicationInfo.icon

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
