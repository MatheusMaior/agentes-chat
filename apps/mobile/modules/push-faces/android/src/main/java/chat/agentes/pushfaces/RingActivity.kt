package chat.agentes.pushfaces

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.WindowManager
import androidx.core.view.WindowCompat

/** The page goes under the system's bars, whose marks are drawn to be read on it. */
internal fun Activity.edgeToEdge() {
  val night = CallRings.night(this)
  WindowCompat.enableEdgeToEdge(window)
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
  WindowCompat.getInsetsController(window, window.decorView).apply {
    isAppearanceLightStatusBars = !night
    isAppearanceLightNavigationBars = !night
  }
}

/**
 * A call ringing over the lock screen (ADR 0298, "An Android phone rings by itself"): the app's own ring screen, drawn
 * in Android's views (`RingScene`), since the app's code takes seconds to start on a phone where it was closed. The
 * system's notification makes the sound; a volume key stops it. Gone with the ring. Its words are the system's for a
 * call.
 *
 * The notification's Answer comes here too: from Android 12 only an activity may open the app from a notification.
 */
class RingActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private var data: Map<String, String> = emptyMap()
  private val hear: (String) -> Unit = { id -> if (id == CallRings.idOf(data)) runOnUiThread { over() } }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // From Android 8.1 the manifest says both.
    @Suppress("DEPRECATION")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) {
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    edgeToEdge()
    CallRings.ended.add(hear)
    take(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    take(intent)
  }

  override fun onResume() {
    super.onResume()
    CallRings.cover(this, true)
  }

  override fun onPause() {
    CallRings.cover(this, false)
    super.onPause()
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    CallRings.ended.remove(hear)
    super.onDestroy()
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
    if (keyCode !in VOLUME_KEYS) return super.onKeyDown(keyCode, event)
    // From Android 11 the key has silenced it by now.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) CallRings.silence(this)
    return true
  }

  /** This ring ended: another call that rings too comes in its place. */
  private fun over() {
    val next = CallRings.next(this) ?: return finishAndRemoveTask()
    take(Intent().putExtras(CallRings.bundleOf(next)))
  }

  private fun take(intent: Intent) {
    data = CallRings.dataOf(intent.extras)
    val id = CallRings.idOf(data)
    val left = if (id == null) 0L else CallRings.left(this, id)
    if (left <= 0) return finishAndRemoveTask()
    handler.removeCallbacksAndMessages(null)
    handler.postDelayed(::over, left)
    if (intent.action == ANSWER) CallRings.answer(this, data)
    if (!isFinishing) draw()
  }

  private fun draw() {
    val from = CallRings.callerOf(data)
    title = "${from.name}, ${CallRings.lineOf(this, from)}"
    setContentView(
      RingScene(
        this,
        from,
        CallRings.reasonOf(this, data, from),
        RingColors(CallRings.night(this)),
        answered = false,
        decline = { CallRings.decline(this, data) },
        answer = { CallRings.answer(this, data) },
      ),
    )
  }

  companion object {
    const val SHOW = "chat.agentes.pushfaces.RING"
    const val ANSWER = "chat.agentes.pushfaces.ANSWER"
    private val VOLUME_KEYS =
      setOf(KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_VOLUME_MUTE)

    internal fun pending(context: Context, id: String, data: Map<String, String>, action: String): PendingIntent =
      PendingIntent.getActivity(
        context,
        0,
        Intent(context, RingActivity::class.java).setAction(action).setData(CallRings.uriOf(id))
          .putExtras(CallRings.bundleOf(data)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
  }
}
