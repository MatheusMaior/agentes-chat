package chat.agentes.pushfaces

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.os.SystemClock
import android.provider.Settings
import android.view.View
import chat.agentes.appperf.Drawing
import java.io.File
import java.nio.ByteBuffer
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * What the app saved of an agent for its rings (`ringNumbers`, src/features/push-faces/ring-frames.ts): the two colors
 * of its sky, and its drawings on a light and on a dark ground, which `Drawing` plays. A call may ring after the app was
 * updated and before it is opened, so what an older one saved is refused, and nothing in the file may stop a ring.
 */
internal class RingArt private constructor(numbers: FloatArray) {
  val top: Int
  val bottom: Int
  private val sets: List<List<FloatArray>>

  init {
    var at = 0
    fun next() = numbers[at++].toInt()
    fun color() = (next() shl 16) or next()
    require(next() == FORMAT)
    top = color()
    bottom = color()
    val count = next()
    require(count == DRAWINGS)
    sets = List(2) {
      List(count) {
        val size = next()
        numbers.copyOfRange(at, at + size).also { at += size }
      }
    }
  }

  fun on(dark: Boolean): List<FloatArray> = sets[if (dark) 1 else 0]

  companion object {
    /** Its drawings, in this order: the head from one side to the other, then the eyes shut at each end and ahead. */
    const val TURNS = 11
    const val AHEAD = TURNS / 2
    private const val DRAWINGS = TURNS + 3

    /** `RING_FORMAT` in src/features/push-faces/plan.ts: raised with it. */
    private const val FORMAT = 3

    fun save(file: File, numbers: FloatArray) {
      val bytes = ByteBuffer.allocate(numbers.size * 4).apply { asFloatBuffer().put(numbers) }
      GZIPOutputStream(file.outputStream()).use { it.write(bytes.array()) }
    }

    fun read(file: File): RingArt? {
      if (!file.isFile) return null
      return runCatching {
        val bytes = ByteBuffer.wrap(GZIPInputStream(file.inputStream()).use { it.readBytes() })
        RingArt(FloatArray(bytes.remaining() / 4).also { bytes.asFloatBuffer().get(it) })
      }.getOrNull()
    }

    /** One of its drawings as a picture; null when it can't be played. */
    fun played(drawing: FloatArray): Bitmap? = runCatching {
      val side = drawing[0].toInt()
      val bitmap = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
      val canvas = Canvas(bitmap)
      canvas.scale(drawing[2], drawing[2])
      Drawing().play(canvas, drawing)
      bitmap
    }.getOrNull()
  }
}

/**
 * The caller's face as the open app's ring draws it (`RingingFace`): an agent that looks around, blinks and breathes,
 * or a picture in a tile's corners (a person's photo or initial, an agent the app has saved no drawings of), and two
 * rings going out from it. It moves by itself while it is on the screen, and rests with animations removed. `picture`
 * is what the first frame shows: an agent's drawing straight ahead.
 */
internal class RingFace(
  context: Context,
  private val agent: List<FloatArray>?,
  private val picture: Bitmap,
  /** It rings: rings go out from it. Answered, it calms down once it finished what it was doing. */
  private val rings: Boolean,
  tone: Int,
) : View(context) {
  private val still =
    Settings.Global.getFloat(context.contentResolver, Settings.Global.TRANSITION_ANIMATION_SCALE, 1f) == 0f
  private val density = resources.displayMetrics.density
  private val drawn = arrayOfNulls<Bitmap>(agent?.size ?: 0)
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = RING_WIDTH * density
    color = tone
  }
  private val box = RectF()
  private val calmFrom = if (rings) Long.MAX_VALUE else (SystemClock.uptimeMillis() / LOOK_MS + 1) * LOOK_MS
  private val ring = Path()

  init {
    // They are there well before the head turns.
    if (agent != null && !still) {
      thread { for (i in agent.indices) if (i != RingArt.AHEAD) drawn[i] = RingArt.played(agent[i]) }
    }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    val side = w.toFloat()
    box.set(0f, 0f, side, side)
    if (agent == null) {
      paint.shader = BitmapShader(picture, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
        setLocalMatrix(Matrix().apply { setScale(side / picture.width, side / picture.height) })
      }
    }
    val inset = line.strokeWidth / 2
    val corner = side * CORNER - inset
    val foot = if (agent != null) side * AGENT_FOOT - inset else corner
    val corners = floatArrayOf(corner, corner, corner, corner, corner, corner, foot, foot)
    ring.rewind()
    ring.addRoundRect(inset, inset, side - inset, side - inset, corners, Path.Direction.CW)
  }

  override fun onDraw(canvas: Canvas) {
    val now = SystemClock.uptimeMillis()
    if (rings && !still) for (late in RINGS_LATE) drawRing(canvas, ((now + RING_MS - late) % RING_MS).toFloat() / RING_MS)
    if (agent != null) drawAgent(canvas, now) else canvas.drawRoundRect(box, width * CORNER, width * CORNER, paint)
    if (!still && (rings || agent != null)) postInvalidateDelayed(if (now < calmFrom) FRAME_MS else restAt(now))
  }

  private fun drawRing(canvas: Canvas, along: Float) {
    val left = 1 - along
    val out = 1 - left * left * left
    val scale = 1 + 0.45f * out
    line.alpha = (0.7f * (1 - out) * 255).roundToInt()
    canvas.save()
    canvas.scale(scale, scale, width / 2f, height / 2f)
    canvas.drawPath(ring, line)
    canvas.restore()
  }

  private fun drawAgent(canvas: Canvas, now: Long) {
    val bitmap = (if (still) null else drawn[poseAt(now % LOOK_MS, looksAt(now))]) ?: picture
    canvas.save()
    if (!still) {
      // It breathes from its feet, as wide and as tall as `pressed` (src/agent/poses.ts) says.
      val calms = ((calmFrom - now).toFloat() / BREATH_MS).coerceIn(0f, 1f)
      val breath = 0.35f * calms * sin((now % BREATH_MS) * 2 * PI / BREATH_MS).toFloat()
      canvas.scale(1 + 0.035f * breath, 1 - 0.045f * breath, width / 2f, height.toFloat())
    }
    canvas.drawBitmap(bitmap, null, box, paint)
    canvas.restore()
  }

  /** In a call it looks around one time in three, and only blinks in the others. */
  private fun looksAt(now: Long) = now < calmFrom || now / LOOK_MS % CALM_TURNS == 0L

  /** How long the face stays as it is: a frame while the head turns, else until it turns or its eyes move. */
  private fun restAt(now: Long): Long {
    val ms = now % LOOK_MS
    val turns = if (looksAt(now)) LOOKS.toList().zipWithNext().filter { (a, b) -> a.second != b.second } else emptyList()
    if (turns.any { (a, b) -> ms in a.first until b.first }) return FRAME_MS
    val next = turns.map { (a, _) -> a.first } + BLINKS.flatMap { listOf(it, it + BLINK_MS) } + LOOK_MS.toInt()
    return next.filter { it > ms }.min() - ms
  }

  companion object {
    /** Of the side: a tile's corners, and the small one an agent's body stands on. */
    private const val CORNER = 0.3f
    private const val AGENT_FOOT = 0.09f

    private const val RING_WIDTH = 2
    private const val RING_MS = 2_000L
    private val RINGS_LATE = longArrayOf(0, 600)

    /** Some 30 steps a second, as the app's auras: nothing here is fast enough to show more. */
    private const val FRAME_MS = 30L
    private const val BREATH_MS = 3_000L

    /** Where the head is at each moment, over and over: it rests between two alike and turns between two others. */
    private val LOOKS = arrayOf(
      0 to RingArt.AHEAD, 1_800 to RingArt.AHEAD,
      2_300 to 0, 4_200 to 0,
      5_000 to RingArt.TURNS - 1, 7_000 to RingArt.TURNS - 1,
      7_500 to RingArt.AHEAD, 9_600 to RingArt.AHEAD,
    )
    private val LOOK_MS = LOOKS.last().first.toLong()
    private val BLINKS = intArrayOf(900, 3_400, 6_100, 8_600)
    private const val BLINK_MS = 120
    private const val CALM_TURNS = 3

    private fun poseAt(ms: Long, looks: Boolean): Int {
      val to = LOOKS.indexOfFirst { it.first > ms }
      val (start, from) = LOOKS[to - 1]
      val (end, next) = LOOKS[to]
      val part = (ms - start).toFloat() / (end - start)
      val turn = if (looks) from + ((next - from) * part * part * (3 - 2 * part)).roundToInt() else RingArt.AHEAD
      return if (BLINKS.any { ms - it in 0 until BLINK_MS }) RingArt.TURNS + turn / RingArt.AHEAD else turn
    }
  }
}
