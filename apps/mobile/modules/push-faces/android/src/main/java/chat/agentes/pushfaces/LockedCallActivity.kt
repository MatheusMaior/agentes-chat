package chat.agentes.pushfaces

import android.app.Activity
import android.app.ActivityOptions
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import chat.agentes.callservice.CallClock
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.interfaces.fabric.ReactSurface
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.common.UIManagerType
import java.lang.ref.WeakReference

/**
 * A call answered on a locked phone (ADR 0298, "An Android phone rings by itself"): the call alone, over the lock
 * screen. The ring's sky, face and name go on where they were (`RingScene`), and the app's code draws the call under
 * them as a root of its own (`LockedCall`, src/features/calls/LockedCall.tsx). Only this activity and the ring's go
 * over the lock screen: the app's own, with every other screen, never does, so Android itself keeps it behind the lock.
 * Left by Back or Home, the call goes on in its ongoing notification.
 *
 * React Native is never told of it, as `ReactActivity` would: the app behind the lock stays in the background, where it
 * reads nothing, keeps no socket and draws none of its dialogs on this one, and it isn't closed as this one goes. What
 * React Native then stops, drawing and timers, this keeps going for itself (`goOn`).
 */
class LockedCallActivity : AppCompatActivity() {
  private val host: ReactHost? get() = (application as ReactApplication).reactHost
  private var surface: ReactSurface? = null
  private var task: Int? = null
  private lateinit var page: FrameLayout
  private val data by lazy { CallRings.dataOf(intent.extras) }
  private val from by lazy { CallRings.callerOf(data) }
  private val started = object : ReactInstanceEventListener {
    override fun onReactContextInitialized(context: ReactContext) = goOn(context)
  }

  /** When the system last took a touch from this page: for its own swipe, up to unlock or back. */
  private var swiped = 0L
  private val waiting = Handler(Looper.getMainLooper())

  private val unlocked = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = tellRoot(front = true, unlocked = true)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    val host = host
    // Brought back after Android closed the app, or just as the call ended: the call was left with it.
    if (savedInstanceState != null || data.isEmpty() || host == null) return finishAndRemoveTask()
    @Suppress("DEPRECATION")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
    edgeToEdge()
    current = WeakReference(this)
    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        // What is open over the page is its code's to close first (`BackHandler` in LockedCall.tsx), then `hide`.
        override fun handleOnBackPressed() {
          // Its swipe was taken from this page as well, and it isn't the one that unlocks.
          swiped = 0L
          if (!isDrawn() || !host.onBackPressed()) moveTaskToBack(true)
        }
      },
    )
    host.addReactInstanceEventListener(started)
    page = FrameLayout(this).apply { clipChildren = false }
    val said = Bundle().apply {
      putString("push", data["body"])
      putString("name", from.name)
      putString("caller", from.id)
      putBoolean("agent", from.agent)
      putString("workspace", from.workspace)
    }
    surface = host.createSurface(this, ROOT, said).also {
      page.addView(it.view, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
      it.view?.setOnHierarchyChangeListener(drawn)
      it.start()
    }
    drawCaller()
    setContentView(page)
  }

  /** The ring's own ground, face and name, still there while the app's code starts, which then draws the call under them. */
  private fun drawCaller() {
    if (page.childCount > 1) page.removeViewAt(0)
    val colors = RingColors(CallRings.night(this))
    val scene = RingScene(this, from, CallRings.reasonOf(this, data, from), colors, answered = true, decline = ::leaveEarly)
    if (isDrawn()) scene.drawnOver()
    scene.onWords = { top ->
      val room = surface?.view?.layoutParams as? FrameLayout.LayoutParams
      if (room != null && room.topMargin != top) {
        room.topMargin = top
        page.post { page.requestLayout() }
      }
    }
    page.addView(scene, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
  }

  private fun isDrawn() = (surface?.view?.childCount ?: 0) > 0

  private val drawn = object : ViewGroup.OnHierarchyChangeListener {
    override fun onChildViewAdded(parent: View?, child: View?) {
      (page.getChildAt(0) as? RingScene)?.drawnOver()
    }

    override fun onChildViewRemoved(parent: View?, child: View?) = Unit
  }

  /** Left before the app's code was there to join: the server is told what a Decline tells it. */
  private fun leaveEarly() {
    data["body"]?.let { DeclineService.start(this, it) }
    finishAndRemoveTask()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (surface == null) return
    edgeToEdge()
    drawCaller()
  }

  override fun onResume() {
    super.onResume()
    CallRings.cover(this, true)
    // Exported, or it is never heard: the lock screen that says it is an app of its own to Android. No other may.
    val present = IntentFilter(Intent.ACTION_USER_PRESENT)
    ContextCompat.registerReceiver(this, unlocked, present, ContextCompat.RECEIVER_EXPORTED)
    tellRoot(front = true)
    host?.currentReactContext?.let(::goOn)
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_CANCEL) swiped = SystemClock.elapsedRealtime()
    return super.dispatchTouchEvent(event)
  }

  override fun onPause() {
    CallRings.cover(this, false)
    // Swiped away, never covered by another app's alarm or call, which this would go over, nor by the screen going off
    // just after a swipe that fell back.
    val byHand = SystemClock.elapsedRealtime() - swiped < SWIPE_MS &&
      getSystemService(PowerManager::class.java).isInteractive
    if (byHand && !isFinishing && CallRings.keyguard(this).isKeyguardLocked) waitBehindLock()
    unregisterReceiver(unlocked)
    tellRoot(front = false)
    host?.currentReactContext?.let { if (it.lifecycleState != LifecycleState.RESUMED) drawingOf(it)?.onHostPause() }
    super.onPause()
  }

  /**
   * The swipe that unlocks a phone puts this page behind the home screen first, and from then on Android lets nothing of
   * the app come to the front. So as it goes, Android itself opens it again behind the lock (`CallRings.comeBack`): there
   * it is in front once the phone is unlocked, and the app takes over. Where Android may not, it asks by itself too, which
   * some launchers leave it time for from Android 16. After `WAIT_MS` the person had gone away from the call, and it goes.
   */
  private fun waitBehindLock() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) return
    swiped = 0L
    setShowWhenLocked(false)
    val again = Intent(this, LockedCallActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
    if (!CallRings.comeBack(this, again, from)) startActivity(again)
    waiting.postDelayed({ if (CallRings.keyguard(this).isKeyguardLocked) moveTaskToBack(true) }, WAIT_MS)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (CallRings.isComeBack(intent)) CallRings.cameBack(this)
  }

  override fun onDestroy() {
    waiting.removeCallbacksAndMessages(null)
    CallRings.cameBack(this)
    CallClock.letGo(this)
    host?.removeReactInstanceEventListener(started)
    surface?.stop()
    host?.currentReactContext?.let { context -> task?.let { HeadlessJsTaskContext.getInstance(context).finishTask(it) } }
    super.onDestroy()
  }

  /** Whether the person has this in front of them, and has unlocked the phone under it: the app takes over then. */
  private fun tellRoot(front: Boolean, unlocked: Boolean = front && !CallRings.keyguard(this).isKeyguardLocked) {
    told = mapOf("front" to front, "unlocked" to unlocked)
    tell?.invoke(told)
  }

  /** Timers run while a task of the app's code does (`LockedCall` in lock-screen.ts), and what is drawn while in view. */
  private fun goOn(context: ReactContext) {
    if (surface == null) return
    if (task == null) {
      CallClock.hold(this)
      task = HeadlessJsTaskContext.getInstance(context)
        .startTask(HeadlessJsTaskConfig(ROOT, Arguments.createMap(), 0, true))
    }
    if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) drawingOf(context)?.onHostResume()
  }

  /** What puts the app's views on screen, frame by frame. */
  private fun drawingOf(context: ReactContext) =
    UIManagerHelper.getUIManager(context, UIManagerType.FABRIC) as? LifecycleEventListener

  companion object {
    private const val ROOT = "LockedCall"
    private const val SWIPE_MS = 2_000L

    /** Time to be recognised or to type a PIN. */
    private const val WAIT_MS = 15_000L
    private var current = WeakReference<LockedCallActivity>(null)

    /** The app's code hears each change of `told` (`useLockedPage`, src/features/calls/system-ring.ts). */
    @Volatile var tell: ((Map<String, Boolean>) -> Unit)? = null
    @Volatile var told = mapOf("front" to false, "unlocked" to false)
      private set

    internal fun open(from: Activity, data: Map<String, String>) {
      from.startActivity(
        Intent(from, LockedCallActivity::class.java)
          .putExtras(CallRings.bundleOf(data))
          // One call at a time: another one answered takes this one's place, on a root of its own.
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
        // The same place goes on: nothing slides or fades.
        ActivityOptions.makeCustomAnimation(from, 0, 0).toBundle(),
      )
    }

    /** The call is over: the lock screen comes back. */
    internal fun leave() = on { finishAndRemoveTask() }

    internal fun hide() = on { moveTaskToBack(true) }

    /** The app, on this call: the phone is unlocked. */
    internal fun unlock() = on { CallRings.openUnlocked(this, data) }

    private fun on(act: LockedCallActivity.() -> Unit) {
      val activity = current.get() ?: return
      activity.runOnUiThread { activity.act() }
    }
  }
}
