package chat.agentes.appperf

import android.content.Context
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.SweepGradient
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The one clock of every aura that moves (`AuraView`), in steps of about 30 a second: it runs only while one is on the
 * screen, stops while the agents at work hold still (`hold`: a screen sliding in, the app away), and carries on from
 * where it was. Main thread only, but for `hold` and `running`.
 */
internal object AuraClock : Choreographer.FrameCallback {
  /** Under two frames of a 60 Hz screen, so a step lands on the second. */
  private const val WAIT_MS = 30L

  /** A late frame moves the light on by this much at most: a hitch never jumps it. */
  private const val MAX_STEP_MS = 100L

  private val main = Handler(Looper.getMainLooper())
  private val moving = LinkedHashSet<AuraView>()
  private var held = false
  private var last = 0L

  @Volatile
  var running = false
    private set

  /** How long the light has been going, in ms. */
  var light = 0.0
    private set

  fun add(view: AuraView) {
    if (moving.add(view)) start()
  }

  fun remove(view: AuraView) {
    moving.remove(view)
  }

  /** From any thread. */
  fun hold(still: Boolean) {
    main.post {
      held = still
      if (!still) start()
    }
  }

  private fun start() {
    if (running || held || moving.isEmpty()) return
    running = true
    last = 0L
    Choreographer.getInstance().postFrameCallback(this)
  }

  override fun doFrame(frameTimeNanos: Long) {
    val now = frameTimeNanos / 1_000_000
    if (held || moving.isEmpty()) {
      running = false
      LiveFaces.showChanged()
      return
    }
    if (last != 0L) light += min(now - last, MAX_STEP_MS)
    last = now
    for (view in moving) view.invalidate()
    LiveFaces.showChanged()
    Choreographer.getInstance().postFrameCallbackDelayed(this, WAIT_MS)
  }
}

/** One aura, from the numbers `auraNumbers` (`src/agent/aura-layout.ts`) writes in this order. */
internal class Aura(numbers: List<Double>) {
  private val outer: RectF
  private val outerRadii: FloatArray
  private val inner: RectF
  private val innerRadii: FloatArray
  private val x: Float
  private val y: Float
  private val phase: Double
  private val lap: Double
  private val low: Double
  private val high: Double
  private val glowAlpha: Double
  private val steadyAlpha: Double
  private val line = Paint(Paint.ANTI_ALIAS_FLAG)
  private val light = Paint(Paint.ANTI_ALIAS_FLAG)
  private val sweep: SweepGradient
  private val turn = Matrix()

  /** Before Android 10, which draws a ring by itself. */
  private val ring: Path?

  init {
    val n = numbers.iterator()
    fun number() = n.next().toFloat()
    fun edge(): RectF {
      val left = number()
      val top = number()
      return RectF(left, top, left + number(), top + number())
    }
    fun corners(): FloatArray {
      val all = FloatArray(8)
      for (corner in 0 until 4) {
        val radius = number()
        all[corner * 2] = radius
        all[corner * 2 + 1] = radius
      }
      return all
    }
    outer = edge()
    outerRadii = corners()
    inner = edge()
    innerRadii = corners()
    x = number()
    y = number()
    phase = n.next()
    lap = n.next()
    low = n.next()
    high = n.next()
    line.color = n.next().toLong().toInt()
    glowAlpha = n.next()
    steadyAlpha = n.next()
    val stops = n.next().toInt()
    val at = FloatArray(stops)
    val colors = IntArray(stops)
    for (i in 0 until stops) {
      at[i] = number()
      colors[i] = n.next().toLong().toInt()
    }
    sweep = SweepGradient(x, y, colors, at)
    ring =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) null
      else
        Path().apply {
          fillType = Path.FillType.EVEN_ODD
          addRoundRect(outer, outerRadii, Path.Direction.CW)
          addRoundRect(inner, innerRadii, Path.Direction.CW)
        }
  }

  /** The line, then the light on it, turned round the middle; `steady`, the line alone and stronger. */
  fun draw(canvas: Canvas, ms: Double, steady: Boolean) {
    if (steady) {
      line.alpha = alpha(steadyAlpha)
      drawRing(canvas, line)
      return
    }
    val lapped = ((ms / 1000 + phase) / lap) % 1
    val breath = low + (high - low) * (0.5 - 0.5 * cos(lapped * 2 * PI))
    line.alpha = alpha(glowAlpha * breath)
    drawRing(canvas, line)
    turn.setRotate((lapped * 360).toFloat(), x, y)
    sweep.setLocalMatrix(turn)
    light.shader = sweep
    light.alpha = alpha(breath)
    drawRing(canvas, light)
  }

  private fun drawRing(canvas: Canvas, paint: Paint) {
    if (ring != null) canvas.drawPath(ring, paint)
    else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
      canvas.drawDoubleRoundRect(outer, outerRadii, inner, innerRadii, paint)
  }

  private fun alpha(share: Double) = (share * 255).roundToInt().coerceIn(0, 255)
}

/**
 * The auras of who works on one picture (`AuraFace`, `BlockAuras`), drawn inside the window's own pass and moved by the
 * clock all of them share. Not `moving`, they rest where they were; `steady` (Reduce Motion), the line alone.
 */
class AuraView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var auras = emptyList<Aura>()
  private var points = 1f
  private var moving = false
  private var steady = false

  init {
    setWillNotDraw(false)
    isClickable = false
    isFocusable = false
  }

  fun setAuras(all: List<List<Double>>) {
    auras = all.map(::Aura)
    invalidate()
  }

  fun setPixels(perPoint: Float) {
    points = perPoint
    invalidate()
  }

  fun setMoving(next: Boolean) {
    moving = next
    follow()
  }

  fun setSteady(next: Boolean) {
    steady = next
    invalidate()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    follow()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    AuraClock.remove(this)
  }

  private fun follow() {
    if (moving && isAttachedToWindow) AuraClock.add(this) else AuraClock.remove(this)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val before = canvas.save()
    canvas.scale(points, points)
    for (aura in auras) aura.draw(canvas, AuraClock.light, steady)
    canvas.restoreToCount(before)
  }
}
