package chat.agentes.appperf

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.util.LruCache
import android.view.Choreographer
import android.view.View
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.nio.ByteBuffer
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The sky's drawings, a texel a cell: the GPU draws them large with no smoothing, so a whole screen of sky keeps about
 * 100 KB, and moving one draws nothing again. A view holds on to the picture it shows: one let go of here never goes
 * blank there.
 */
internal object PixelPictures {
  private const val MAX_BYTES = 12 * 1024 * 1024

  private val pictures = object : LruCache<String, Bitmap>(MAX_BYTES) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount.coerceAtLeast(1)
  }

  private val bayer = intArrayOf(0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5)

  /** The dither's threshold at a cell (`packages/ui/src/sky/bayer.ts`). */
  fun threshold(x: Int, y: Int): Float = (bayer[((y and 3) shl 2) or (x and 3)] + 0.5f) / 16

  fun get(key: String): Bitmap? = pictures.get(key)

  /** `cells`: red, green, blue and alpha of each (the colors already multiplied by it), row by row. */
  fun keep(key: String, columns: Int, cells: ByteArray): Boolean {
    if (columns <= 0 || cells.isEmpty() || cells.size % (columns * 4) != 0) return false
    val bitmap = Bitmap.createBitmap(columns, cells.size / (columns * 4), Bitmap.Config.ARGB_8888)
    bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(cells))
    pictures.put(key, bitmap)
    return true
  }

  /**
   * A field of sky. `lines` holds four numbers a row: how deep the sky is there, where its wave stands, how much deeper
   * it gets toward the right and how much of the row shows. `tones`: three bytes each, the ground's own first.
   */
  fun dither(key: String, columns: Int, lines: FloatArray, tones: ByteArray, wave: Float): Boolean {
    val rows = lines.size / 4
    val last = tones.size / 3 - 1
    if (columns <= 0 || rows <= 0 || last < 0) return false
    val cells = ByteArray(columns * rows * 4)
    for (y in 0 until rows) {
      val level = lines[y * 4]
      val phase = lines[y * 4 + 1]
      val tilt = lines[y * 4 + 2]
      val shown = lines[y * 4 + 3]
      for (x in 0 until columns) {
        val edge = threshold(x, y)
        if (shown <= edge * 0.98f + 0.01f) continue
        val across = x.toFloat() / columns
        val deep = (level + wave * sin(across * 5 + phase) + tilt * across).coerceIn(0f, 1f) * last
        val low = deep.toInt()
        val tone = (low + if (deep - low > edge) 1 else 0).coerceAtMost(last) * 3
        val at = (y * columns + x) * 4
        cells[at] = tones[tone]
        cells[at + 1] = tones[tone + 1]
        cells[at + 2] = tones[tone + 2]
        cells[at + 3] = -1
      }
    }
    return keep(key, columns, cells)
  }
}

/**
 * The one clock of what goes by in the sky (`PixelPictureView`'s `drift`), so the splash's clouds and the header's stand
 * in the same places: about ten steps a second at the sky's own pace, every frame while the wind blows. It runs only
 * while something that goes by is on the screen. Main thread only.
 */
internal object SkyClock : Choreographer.FrameCallback {
  /** How much faster the sky goes by in the wind, and how soon it gets there, in seconds. */
  private const val GUST = 26.0
  private const val EASE = 0.26

  /** A late frame moves the sky on by this many seconds at most. */
  private const val LONGEST = 0.25

  /** Between two steps at the sky's own pace. */
  private const val WAIT_MS = 90L

  private val views = LinkedHashSet<PixelPictureView>()
  private var running = false
  private var blowing = false
  private var wind = 0.0
  private var last = 0L

  /** How far the sky has gone by, in seconds of its own pace. */
  var gone = 0.0
    private set

  fun add(view: PixelPictureView) {
    views.add(view)
    if (running) return
    running = true
    last = 0L
    Choreographer.getInstance().postFrameCallback(this)
  }

  fun remove(view: PixelPictureView) {
    views.remove(view)
  }

  fun blow(next: Boolean) {
    blowing = next
    if (!next || !running) return
    // Now, not at the end of the calm pace's wait.
    Choreographer.getInstance().removeFrameCallback(this)
    Choreographer.getInstance().postFrameCallback(this)
  }

  override fun doFrame(frameTimeNanos: Long) {
    if (views.isEmpty()) {
      running = false
      return
    }
    val step = if (last == 0L) 0.0 else ((frameTimeNanos - last) / 1e9).coerceIn(0.0, LONGEST)
    last = frameTimeNanos
    wind += ((if (blowing) 1.0 else 0.0) - wind) * (1 - exp(-step / EASE))
    if (!blowing && wind < 0.004) wind = 0.0
    gone += step * (1 + GUST * wind)
    for (view in views) view.place()
    if (blowing || wind > 0) Choreographer.getInstance().postFrameCallback(this)
    else Choreographer.getInstance().postFrameCallbackDelayed(this, WAIT_MS)
  }
}

/**
 * One of those drawings, as large as the view. It can go by on its own (`drift`) and come in once as it first shows
 * (`rise`, `open`), with nothing to do for JavaScript.
 */
class PixelPictureView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /** What is moved, inside the view React Native lays out. */
  private class Cells(context: Context) : View(context) {
    private val box = Rect()
    val paint = Paint().apply {
      isAntiAlias = false
      isDither = false
      isFilterBitmap = false
    }
    var picture: Bitmap? = null
      set(next) {
        field = next
        invalidate()
      }

    override fun onDraw(canvas: Canvas) {
      val bitmap = picture ?: return
      box.set(0, 0, width, height)
      canvas.drawBitmap(bitmap, null, box, paint)
    }

    override fun hasOverlappingRendering() = false
  }

  private val cells = Cells(context)
  private var key = ""
  private var picture: Bitmap? = null
  private var moving = false
  private var drift = emptyList<Double>()
  private var rises = emptyList<Double>()
  private var opens = emptyList<Double>()
  private var opening: ValueAnimator? = null
  private var came = false

  init {
    clipChildren = false
    clipToPadding = false
    isClickable = false
    isFocusable = false
    addView(cells, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    cells.layout(0, 0, r - l, b - t)
  }

  fun setPicture(next: String) {
    if (next == key && picture != null) return
    key = next
    picture = PixelPictures.get(next)
    if (opening == null) cells.picture = picture
  }

  /** Smoothed, for a drawing already at the screen's own pixels. */
  fun setSmooth(smooth: Boolean) {
    cells.paint.isFilterBitmap = smooth
    cells.invalidate()
  }

  fun setMoving(next: Boolean) {
    moving = next
    follow()
  }

  /**
   * How many points it goes by in a second, how long its way is, where on it it starts and how far that is off the
   * view's left edge.
   */
  fun setDrift(next: List<Double>) {
    drift = if (next.size == 4 && next[1] > 0) next else emptyList()
    follow()
  }

  /** Up from so many points lower and out of nothing, after a wait, in so long (both in ms). */
  fun setRise(next: List<Double>) {
    rises = if (next.size == 3) next else emptyList()
  }

  /**
   * Out of nothing from a cell outward: its column and row, how many cells away it is all there, a wait and how long it
   * takes (both in ms).
   */
  fun setOpen(next: List<Double>) {
    opens = if (next.size == 5) next else emptyList()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    follow()
    if (came) return
    came = true
    comeIn()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    SkyClock.remove(this)
    // Gone before it was all here: it is whole should it come back.
    cells.animate().cancel()
    cells.translationY = 0f
    cells.alpha = 1f
    opening?.cancel()
    opening = null
    cells.picture = picture
  }

  /** Behind another app, or with the screen off, it goes by for nobody: frames keep coming there. */
  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    follow()
  }

  private fun follow() {
    val seen = isAttachedToWindow && windowVisibility == VISIBLE
    if (moving && drift.isNotEmpty() && seen) SkyClock.add(this) else SkyClock.remove(this)
    place()
  }

  /** Where the sky has taken it, in whole pixels of the screen: its cells stay even. */
  fun place() {
    var x = 0.0
    if (drift.size == 4) {
      val way = drift[1]
      val along = drift[2] - drift[0] * SkyClock.gone
      x = along - way * floor(along / way) - drift[3]
    }
    cells.translationX = (x * points()).roundToInt().toFloat()
  }

  private fun points(): Float = resources.displayMetrics.density

  private fun comeIn() {
    if (rises.size == 3) {
      cells.translationY = (rises[0] * points()).toFloat()
      cells.alpha = 0f
      cells.animate()
        .translationY(0f)
        .alpha(1f)
        .setStartDelay(rises[1].toLong())
        .setDuration(rises[2].toLong())
        .setInterpolator(PathInterpolator(0.22f, 1f, 0.36f, 1f))
        .start()
    }
    val whole = picture
    if (opens.size == 5 && whole != null) {
      val sky = Opening(whole, opens[0].toFloat(), opens[1].toFloat(), opens[2].toFloat())
      cells.picture = sky.picture
      opening = ValueAnimator.ofFloat(0f, 1f).apply {
        startDelay = opens[3].toLong()
        duration = opens[4].toLong()
        interpolator = LinearInterpolator()
        addUpdateListener {
          val part = it.animatedValue as Float
          if (part < 1f) {
            sky.reach(part)
            cells.invalidate()
          } else {
            opening = null
            cells.picture = picture
          }
        }
        start()
      }
    }
  }

  /** `whole` coming in cell by cell from (`x`, `y`) outward, in the dither's own steps. */
  private class Opening(whole: Bitmap, x: Float, y: Float, reach: Float) {
    private val columns = whole.width
    private val rows = whole.height
    private val all = IntArray(columns * rows)
    private val shown = IntArray(columns * rows)
    private val turn = FloatArray(columns * rows)
    val picture: Bitmap = Bitmap.createBitmap(columns, rows, Bitmap.Config.ARGB_8888)

    init {
      whole.getPixels(all, 0, columns, 0, 0, columns, rows)
      for (row in 0 until rows) {
        val down = row - y
        for (column in 0 until columns) {
          val along = column - x
          turn[row * columns + column] =
            sqrt(along * along + down * down) / reach + 0.42f * PixelPictures.threshold(column, row)
        }
      }
    }

    fun reach(part: Float) {
      val left = 1 - part
      val out = (1 - left * left * left) * 1.5f
      for (cell in turn.indices) if (turn[cell] < out) shown[cell] = all[cell]
      picture.setPixels(shown, 0, columns, 0, 0, columns, rows)
    }
  }
}
