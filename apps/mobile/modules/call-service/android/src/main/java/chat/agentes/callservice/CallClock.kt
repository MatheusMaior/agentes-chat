package chat.agentes.callservice

import android.os.Handler
import android.os.Looper
import android.view.Choreographer.FrameCallback
import com.facebook.react.internal.ChoreographerProvider

/**
 * The frames React Native counts its time by: every JavaScript timer fires on one (`JavaTimerManager`), and it asks for
 * them all through one callback at a time (`ReactChoreographer`). Samsung's One UI gives a process none from 4 s after
 * its last window went away, whatever services it runs, and a call's heartbeats stop with the timers. So while something
 * of a call holds this, a frame that hasn't come in `LATE_MS` is stood in for. Else these are Android's own, unwatched.
 */
object CallClock : ChoreographerProvider, ChoreographerProvider.Choreographer {
  private const val LATE_MS = 100L

  private val main = Handler(Looper.getMainLooper())
  private var waiting: FrameCallback? = null
  private val frame = FrameCallback { tick(it) }
  private val late = Runnable { tick(System.nanoTime()) }

  /** Where the frames come from; the preview app puts One UI's in its place on an emulator (`StoppedFrames`). */
  @JvmStatic
  var frames: ChoreographerProvider.Choreographer? = null
  private val source by lazy { frames ?: AndroidFrames(android.view.Choreographer.getInstance()) }

  private val holders = mutableSetOf<Any>()

  /** Until `letGo`, by what keeps the app's code at work for a call: the call's service, its page, a Decline. */
  @Synchronized
  fun hold(by: Any) {
    // A frame asked for before may be one that never comes.
    if (holders.add(by) && holders.size == 1 && waiting != null) main.postDelayed(late, LATE_MS)
  }

  @Synchronized
  fun letGo(by: Any) {
    if (holders.remove(by) && holders.isEmpty()) main.removeCallbacks(late)
  }

  /** Asked for once, on the main thread. */
  override fun getChoreographer(): ChoreographerProvider.Choreographer = also { source }

  @Synchronized
  override fun postFrameCallback(callback: FrameCallback) {
    waiting = callback
    source.postFrameCallback(frame)
    if (holders.isNotEmpty()) main.postDelayed(late, LATE_MS)
  }

  @Synchronized
  override fun removeFrameCallback(callback: FrameCallback) {
    take()
  }

  /** Whichever comes first takes the callback with it, so the other finds none. */
  private fun tick(at: Long) {
    take()?.doFrame(at)
  }

  @Synchronized
  private fun take(): FrameCallback? {
    source.removeFrameCallback(frame)
    main.removeCallbacks(late)
    return waiting.also { waiting = null }
  }

  private class AndroidFrames(private val phone: android.view.Choreographer) : ChoreographerProvider.Choreographer {
    override fun postFrameCallback(callback: FrameCallback) = phone.postFrameCallback(callback)

    override fun removeFrameCallback(callback: FrameCallback) = phone.removeFrameCallback(callback)
  }
}
