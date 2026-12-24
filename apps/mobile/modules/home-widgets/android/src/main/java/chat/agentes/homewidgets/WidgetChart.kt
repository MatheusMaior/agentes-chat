package chat.agentes.homewidgets

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** Keep a category and its reading together. If they cannot fit, the native headline shows the key reading. */
internal fun canLabelBars(chart: JSONObject, width: Int, scale: Float): Boolean {
  val readings = chart.optJSONArray("readings") ?: return false
  val n = readings.length()
  if (n == 0 || chart.optJSONArray("labels")?.length() != n || chart.optJSONArray("points")?.length() != n) return false
  val column = width.toFloat() / n
  if (column < 26 * scale) return false
  val paint = readingPaint(scale)
  return (0 until n).all { paint.measureText(readings.optString(it)) <= column - 2 }
}

internal fun barDescription(chart: JSONObject): String? {
  val labels = chart.optJSONArray("labels") ?: return null
  val readings = chart.optJSONArray("readings") ?: return null
  return (0 until labels.length()).joinToString(", ") { "${labels.optString(it)} ${readings.optString(it)}" }
}

private fun readingPaint(scale: Float) = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
  textSize = 12 * scale
  textAlign = Paint.Align.CENTER
  typeface = Typeface.create("sans-serif", Typeface.BOLD)
}

/** Use the dashboard's two-tone fill. Draw in logical dp, at a bounded resolution for the launcher's bitmap budget. */
private fun tint(color: Int): Paint {
  val tile = Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888)
  val canvas = Canvas(tile)
  val paint = Paint().apply { this.color = color }
  paint.alpha = 48
  canvas.drawPaint(paint)
  paint.alpha = 136
  canvas.drawRect(0f, 0f, 1f, 1f, paint)
  canvas.drawRect(2f, 2f, 3f, 3f, paint)
  return Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = BitmapShader(tile, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT) }
}

/** `tones`: a look's ground, ink and muted words in place of the surface's (ADR 0324 §7). */
internal fun drawChart(
  context: Context, chart: JSONObject, color: Int, shade: Int, width: Int, height: Int, labeled: Boolean,
  tones: Tones? = null,
): Bitmap? {
  val points = chart.optJSONArray("points") ?: return null
  val n = points.length()
  if (n == 0) return null
  fun at(i: Int) = points.optDouble(i, 0.0).toFloat().coerceIn(0f, 1f)
  val w = width.toFloat()
  val h = height.toFloat()
  // Keep both variants together below one screen of pixels, including on low-density launchers.
  val screen = context.resources.displayMetrics
  val resolution = min(2f, sqrt(screen.widthPixels * screen.heightPixels * .48f / (w * h)))
  val bitmap = Bitmap.createBitmap(
    (w * resolution).roundToInt().coerceIn(1, 800), (h * resolution).roundToInt().coerceIn(1, 360),
    Bitmap.Config.ARGB_8888
  )
  val canvas = Canvas(bitmap)
  canvas.scale(bitmap.width / w, bitmap.height / h)
  val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color }
  when (chart.optString("style")) {
    "line" -> {
      // Some launchers draw the bitmap outside the RemoteViews outline. Match the surface's bottom corners.
      val radius = context.resources.getDimension(R.dimen.home_widget_radius) / context.resources.displayMetrics.density
      canvas.clipPath(Path().apply {
        addRoundRect(0f, -2 * radius, w, h, radius, radius, Path.Direction.CW)
      })
      val path = Path()
      val controls = chart.optJSONArray("controls")
      val step = (w - 8) / max(1, n - 1)
      val range = min((h - 6) * .56f, max(32f, w * .11f))
      fun y(p: Float) = (h - range) * .32f + (1 - p) * range
      path.moveTo(0f, y(at(0)))
      for (i in 1 until n) {
        val x = step * i
        if (controls != null && controls.length() == 2 * (n - 1)) {
          val c1 = controls.optDouble(2 * i - 2).toFloat()
          val c2 = controls.optDouble(2 * i - 1).toFloat()
          path.cubicTo(x - step * 2 / 3, y(c1), x - step / 3, y(c2), x, y(at(i)))
        } else path.lineTo(x, y(at(i)))
      }
      val last = y(at(n - 1))
      val area = Path(path).apply {
        lineTo(w, last)
        lineTo(w, h)
        lineTo(0f, h)
        close()
      }
      canvas.drawPath(area, tint(shade))
      ink.style = Paint.Style.STROKE
      ink.strokeWidth = 1.7f
      ink.strokeJoin = Paint.Join.ROUND
      canvas.drawPath(path, ink)
      ink.style = Paint.Style.FILL
      ink.color = tones?.ground ?: context.getColor(R.color.home_widget_surface)
      canvas.drawRect(w - 13, last - 5, w - 3, last + 5, ink)
      ink.color = color
      canvas.drawRect(w - 11.5f, last - 3.5f, w - 4.5f, last + 3.5f, ink)
    }
    "bars" -> {
      val step = w / n
      val zero = chart.optDouble("zero", 0.0).toFloat()
      val scale = context.resources.configuration.fontScale
      val text = readingPaint(scale)
      val labels = chart.optJSONArray("labels")
      val readings = chart.optJSONArray("readings")
      val dark = tones?.ink ?: context.getColor(R.color.home_widget_ink)
      val muted = tones?.muted ?: context.getColor(R.color.home_widget_muted)
      val focus = chart.optInt("focus", -1)
      val head = if (labeled) 18 * scale else 1f
      val foot = if (labeled) (if (zero > 0) 36 else 20) * scale else 1f
      val range = max(1f, h - head - foot)
      val baseline = head + (1 - zero) * range
      val fill = tint(shade)
      ink.style = Paint.Style.STROKE
      ink.strokeWidth = 1f
      for (i in 0 until n) {
        val x = step * (i + .5f)
        val y = head + (1 - at(i)) * range
        val half = min(26f, step * .33f)
        val radius = min(3f, abs(y - baseline) / 2)
        if (at(i) != zero) {
          val bar = Path().apply {
            val edge = if (y < baseline) y + radius else y - radius
            moveTo(x - half, baseline)
            lineTo(x - half, edge)
            quadTo(x - half, y, x - half + radius, y)
            lineTo(x + half - radius, y)
            quadTo(x + half, y, x + half, edge)
            lineTo(x + half, baseline)
            close()
          }
          if (i == focus) {
            ink.style = Paint.Style.FILL
            canvas.drawPath(bar, ink)
            ink.style = Paint.Style.STROKE
          } else canvas.drawPath(bar, fill)
          canvas.drawPath(bar, ink)
        }
        if (labeled) {
          text.typeface = Typeface.DEFAULT_BOLD
          text.color = if (i == focus) color else dark
          val numberY = if (y > baseline) y + 14 * scale else y - 5 * scale
          canvas.drawText(readings?.optString(i).orEmpty(), x, numberY, text)
          text.typeface = Typeface.DEFAULT
          text.color = if (i == focus) color else muted
          val label = TextUtils.ellipsize(labels?.optString(i).orEmpty(), text, step - 2, TextUtils.TruncateAt.END)
          canvas.drawText(label.toString(), x, h - 3 * scale, text)
        }
      }
      ink.color = muted
      ink.alpha = 46
      ink.strokeWidth = .6f
      canvas.drawLine(0f, baseline, w, baseline, ink)
    }
    else -> {
      val radius = min(h / 2, 5f)
      val top = h / 2 - radius
      val bottom = h / 2 + radius
      ink.alpha = 32
      canvas.drawRoundRect(0f, top, w, bottom, radius, radius, ink)
      var x = 0f
      for (i in 0 until n) {
        ink.alpha = max(64, 255 - i * 50)
        val end = x + at(i) * w
        canvas.drawRoundRect(x, top, end, bottom, radius, radius, ink)
        x = end
      }
    }
  }
  return bitmap
}
