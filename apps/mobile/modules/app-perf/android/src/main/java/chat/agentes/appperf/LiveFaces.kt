package chat.agentes.appperf

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference

/**
 * The living agents, each by its face's number. A Skia canvas on Android is a surface of its own, and every frame of
 * every one cost the main thread a change of GL context and a buffer swap: a few agents on the screen took nearly all of
 * a slow phone's main thread, at rest too. Here a frame comes as numbers (`Drawing`), is drawn into a picture on a thread
 * of its own, and shows as any other picture does, inside the window's one pass.
 */
internal object LiveFaces {
  private val faces = ConcurrentHashMap<Int, LiveFace>()
  private val views = ConcurrentHashMap<Int, WeakReference<LiveAvatarView>>()

  /** Where frames are drawn. A little under the threads that move the screen, well over background work. */
  val painter: Handler by lazy {
    val thread = HandlerThread("agentes-faces", Process.THREAD_PRIORITY_DEFAULT + Process.THREAD_PRIORITY_LESS_FAVORABLE)
    thread.start()
    Handler(thread.looper)
  }

  fun of(id: Int): LiveFace? = faces[id]

  fun draw(id: Int, sky: String, drawing: FloatArray) {
    if (drawing.size <= Drawing.HEADER) return
    val face = faces[id] ?: LiveFace(id).let { faces.putIfAbsent(id, it) ?: it }
    face.draw(sky, drawing)
  }

  fun drop(id: Int) {
    faces.remove(id)
  }

  fun show(id: Int, view: LiveAvatarView) {
    views[id] = WeakReference(view)
  }

  fun hide(id: Int, view: LiveAvatarView) {
    if (views[id]?.get() === view) views.remove(id)
  }

  /** A new picture of this face is ready. */
  fun changed(id: Int) {
    views[id]?.get()?.changed()
  }

  /** On the main thread, at each step of the auras: the faces with a new picture show it in the same frame. */
  fun showChanged() {
    for (view in views.values) view.get()?.showChanged()
  }

  fun clear() {
    faces.clear()
    views.clear()
  }
}

/** One living face's frames, drawn one at a time into pictures it keeps and uses in turn. */
internal class LiveFace(private val id: Int) {
  private class Frame(val sky: String, val drawing: FloatArray)

  private val waiting = AtomicReference<Frame?>(null)
  private val drawing = Drawing()
  private val canvas = Canvas()
  private val box = RectF()

  // One shown, one ready to be, one to draw the next frame into.
  private val pictures = arrayOfNulls<Bitmap>(3)

  // Kept with the face: the shared pictures let go of the ones nobody asked for in a while.
  private var skyKey = ""
  private var sky: Bitmap? = null

  @Volatile private var ready: Bitmap? = null
  @Volatile private var shown: Bitmap? = null

  private val paintWaiting = Runnable { waiting.getAndSet(null)?.let(::paint) }

  /** The latest picture, for the window's frame now; null before the first. Main thread. */
  fun take(): Bitmap? = ready.also { shown = it }

  /**
   * The first frame is drawn at once, so the face mounts moving; the next ones on their own thread, where one still
   * waiting gives its place to the newer.
   */
  fun draw(sky: String, numbers: FloatArray) {
    val frame = Frame(sky, numbers)
    if (ready == null) paint(frame)
    else if (waiting.getAndSet(frame) == null) LiveFaces.painter.post(paintWaiting)
  }

  @Synchronized
  private fun paint(frame: Frame) {
    val width = frame.drawing[0].toInt().coerceAtLeast(1)
    val height = frame.drawing[1].toInt().coerceAtLeast(1)
    val scale = frame.drawing[2]
    if (frame.sky != skyKey || sky == null) {
      skyKey = frame.sky
      sky = if (skyKey.isEmpty()) null else StaticAvatarCache.get(skyKey)
    }
    // Never a face with no sky behind it: its still stays until there is one.
    if (skyKey.isNotEmpty() && sky == null) return
    val picture = spare(width, height) ?: return
    picture.eraseColor(Color.TRANSPARENT)
    canvas.setBitmap(picture)
    canvas.save()
    sky?.let {
      box.set(0f, 0f, width.toFloat(), height.toFloat())
      canvas.drawBitmap(it, null, box, null)
    }
    canvas.scale(scale, scale)
    drawing.play(canvas, frame.drawing)
    canvas.restoreToCount(1)
    canvas.setBitmap(null)
    ready = picture
    LiveFaces.changed(id)
  }

  private fun spare(width: Int, height: Int): Bitmap? {
    val index = pictures.indices.firstOrNull { pictures[it].let { p -> p == null || (p !== ready && p !== shown) } } ?: return null
    val kept = pictures[index]
    if (kept != null && kept.width == width && kept.height == height) return kept
    val made = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    pictures[index] = made
    return made
  }
}

/**
 * A living agent's face: its still picture (`avatarKey`, as `StaticAvatarView`) until its first frame and while it isn't
 * `living`, then the latest frame it was sent.
 */
class LiveAvatarView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var id = 0
  private var living = false
  private var stillKey = ""
  private var still: Bitmap? = null
  private val box = RectF()

  /** Smooth where something around it is scaled, or stands between two pixels, as an image's is. */
  private val smooth = Paint(Paint.FILTER_BITMAP_FLAG)

  @Volatile private var hasNew = false

  init {
    setWillNotDraw(false)
    isClickable = false
    isFocusable = false
  }

  fun setFace(next: Int) {
    if (next == id) return
    LiveFaces.hide(id, this)
    id = next
    LiveFaces.show(next, this)
    invalidate()
  }

  fun setLiving(next: Boolean) {
    if (next == living) return
    living = next
    invalidate()
  }

  fun setAvatarKey(key: String) {
    if (key == stillKey && still != null) return
    stillKey = key
    still = StaticAvatarCache.get(key)
    invalidate()
  }

  fun release() = LiveFaces.hide(id, this)

  /** From the thread that drew it. While auras move, the window draws at their steps: the face waits for the next one. */
  fun changed() {
    if (AuraClock.running) hasNew = true else postInvalidateOnAnimation()
  }

  fun showChanged() {
    if (!hasNew) return
    hasNew = false
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val picture = (if (living) LiveFaces.of(id)?.take() else null) ?: still ?: return
    // In its own pixels, never stretched to a view a pixel off: the face was drawn on the screen's.
    box.set(0f, 0f, picture.width.toFloat(), picture.height.toFloat())
    canvas.drawBitmap(picture, null, box, smooth)
  }
}
