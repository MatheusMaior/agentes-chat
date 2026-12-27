package chat.agentes.pushfaces

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.text.Layout
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.graphics.ColorUtils
import androidx.core.widget.TextViewCompat
import chat.agentes.appperf.PixelPictures
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/** The app's own colors on a sheet, where its ring screen stands (`sheetColors`, src/ui/palette.ts). */
internal class RingColors(val night: Boolean) {
  val ground = if (night) 0xFF18181B.toInt() else 0xFFF2F2F7.toInt()
  val ink = if (night) 0xFFF1F1F3.toInt() else 0xFF0D0D0F.toInt()
  val muted = if (night) 0xFF9D9DA4.toInt() else 0xFF64646B.toInt()
  val danger = if (night) 0xFFF08A80.toInt() else 0xFFB42A20.toInt()

  /** The rings going out from the face (`RingPage`). */
  val ring = if (night) ink else muted

  /** A mark on `ink` or on `danger`. */
  val mark = if (night) 0xFF18181B.toInt() else 0xFFFFFFFF.toInt()
}

/**
 * The open app's ring screen (`RingPage`, src/features/calls/RingPage.tsx) in Android's own views, the same place at the
 * same sizes: the caller in their sky, who they are, why an agent calls, Decline and Answer. A change there is made here
 * too.
 *
 * `answered`, it is the ground of the call over the lock screen: the same face and name where they were, with the rest
 * of the ring out of sight but keeping its room, for the app's code to draw the call's own under the name (`onWords`).
 * That code takes a moment to start in a closed app: until it draws (`drawnOver`), Connecting and Leave (`decline`) are
 * here, where its own come.
 */
internal class RingScene(
  context: Context,
  from: Sender,
  reason: String?,
  private val colors: RingColors,
  private val answered: Boolean,
  private val decline: () -> Unit = {},
  private val answer: () -> Unit = {},
) : FrameLayout(context) {
  /** Told where the words under the name start, from the top, in pixels. */
  var onWords: ((Int) -> Unit)? = null

  private val sky: RingSky
  private val face: RingFace
  private val name: TextView
  private val why: TextView?
  private val line: TextView?
  private val who: LinearLayout
  private val scroll = ScrollView(context)
  private val foot = LinearLayout(context)
  private val connecting = if (answered) CallRings.word(context, "connecting")?.let { words(it, colors.muted) } else null
  private var tight = false

  init {
    val saved = Faces.art(context, from)
    val ahead = saved?.let { RingArt.played(it.on(colors.night)[RingArt.AHEAD]) }
    // Drawings that can't be played are as none saved: the still picture, in the app's own sky.
    val art = if (ahead == null) null else saved
    sky = RingSky(context, colors.ground, art?.top ?: SKY_TOP, art?.bottom ?: SKY_BOTTOM)
    face = RingFace(
      context,
      art?.on(colors.night),
      ahead ?: Faces.square(context, from, colors.night),
      rings = !answered,
      colors.ring,
    )
    name = words(from.name, colors.ink).apply { typeface = Typeface.DEFAULT_BOLD }
    why = reason?.let { words(it, colors.ink) }?.apply {
      maxLines = 3
      ellipsize = TextUtils.TruncateAt.END
    }
    // With its reason, where it is only when there is more than one place (`Ring` in CallScreen.tsx).
    line = if (why != null && from.workspace == null) null else words(CallRings.lineOf(context, from), colors.muted)
    who = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      clipChildren = false
      clipToPadding = false
      setPadding(dp(24), dp(24), dp(24), dp(24))
      addView(face, LinearLayout.LayoutParams(0, 0).apply { setMargins(0, dp(16), 0, dp(32)) })
      addView(name)
      for (words in listOfNotNull(why, line)) addView(hidden(words), room(top = 16))
    }
    fit()
    foot.apply {
      setPadding(0, 0, 0, dp(32))
      if (answered) {
        val leave = CallRings.word(context, "leave")
          ?: context.getString(androidx.core.R.string.call_notification_hang_up_action)
        addView(View(context), LinearLayout.LayoutParams(0, 0, 2f))
        val end = button(leave, R.drawable.ring_call_end, colors.danger, decline)
        return@apply addView(end, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
      }
      val refuse = CallRings.word(context, "decline")
        ?: context.getString(androidx.core.R.string.call_notification_decline_action)
      val accept = CallRings.word(context, "answer")
        ?: context.getString(androidx.core.R.string.call_notification_answer_action)
      for (half in listOf(
        button(refuse, R.drawable.ring_call_end, colors.danger, decline),
        button(accept, R.drawable.ring_call, colors.ink, answer),
      )) addView(half, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    }
    val page = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      scroll.apply {
        isFillViewport = true
        isVerticalScrollBarEnabled = false
        // In focus, on a phone with keys, Android would shade all of it.
        isFocusable = false
        clipToPadding = false
        clipChildren = false
        addView(who, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
      }
      addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
      val wide = min(resources.displayMetrics.widthPixels, dp(BUTTONS_WIDE))
      addView(foot, LinearLayout.LayoutParams(wide, WRAP_CONTENT).apply { gravity = Gravity.CENTER_HORIZONTAL })
      setOnApplyWindowInsetsListener { view, insets ->
        val bars = barsOf(insets)
        view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
        insets
      }
    }
    addView(sky, LayoutParams(MATCH_PARENT, MATCH_PARENT))
    addView(page, LayoutParams(MATCH_PARENT, MATCH_PARENT))
    connecting?.let {
      it.sized(16, 24, Float.MAX_VALUE)
      addView(it, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }
  }

  /** The app's code draws the call from here on. */
  fun drawnOver() {
    foot.visibility = INVISIBLE
    connecting?.visibility = INVISIBLE
  }

  /**
   * As large as in the app, or smaller where the words would not all show over the buttons (a long name in the largest
   * text on a small phone): a ring is read at a glance, not scrolled.
   */
  private fun fit() {
    val side = dp(if (tight || resources.configuration.screenHeightDp < SHORT_PHONE) FACE * 6 / 10 else FACE)
    face.layoutParams = face.layoutParams.apply {
      width = side
      height = side
    }
    name.sized(28, 36, if (tight) 1f else CHROME_MAX_SCALE)
    why?.sized(16, 24, CHROME_MAX_SCALE)
    line?.sized(16, 24, if (tight || why != null) CHROME_MAX_SCALE else Float.MAX_VALUE)
  }

  override fun onMeasure(width: Int, height: Int) {
    super.onMeasure(width, height)
    if (tight || who.measuredHeight <= scroll.measuredHeight) return
    tight = true
    fit()
    super.onMeasure(width, height)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    sky.shineAt(topOf(face) + face.height / 2)
    val words = topOf(why ?: line ?: return)
    connecting?.translationY = words.toFloat()
    onWords?.invoke(words)
  }

  private fun topOf(view: View) = Rect().also { offsetDescendantRectToMyCoords(view, it) }.top

  private fun hidden(view: View) = view.apply { if (answered) visibility = View.INVISIBLE }

  private fun room(top: Int) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(top) }

  /** Whole, however long, in the app's font, which on Android is the system's. */
  private fun words(text: String, color: Int) =
    TextView(context).apply {
      this.text = text
      setTextColor(color)
      gravity = Gravity.CENTER
      includeFontPadding = false
      breakStrategy = Layout.BREAK_STRATEGY_SIMPLE
    }

  /** A size and its line on the app's scale (`src/ui/type-scale.ts`), growing with the person's text so many times at most. */
  private fun TextView.sized(size: Int, line: Int, grows: Float) {
    val metrics = resources.displayMetrics
    val px = min(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, size.toFloat(), metrics), size * grows * metrics.density)
    setTextSize(TypedValue.COMPLEX_UNIT_PX, px)
    val tall = (px * line / size).roundToInt()
    TextViewCompat.setLineHeight(this, tall)
    // Android puts what a line has over its font under it, and none under the last: the app halves it above and under.
    val over = (tall - paint.fontMetricsInt.run { descent - ascent }).coerceAtLeast(0)
    setPadding(0, over / 2, 0, over - over / 2)
  }

  /** The app's round control (`RoundControl`, src/features/calls/parts.tsx), pressed from 8 dp around it too. */
  private fun button(label: String, icon: Int, fill: Int, press: () -> Unit) =
    LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      val round = ImageButton(context).apply {
        contentDescription = label
        setImageResource(icon)
        imageTintList = ColorStateList.valueOf(colors.mark)
        scaleType = ImageView.ScaleType.FIT_CENTER
        val circle = GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(fill)
        }
        val pressed = ColorStateList.valueOf(ColorUtils.setAlphaComponent(colors.mark, 0x33))
        background = InsetDrawable(RippleDrawable(pressed, circle, null), dp(8))
        // After it: a background brings its own padding.
        setPadding(dp(24), dp(24), dp(24), dp(24))
        setOnClickListener { press() }
      }
      addView(round, LinearLayout.LayoutParams(dp(72), dp(72)))
      val under = words(label, colors.muted).apply {
        sized(12, 16, CHROME_MAX_SCALE)
        letterSpacing = 0.1f / 12
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      }
      // 4 under the circle, whose room to press ends 8 lower.
      addView(under, room(top = -4))
    }

  /** The room the bars and the camera's cutout take. */
  @Suppress("DEPRECATION")
  private fun barsOf(insets: WindowInsets): Rect =
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      with(insets) { Rect(systemWindowInsetLeft, systemWindowInsetTop, systemWindowInsetRight, systemWindowInsetBottom) }
    } else {
      with(insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())) { Rect(left, top, right, bottom) }
    }

  private fun dp(n: Int) = (n * resources.displayMetrics.density).roundToInt()

  private companion object {
    /** `RING_FACE` and `SHORT_PHONE` of the app's ring screen, and its `CHROME_MAX_SCALE`. */
    const val FACE = 120
    const val SHORT_PHONE = 700
    const val CHROME_MAX_SCALE = 1.3f

    /** `BUTTONS_WIDE` there: the buttons of a wide screen stay together. */
    const val BUTTONS_WIDE = 420

    /** The app's own sky (`sky` in the agents' engine): a person's, and an agent's with nothing saved of it yet. */
    const val SKY_TOP = 0xFF8CC3FF.toInt()
    const val SKY_BOTTOM = 0xFF0063D1.toInt()
  }
}

/**
 * The sky the caller stands in, as the app's shader draws it (`CallerSky`: `teamField` and `fromSurface`, src/sky/math.ts),
 * still, at a moment its stars are not alike: a glow around them and the stars above, in cells of 4 dp, each one of
 * seven tones by the app's dither.
 */
private class RingSky(context: Context, ground: Int, top: Int, bottom: Int) : View(context) {
  private val tones = intArrayOf(
    ground,
    ColorUtils.blendARGB(ground, top, 0.14f * DEPTH),
    ColorUtils.blendARGB(ground, top, 0.3f * DEPTH),
    ColorUtils.blendARGB(ground, top, 0.5f * DEPTH),
    // Not the app's first deep tone, as in its own `CallerSky`.
    ColorUtils.blendARGB(ground, top, 0.5f * DEPTH),
    ColorUtils.blendARGB(top, bottom, 0.5f),
    ColorUtils.blendARGB(top, Color.WHITE, 0.5f),
  )
  /** Its cells keep their edges, as large as they are drawn. */
  private val square = Paint().apply { isFilterBitmap = false }
  private var middle = -1
  private var picture: Bitmap? = null
  private val box = Rect()

  /** The glow's middle, in pixels from the top. */
  fun shineAt(y: Int) {
    val kept = picture
    val cell = CELL * resources.displayMetrics.density
    val columns = ceil(width / cell).toInt()
    val rows = ceil(height / cell).toInt()
    if (columns < 2 || rows < 2 || (y == middle && kept?.width == columns && kept.height == rows)) return
    middle = y
    picture = drawn(columns, rows, y.toDouble() / height, height / resources.displayMetrics.density / 380.0)
    invalidate()
  }

  private fun drawn(columns: Int, rows: Int, glow: Double, tall: Double): Bitmap {
    // The glow is a share across times a share down, so no cell works out its own.
    val across = DoubleArray(columns) { x ->
      val u = x.toDouble() / columns
      val dx = (u - 0.5) * 1.5
      0.62 * exp(-dx * dx / 0.26) * (1 + 0.06 * sin(MOMENT * 0.6 + u * 5))
    }
    val cells = IntArray(columns * rows)
    val last = tones.size - 1
    for (y in 0 until rows) {
      val v = y.toDouble() / rows
      val dy = (v - glow) * tall * 1.8
      val down = exp(-dy * dy / 0.26)
      for (x in 0 until columns) {
        var deep = across[x] * down
        if (deep < 0.12 && v < glow - 0.2) star(x, y)?.let { deep = it }
        val step = deep.coerceIn(0.0, 1.0) * last
        val low = step.toInt()
        cells[y * columns + x] = tones[if (step - low > PixelPictures.threshold(x, y)) low + 1 else low]
      }
    }
    return Bitmap.createBitmap(cells, columns, rows, Bitmap.Config.ARGB_8888)
  }

  private fun star(x: Int, y: Int): Double? {
    val noise = sin(x * 127.1 + y * 311.7) * 43758.5453
    val part = noise - floor(noise)
    return if (part > 0.988) 0.45 + 0.4 * sin(MOMENT * 1.6 + part * 90) else null
  }

  override fun onDraw(canvas: Canvas) {
    val bitmap = picture ?: return canvas.drawColor(tones[0])
    val cell = CELL * resources.displayMetrics.density
    box.set(0, 0, (bitmap.width * cell).roundToInt(), (bitmap.height * cell).roundToInt())
    canvas.drawBitmap(bitmap, null, box, square)
  }

  private companion object {
    const val CELL = 4
    const val DEPTH = 0.9f

    /** In seconds of the shader's clock. */
    const val MOMENT = 1.4
  }
}
