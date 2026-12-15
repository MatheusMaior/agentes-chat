package chat.agentes.homewidgets

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Paint
import android.os.Bundle
import android.util.Base64
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.roundToInt

/** One full RemoteViews update, including the empty state after sign-out or removal (ADR 0307). */
internal fun widgetViews(context: Context, card: JSONObject?, options: Bundle): RemoteViews {
  val views = RemoteViews(context.packageName, R.layout.home_widget)
  val config = context.resources.configuration
  val landscape = config.orientation == Configuration.ORIENTATION_LANDSCAPE
  val width = options.getInt(if (landscape) AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH
    else AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 330).coerceAtLeast(96)
  val height = options.getInt(if (landscape) AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT
    else AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 190).coerceAtLeast(80)
  val scale = config.fontScale
  val compact = width < 264 * scale
  val stamp = card?.optString("stamp").orEmpty()
  val status = card?.optString("status").orEmpty()
  val delta = card?.optJSONObject("delta")
  val chart = card?.optJSONObject("chart")
  val agent = card?.optString("agent").orEmpty()
  val face = card?.optString("face")?.let {
    runCatching {
      val bytes = Base64.decode(it, Base64.DEFAULT)
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }.getOrNull()
  }

  fun visible(id: Int, show: Boolean) = views.setViewVisibility(id, if (show) View.VISIBLE else View.GONE)
  fun text(id: Int, label: String) {
    views.setTextViewText(id, label)
    visible(id, label.isNotEmpty())
  }

  text(R.id.home_widget_title, card?.optString("title") ?: context.getString(R.string.home_widget_brand))
  text(R.id.home_widget_stamp, if (compact) "" else stamp)
  text(R.id.home_widget_small_stamp, if (compact) stamp else "")
  text(R.id.home_widget_status, status)

  // Budget in dp, leaving the date and any failure visible even at large system text sizes.
  var room = height - 16 - 17 * scale
  if (compact && stamp.isNotEmpty()) room -= 4 + 14 * scale
  if (status.isNotEmpty()) room -= 4 + 15 * scale
  val labeled = chart != null && room >= 64 * scale + 24 && canLabelBars(chart, width - 32, scale)
  val value = if (labeled) "" else card?.optString("value").orEmpty()
  text(R.id.home_widget_value, value)
  if (value.isNotEmpty()) room -= 8 + 36 * scale
  val change = if (room >= 4 + 17 * scale) delta?.optString("text").orEmpty() else ""
  // Resolve both text colors in the launcher's theme, including after a switch with the app closed.
  val up = delta?.optBoolean("up") == true
  text(R.id.home_widget_increase, if (up) change else "")
  text(R.id.home_widget_decrease, if (up) "" else change)
  if (change.isNotEmpty()) room -= 4 + 17 * scale

  val lines = card?.optJSONArray("lines")
  val detail = when {
    labeled -> ""
    lines == null -> context.getString(R.string.home_widget_empty)
    else -> (0 until lines.length()).joinToString("\n") { lines.optString(it) }
  }
  val count = ((room - 12) / (17 * scale)).toInt().coerceIn(0, 4)
  val showDetail = detail.isNotEmpty() && count > 0
  // In a two-column tile the avatar and the comparison compete for the same line. Keep the note readable.
  val note = showDetail && value.isNotEmpty()
  val size = if (note && width < 160 * scale) 12f else 13f
  val textWidth = if (note) Paint().apply { textSize = size * scale }.measureText(detail) else 0f
  val withFace = note && face != null && (textWidth <= width - 56 || textWidth > width - 32)
  val noteLines = if (textWidth > width - 32) 2 else 1
  val maxLines = if (note) minOf(noteLines, count) else max(1, count)
  visible(R.id.home_widget_detail, showDetail)
  views.setTextViewTextSize(R.id.home_widget_lines, TypedValue.COMPLEX_UNIT_SP, size)
  views.setInt(R.id.home_widget_lines, "setMaxLines", maxLines)
  text(R.id.home_widget_lines, if (showDetail) detail else "")
  views.setImageViewBitmap(R.id.home_widget_face, if (withFace) face else null)
  visible(R.id.home_widget_face, withFace)
  if (showDetail) room -= 8 + 17 * scale * (if (note) maxLines else minOf(count, lines?.length() ?: count))

  val byline = when {
    labeled -> listOf(chart?.optString("unit").orEmpty(), chart?.optString("note").orEmpty().ifEmpty { agent })
      .filter { it.isNotEmpty() }.joinToString(" · ")
    chart == null && room > 24 + 17 * scale && !withFace -> agent
    else -> ""
  }
  val footer = byline.isNotEmpty() && room >= 40 + 76 * scale
  visible(R.id.home_widget_byline, footer)
  text(R.id.home_widget_agent, if (footer) byline else "")
  views.setImageViewBitmap(R.id.home_widget_agent_face, if (footer) face else null)
  visible(R.id.home_widget_agent_face, footer && face != null)
  if (footer) room -= 24 + 17 * scale

  // The trend runs to the edges of the surface. Other charts follow the text insets.
  val inset = if (chart?.optString("style") == "line") 0 else 16
  val bottom = if (footer) 0 else inset
  fun px(dp: Int) = (dp * context.resources.displayMetrics.density).roundToInt()
  views.setViewPadding(R.id.home_widget_chart, px(inset), 0, px(inset), px(bottom))
  val plotHeight = (room - 8 - bottom).roundToInt()
  // A cached RemoteViews can be inflated under either theme. A single bitmap would leave the day ink on a
  // night surface until the next data refresh. Supply both variants in the same update.
  fun plot(night: Boolean): android.graphics.Bitmap? {
    if (chart == null || plotHeight < 8) return null
    val mode = if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
    val themed = if (config.uiMode and Configuration.UI_MODE_NIGHT_MASK == mode) context else
      context.createConfigurationContext(Configuration(config).apply {
        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or mode
      })
    val accent = card.optString(if (night) "dark" else "light")
    val color = runCatching { Color.parseColor(accent) }.getOrDefault(themed.getColor(R.color.home_widget_ink))
    val shade = runCatching { Color.parseColor(card.optString(if (night) "light" else "dark")) }.getOrDefault(color)
    return drawChart(themed, chart, color, shade, width - 2 * inset, plotHeight, labeled)
  }
  val light = plot(false)
  views.setImageViewBitmap(R.id.home_widget_light_chart, light)
  views.setImageViewBitmap(R.id.home_widget_dark_chart, plot(true))
  views.setContentDescription(R.id.home_widget_chart, chart?.let { barDescription(it) })
  visible(R.id.home_widget_chart, light != null)
  return views
}
