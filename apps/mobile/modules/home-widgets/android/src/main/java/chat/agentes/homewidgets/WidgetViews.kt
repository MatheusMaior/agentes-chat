package chat.agentes.homewidgets

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.style.AlignmentSpan
import android.text.style.TypefaceSpan
import android.util.Base64
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.roundToInt

/** Through 99:59:59 the system's elapsed-time clock fits in the same eight characters as the last day. */
internal const val CLOCK_WINDOW_MS = (100 * 3_600L - 1) * 1_000

/** A ground's colours in one theme (ADR 0324 §7), as the app wrote them for the card (features/home-widgets/card.ts). */
internal class Tones(
  val ground: Int,
  val ink: Int,
  val muted: Int,
  val accent: Int,
  val go: Int,
  val goInk: Int,
  val line: Int,
  val good: Int,
  val bad: Int,
) {
  companion object {
    fun of(json: JSONObject?): Tones? = json?.let { t ->
      runCatching {
        fun c(name: String) = Color.parseColor(t.getString(name))
        Tones(c("ground"), c("ink"), c("muted"), c("accent"), c("go"), c("goInk"), c("line"), c("good"), c("bad"))
      }.getOrNull()
    }
  }
}

/** A widget's look (ADR 0324 §7): its ground's colours in each theme, the voice of its reading and its texture. */
internal class Look(val voice: String, val dots: Boolean, val light: Tones, val dark: Tones) {
  fun tones(night: Boolean) = if (night) dark else light

  companion object {
    fun of(card: JSONObject?): Look? {
      val look = card?.optJSONObject("look") ?: return null
      val light = Tones.of(look.optJSONObject("light")) ?: return null
      val dark = Tones.of(look.optJSONObject("dark")) ?: return null
      return Look(look.optString("voice"), look.optString("texture") == "dots", light, dark)
    }
  }
}

/** When a custom widget's countdown comes (ADR 0324 §7), as the app writes it: `toISOString()`. */
internal fun countdownAt(card: JSONObject?): Long? {
  val to = card?.optJSONObject("countdown")?.optString("to").orEmpty()
  if (to.isEmpty()) return null
  val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
  return runCatching { format.parse(to)?.time }.getOrNull()
}

private class ScoreFit(val fontPx: Float, val gutterPx: Int)

/** Fit all numbers at the same size. Large labels can use the space beside a square on a wide launcher. */
private fun fitScores(context: Context, scores: JSONArray, sidePx: Int, slotPx: Int, family: String?): ScoreFit? {
  val res = context.resources
  val label = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    textSize = res.getDimensionPixelSize(R.dimen.home_widget_stat_text).toFloat()
  }
  val inset = res.getDimensionPixelSize(R.dimen.home_widget_stat_inset)
  val number = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    typeface = Typeface.create(family ?: "sans-serif", Typeface.BOLD)
    textSize = sidePx * 0.54f
  }
  var widest = 0f
  var gutter = 0
  for (i in 0 until scores.length()) {
    val cell = scores.optJSONObject(i) ?: return null
    // Leave an inset at both ends so the launcher's rounding and letter spacing never eat the last letter.
    val width = ceil(label.measureText(cell.optString("label"))).toInt() + 2 * inset
    if (width > slotPx) return null
    gutter = max(gutter, (width - sidePx) / 2)
    val value = cell.optString("value")
    if (value.isBlank()) return null
    widest = max(widest, number.measureText(value))
  }
  val minimum = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 18f, res.displayMetrics)
  val fontPx = number.textSize * minOf(1f, sidePx * 0.84f / max(1f, widest))
  return if (fontPx < minimum) null else ScoreFit(fontPx, gutter)
}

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
  fun px(dp: Int) = (dp * context.resources.displayMetrics.density).roundToInt()
  fun image(png: String?): Bitmap? {
    if (png.isNullOrEmpty()) return null
    return runCatching {
      val bytes = Base64.decode(png, Base64.DEFAULT)
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }.getOrNull()
  }
  val face = image(card?.optString("face"))

  fun visible(id: Int, show: Boolean) = views.setViewVisibility(id, if (show) View.VISIBLE else View.GONE)
  fun text(id: Int, label: CharSequence) {
    views.setTextViewText(id, label)
    visible(id, label.isNotEmpty())
  }

  // A look (ADR 0324 §7) paints each theme's colour where the launcher picks it as it draws (Android 12 and later).
  // Before, one theme: the one now, on its ground and in its charts alike, until the next update.
  val look = Look.of(card)
  val nightNow = config.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
  val perTheme = Build.VERSION.SDK_INT >= 31
  fun paint(id: Int, method: String, target: RemoteViews = views, pick: (Tones) -> Int) {
    val shown = look ?: return
    if (perTheme) target.setColorInt(id, method, pick(shown.light), pick(shown.dark))
    else target.setInt(id, method, pick(shown.tones(nightNow)))
  }
  if (look != null) {
    if (perTheme) {
      // Its ground in place of the surface, the system's corners kept for the clip.
      views.setColorInt(android.R.id.background, "setBackgroundColor", look.light.ground, look.dark.ground)
      views.setViewOutlinePreferredRadiusDimen(android.R.id.background, R.dimen.home_widget_radius)
    } else {
      // Older hosts draw the rounded shape under the artwork.
      visible(R.id.home_widget_ground, true)
      paint(R.id.home_widget_ground, "setColorFilter") { it.ground }
    }
    // The launcher resolves the texture's two palettes on Android 12 and later.
    val dots = look.dots && perTheme
    visible(R.id.home_widget_dots, dots)
    visible(R.id.home_widget_fade, dots)
    if (dots) {
      paint(R.id.home_widget_dots, "setColorFilter") { it.line }
      paint(R.id.home_widget_fade, "setColorFilter") { it.ground }
    }
    for (id in intArrayOf(R.id.home_widget_title, R.id.home_widget_stamp, R.id.home_widget_small_stamp, R.id.home_widget_lines)) {
      paint(id, "setTextColor") { it.muted }
    }
    for (id in intArrayOf(R.id.home_widget_value, R.id.home_widget_clock, R.id.home_widget_mono_clock)) {
      paint(id, "setTextColor") { it.accent }
    }
    paint(R.id.home_widget_status, "setTextColor") { it.ink }
    paint(R.id.home_widget_agent, "setTextColor") { it.ink }
    paint(R.id.home_widget_increase, "setTextColor") { it.good }
    paint(R.id.home_widget_decrease, "setTextColor") { it.bad }
  }
  // A narrow or short widget keeps the small speaker beside the note. Reserve the right-hand column only
  // when the actual portrait, text and primary action fit. A re-applied RemoteViews must clear every old image.
  val layout = card?.optString("layout").orEmpty().takeIf { look != null && status.isEmpty() && chart == null }
  val said = card?.optString("note").orEmpty()
  val portrait = if (layout == "agent" && width >= 136 + 160 * scale && height >= 128 + 56 * scale)
    image(card?.optString("portrait")) else null
  val reserve = if (portrait == null) 0 else 124
  visible(R.id.home_widget_portrait_column, portrait != null)
  views.setImageViewBitmap(R.id.home_widget_portrait, portrait)
  views.setContentDescription(R.id.home_widget_portrait, if (portrait != null) agent else null)
  visible(R.id.home_widget_quote, portrait != null && said.isNotEmpty())
  text(R.id.home_widget_quote_text, if (portrait != null) said else "")
  if (portrait != null) {
    // The title spans both columns. Keep the quote below it even in a shallow launcher slot.
    val quoteLines = ((height - 16 - 17 * scale - 88 - 20 - 16) / (16 * scale)).toInt().coerceIn(1, 3)
    views.setInt(R.id.home_widget_quote_text, "setMaxLines", quoteLines)
    paint(R.id.home_widget_quote_plate, "setColorFilter") { it.ink }
    paint(R.id.home_widget_quote_tail, "setColorFilter") { it.ink }
    paint(R.id.home_widget_quote_text, "setTextColor") { it.ground }
  }
  for (id in intArrayOf(R.id.home_widget_reading, R.id.home_widget_increase, R.id.home_widget_decrease,
      R.id.home_widget_detail, R.id.home_widget_button)) {
    views.setViewPadding(id, 0, 0, px(reserve), 0)
  }

  // Its voice in the system's nearest family: Android has no rounded one, so a display voice is the heaviest sans.
  val family = when (look?.voice) {
    "display" -> "sans-serif-black"
    "mono", "dots" -> "monospace"
    else -> null
  }
  fun voiced(words: String): CharSequence = if (family == null || words.isEmpty()) words else
    SpannableString(words).apply { setSpan(TypefaceSpan(family), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }

  text(R.id.home_widget_title, card?.optString("title") ?: context.getString(R.string.home_widget_brand))
  text(R.id.home_widget_stamp, if (compact) "" else stamp)
  text(R.id.home_widget_small_stamp, if (compact) stamp else "")
  text(R.id.home_widget_status, status)

  // Budget in dp, leaving the date and any failure visible even at large system text sizes.
  var room = height - 16 - 17 * scale
  if (compact && stamp.isNotEmpty()) room -= 4 + 14 * scale
  if (status.isNotEmpty()) room -= 4 + 15 * scale
  val labeled = chart != null && room >= 64 * scale + 24 && canLabelBars(chart, width - 32, scale)
  // A pair of labelled scores or a wheel for each digit. Keep a localised amount together when space runs out.
  val scores = card?.optJSONArray("scores")
  val countScores = scores?.length() ?: 0
  val labelledScores = !scores?.optJSONObject(0)?.optString("label").isNullOrEmpty()
  val labelHeight = if (labelledScores) 5 + 18 * scale else 0f
  val gap = if (labelledScores) 8 else 5
  val after = (if (delta != null) 4 + 17 * scale else 0f) + (if (card?.has("button") == true) 72 else 16)
  val free = (room - labelHeight - after - 10).toInt()
  // In a full-size slot leave a line and a little space for the speaker. In a small slot the scores take priority.
  val heightForScore = if (free >= 100 && !compact && said.isNotEmpty()) free - 34 else free
  val slot = (width - 32 + gap * 2) / max(1, countScores) - gap * 2
  val side = minOf(112, slot, heightForScore)
  val platePx = px(side)
  val fit = if (layout == "score" && scores != null && countScores in 1..6 && side >= 36)
    fitScores(context, scores, platePx, px(slot), family) else null
  val panels = fit != null
  visible(R.id.home_widget_scores, panels)
  views.removeAllViews(R.id.home_widget_scores)
  // Align both the header and the note with the first flap. Keep enough space for a long title on a wide host.
  val gutter = ((fit?.gutterPx ?: 0) / context.resources.displayMetrics.density).roundToInt()
  val strip = countScores * (side + 2 * (gap + gutter)) - 2 * gap
  val indent = if (panels) ((width - 32 - strip) / 2).coerceIn(0, max(0, (width - 252) / 2)) else 0
  if (fit != null && scores != null) {
    // All positions share the same small mask, tinted for the current theme by the launcher.
    val mask = Bitmap.createBitmap(platePx, platePx, Bitmap.Config.ARGB_8888)
    context.getDrawable(R.drawable.home_widget_flap)?.apply {
      setBounds(0, 0, platePx, platePx)
      draw(Canvas(mask))
    }
    for (i in 0 until countScores) {
      val stat = scores.getJSONObject(i)
      val column = RemoteViews(context.packageName, R.layout.home_widget_stat)
      val digits = stat.optString("value")
      column.setViewVisibility(R.id.home_widget_stat_label, if (labelledScores) View.VISIBLE else View.GONE)
      val label = stat.optString("label")
      // The launcher accepts paragraph alignment as part of the text on every supported Android version.
      column.setTextViewText(R.id.home_widget_stat_label, if (fit.gutterPx == 0) label else
        SpannableString(label).apply {
          setSpan(AlignmentSpan.Standard(Layout.Alignment.ALIGN_CENTER), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        })
      column.setTextViewText(R.id.home_widget_stat_value, voiced(digits))
      column.setTextViewTextSize(R.id.home_widget_stat_value, TypedValue.COMPLEX_UNIT_PX, fit.fontPx)
      column.setImageViewBitmap(R.id.home_widget_stat_plate, mask)
      column.setViewPadding(R.id.home_widget_stat_plate, fit.gutterPx, 0, fit.gutterPx, 0)
      paint(R.id.home_widget_stat_label, "setTextColor", column) { it.muted }
      paint(R.id.home_widget_stat_value, "setTextColor", column) { it.ground }
      paint(R.id.home_widget_stat_plate, "setColorFilter", column) { it.ink }
      column.setViewPadding(R.id.home_widget_stat, px(gap), 0, px(gap), 0)
      views.addView(R.id.home_widget_scores, column)
    }
    room -= 10 + labelHeight + side
  }
  views.setContentDescription(R.id.home_widget_scores, if (panels && !labelledScores) card?.optString("value") else null)
  // The system keeps time with the app asleep. At the target replace the clock with the completion message.
  val left = countdownAt(card)?.let { it - System.currentTimeMillis() }
  val clock = !labeled && left != null && left in 1..CLOCK_WINDOW_MS && Build.VERSION.SDK_INT >= 24
  val value = when {
    labeled || panels || clock -> ""
    left != null && left <= 0 -> card?.optJSONObject("countdown")?.optString("done").orEmpty()
    else -> card?.optString("value").orEmpty()
  }
  text(R.id.home_widget_value, voiced(value))
  // A launcher can reapply this update to the same views, including when changing voice or withdrawing the card.
  visible(R.id.home_widget_clock, clock && family != "monospace")
  visible(R.id.home_widget_mono_clock, clock && family == "monospace")
  val reading = value.isNotEmpty() || clock
  val score = reading && layout == "score" && room >= 80 * scale && width >= 168 * scale
  visible(R.id.home_widget_reading, reading)
  visible(R.id.home_widget_score, score)
  visible(R.id.home_widget_fold, score)
  val dx = if (score) px(14) else 0
  val dy = if (score) px(8) else 0
  views.setViewPadding(R.id.home_widget_digits, dx, dy, dx, dy)
  if (score) {
    paint(R.id.home_widget_score, "setColorFilter") { it.ink }
    paint(R.id.home_widget_fold, "setColorFilter") { it.ground }
    for (id in intArrayOf(R.id.home_widget_value, R.id.home_widget_clock, R.id.home_widget_mono_clock)) {
      paint(id, "setTextColor") { it.ground }
    }
    room -= 16
  }
  if (clock) {
    val id = if (family == "monospace") R.id.home_widget_mono_clock else R.id.home_widget_clock
    // Reserve space for the widest time so the digits never move as a second ticks.
    val size = minOf(30f, (width - 32 - reserve - (if (score) 28 else 0)) / (5f * scale))
    views.setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_SP, max(12f, size))
    views.setChronometer(id, SystemClock.elapsedRealtime() + left, null, true)
    views.setChronometerCountDown(id, true)
  }
  if (reading) room -= 8 + 36 * scale
  // A custom widget's main button, at its foot, when a line of its words still fits above it.
  val label = card?.optJSONObject("button")?.optString("label").orEmpty()
  val press = max(36f, 14 * scale + 16)
  val withButton = label.isNotEmpty() && chart == null && room >= 24 + press + 17 * scale
  visible(R.id.home_widget_push, withButton)
  visible(R.id.home_widget_button, withButton)
  if (withButton) {
    views.setTextViewText(R.id.home_widget_button_label, label)
    paint(R.id.home_widget_button_plate, "setColorFilter") { it.go }
    paint(R.id.home_widget_button_label, "setTextColor") { it.goInk }
    room -= 24 + press
  }
  val flatNote = layout == "score"
  val speechHeight = if (flatNote) 12 + max(22f, 17 * scale) else 8 + 12 + 17 * scale
  val canSpeak = portrait == null && look != null && !compact && !labeled && (scores == null || panels) &&
    said.isNotEmpty() && status.isEmpty()
  val change = if (room >= 4 + 17 * scale) delta?.optString("text").orEmpty() else ""
  val up = delta?.optBoolean("up") == true
  // A short percentage sits across from the agent. Keep the full line for longer notes and large type.
  val beside = panels && canSpeak && room >= speechHeight + 8 && change.isNotEmpty() &&
    Paint().apply { textSize = 15 * scale }.measureText(said + change) <= width - 2 * indent - 68
  text(R.id.home_widget_note_change, if (beside) change else "")
  if (beside) paint(R.id.home_widget_note_change, "setTextColor") { if (up) it.good else it.bad }
  text(R.id.home_widget_increase, if (!beside && up) change else "")
  text(R.id.home_widget_decrease, if (!beside && !up) change else "")
  if (!beside && change.isNotEmpty()) room -= 4 + 17 * scale
  val showSpeech = canSpeak && room >= speechHeight + (if (chart != null) 48 else 8)
  // Spread any spare height in a tall slot instead of leaving a hole under the last line.
  val extra = if (panels && showSpeech && !withButton) ((room - speechHeight - 16) / 3).toInt().coerceIn(0, 24) else 0
  views.setViewPadding(R.id.home_widget_heading, px(indent), px(extra), px(indent), 0)
  views.setViewPadding(R.id.home_widget_speech, px(indent), if (panels) px(extra + 4) else 0, px(indent), 0)
  room -= extra * 2
  visible(R.id.home_widget_speech, showSpeech)
  visible(R.id.home_widget_bubble, showSpeech && !flatNote)
  val noteX = if (flatNote) 0 else px(10)
  val noteY = if (flatNote) px(2) else px(6)
  views.setViewPadding(R.id.home_widget_note, noteX, noteY, noteX, noteY)
  visible(R.id.home_widget_speaker, showSpeech && face != null)
  views.setImageViewBitmap(R.id.home_widget_speaker, if (showSpeech) face else null)
  text(R.id.home_widget_note, if (showSpeech) said else "")
  if (showSpeech) {
    paint(R.id.home_widget_bubble, "setColorFilter") { it.line }
    paint(R.id.home_widget_note, "setTextColor") { if (flatNote) it.muted else it.ink }
    room -= speechHeight
  }

  val lines = card?.optJSONArray("lines")
  val detail = when {
    labeled || (panels && labelledScores) || ((showSpeech || portrait != null) && lines?.optString(0) == said) -> ""
    lines == null -> context.getString(R.string.home_widget_empty)
    else -> (0 until lines.length()).joinToString("\n") { lines.optString(it) }
  }
  val count = ((room - 12) / (17 * scale)).toInt().coerceIn(0, 4)
  val showDetail = detail.isNotEmpty() && count > 0
  // In a two-column tile the avatar and the comparison compete for the same line. Keep the note readable.
  val note = showDetail && reading
  val size = if (note && width < 160 * scale) 12f else 13f
  val textWidth = if (note) Paint().apply { textSize = size * scale }.measureText(detail) else 0f
  val available = width - reserve
  val withFace = portrait == null && !showSpeech && note && face != null && (textWidth <= available - 56 || textWidth > available - 32)
  val noteLines = if (textWidth > available - 32) 2 else 1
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
    !panels && portrait == null && chart == null && room > 24 + 17 * scale && !withFace && !showSpeech && !withButton -> agent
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
    // A look's chart is its accent on its ground, both shades of it alike, as the app draws a lit card's.
    val tones = look?.tones(if (perTheme) night else nightNow)
    val accent = card.optString(if (night) "dark" else "light")
    val color = tones?.accent ?: runCatching { Color.parseColor(accent) }.getOrDefault(themed.getColor(R.color.home_widget_ink))
    val shade = tones?.accent
      ?: runCatching { Color.parseColor(card.optString(if (night) "light" else "dark")) }.getOrDefault(color)
    return drawChart(themed, chart, color, shade, width - 2 * inset, plotHeight, labeled, tones)
  }
  val light = plot(false)
  views.setImageViewBitmap(R.id.home_widget_light_chart, light)
  views.setImageViewBitmap(R.id.home_widget_dark_chart, plot(true))
  views.setContentDescription(R.id.home_widget_chart, chart?.let { barDescription(it) })
  visible(R.id.home_widget_chart, light != null)
  return views
}
