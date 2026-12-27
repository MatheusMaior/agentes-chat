package chat.agentes.pushfaces

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import chat.agentes.callservice.CallClock
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/** Decline on the ring's notification (ADR 0298). */
class DeclineReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = CallRings.decline(context, CallRings.dataOf(intent.extras))
}

/**
 * Tells the server of a Decline with the app's own code and sign-in, no screen opened: `declineRing`
 * (src/features/calls/decline.ts), which tries until the ring's end. Android lets a pressed notification, and the
 * ring's own screen, start it.
 */
class DeclineService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val push = intent?.getStringExtra(PUSH) ?: return null
    val said = Arguments.createMap().apply { putString(PUSH, push) }
    return HeadlessJsTaskConfig(TASK, said, RingBook.RING_MS + STARTS_MS, true)
  }

  /** Killed midway it isn't started again (React Native asks for that): by then the call may be ringing anew. */
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    CallClock.hold(this)
    super.onStartCommand(intent, flags, startId)
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    CallClock.letGo(this)
    super.onDestroy()
  }

  companion object {
    private const val TASK = "DeclineCall"
    private const val PUSH = "push"

    /** The app's code may take this long to start on a slow phone. */
    private const val STARTS_MS = 15_000L

    internal fun start(context: Context, push: String) {
      try {
        context.startService(Intent(context, DeclineService::class.java).putExtra(PUSH, push))
        // Only once it starts: the service alone lets go of it.
        HeadlessJsTaskService.acquireWakeLockNow(context)
      } catch (e: IllegalStateException) {
        // Android refuses it: the ring is gone here, and the caller hears no answer.
      }
    }
  }
}

/**
 * While the phone rings: keeps the app's process there to silence the ring as a call begins on this phone, the phone's
 * own or one of ours (Android looks only as the ring is posted, and tells of a call from Android 12), and at a volume
 * key up to Android 10 (later Android itself silences a notification at one, and leaves it as it is). Android lets the
 * urgent push start it. Without it the ring still sounds and stops. So it does where Android freezes the process, some
 * 10 s after it left the screen (`OomAdjuster`: a started service keeps only a process that never showed one).
 */
class RingService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private val volume = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.getIntExtra(STREAM, -1) in RINGERS) CallRings.silence(context)
    }
  }

  private val audio by lazy { getSystemService(AudioManager::class.java) }
  private val mode by lazy {
    AudioManager.OnModeChangedListener { if (it in IN_CALL) CallRings.silence(this) }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) registerReceiver(volume, IntentFilter(VOLUME_CHANGED))
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.addOnModeChangedListener(mainExecutor, mode)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    handler.removeCallbacksAndMessages(null)
    val left = CallRings.left(this)
    if (left > 0) handler.postDelayed({ onStartCommand(null, 0, startId) }, left) else stopSelf()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) unregisterReceiver(volume)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.removeOnModeChangedListener(mode)
    super.onDestroy()
  }

  companion object {
    /** `AudioManager.VOLUME_CHANGED_ACTION` and its extra: sent to every app, though not in the SDK. */
    private const val VOLUME_CHANGED = "android.media.VOLUME_CHANGED_ACTION"
    private const val STREAM = "android.media.EXTRA_VOLUME_STREAM_TYPE"
    private val IN_CALL = setOf(AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION)
    private val RINGERS = setOf(AudioManager.STREAM_RING, AudioManager.STREAM_NOTIFICATION)

    internal fun start(context: Context) {
      try {
        context.startService(Intent(context, RingService::class.java))
      } catch (e: IllegalStateException) {
        // Started from the background with no leave to.
      }
    }

    /** A ring ended: with none left it goes too. */
    internal fun check(context: Context) {
      if (CallRings.left(context) <= 0) context.stopService(Intent(context, RingService::class.java))
    }
  }
}
