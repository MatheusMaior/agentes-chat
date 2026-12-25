package chat.agentes.selectablewords

import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.AbsoluteSizeSpan
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.LineHeightSpan
import android.text.style.MetricAffectingSpan
import android.text.style.TabStopSpan
import android.text.style.UnderlineSpan
import android.util.TypedValue
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * "Select text" in a message's menu (ADR 0310, addendum of 2026-12-16): the message's words in the system's own text
 * view, so the system selects them as anywhere else (a hold on a word, the handles) and its floating toolbar over the
 * passage keeps Copy, Share, Select all and the apps' actions (Translate), with "Quote" right after Copy. What it draws
 * (the words, their runs and paragraphs and the look) comes worked out from JavaScript (`select-words.ts`).
 */
class SelectableWordsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SelectableWords")

    View(SelectableWordsView::class) {
      Events("onQuote", "onHeight")

      Prop("content") { view: SelectableWordsView, json: String ->
        view.setContent(json)
      }

      Prop("quoteLabel") { view: SelectableWordsView, label: String ->
        view.quoteLabel = label
      }
    }
  }
}

/** The look the words are drawn in: sizes and lines in points, colors as React Native sends them (ARGB). */
private class WordsLook(json: JSONObject) {
  val size = json.getDouble("size")
  val line = json.getDouble("line")
  val headingSize = json.getDouble("headingSize")
  val headingLine = json.getDouble("headingLine")
  val codeSize = json.getDouble("codeSize")
  val codeLine = json.getDouble("codeLine")
  val markerGap = json.getDouble("markerGap")
  val ink = json.getLong("ink").toInt()
  val ink2 = json.getLong("ink2").toInt()
  val muted = json.getLong("muted").toInt()
  val faint = json.getLong("faint").toInt()
  val plate = json.getLong("plate").toInt()

  fun tone(name: String): Int = when (name) {
    "ink" -> ink
    "muted" -> muted
    "faint" -> faint
    else -> ink2
  }
}

/** A face set on the words it covers, whatever their style: Material's medium for bold, the mono for code. */
private class FaceSpan(private val face: Typeface) : MetricAffectingSpan() {
  override fun updateDrawState(paint: TextPaint) {
    paint.typeface = face
  }

  override fun updateMeasureState(paint: TextPaint) {
    paint.typeface = face
  }
}

/**
 * Every line of a paragraph `height` tall, its words in the middle as React Native sets a line height; its first line
 * `gap` lower, the room above it.
 */
private class ParagraphLineSpan(private val height: Int, private val gap: Int) : LineHeightSpan {
  override fun chooseHeight(
    text: CharSequence,
    start: Int,
    end: Int,
    spanstartv: Int,
    lineHeight: Int,
    fm: Paint.FontMetricsInt,
  ) {
    val extra = height - (fm.descent - fm.ascent)
    fm.ascent -= ceil(extra / 2.0).toInt()
    fm.descent += floor(extra / 2.0).toInt()
    if (text is Spanned && text.getSpanStart(this) == start) fm.ascent -= gap
    fm.top = fm.ascent
    fm.bottom = fm.descent
  }
}

/**
 * The words' text view. The system arms its selection (the hold on a word, the handles) when it makes the text's
 * layout in a window, and this one's is made before: the words are measured as they arrive, so the sheet knows their
 * height before it opens. Once in a window, the layout is made again; kept from before, the words never selected
 * ("TextView does not support text selection").
 */
private class WordsText(context: Context) : TextView(context) {
  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    // Of a fixed width and laid out, a text takes its new layout at once (`checkForRelayout`), and the selection with it.
    setText(text, BufferType.SPANNABLE)
  }
}

class SelectableWordsView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onQuote by EventDispatcher()
  private val onHeight by EventDispatcher()
  var quoteLabel: String = ""

  private val density = resources.displayMetrics.density
  /** The height last said (pixels), and at what width: said again only when either changes. */
  private var saidWidth = -1
  private var saidHeight = -1

  private val words = WordsText(context).apply {
    setTextIsSelectable(true)
    includeFontPadding = false
    setPadding(0, 0, 0, 0)
    background = null
    typeface = Typeface.DEFAULT
    // Taking focus (the first hold selects) never scrolls a scroll view over it to show it whole (`requestChildFocus`).
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) revealOnFocusHint = false
  }

  init {
    words.customSelectionActionModeCallback = object : ActionMode.Callback {
      override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
        // Copy's order: the toolbar keeps the order things were added in among equals, so Quote comes right after it.
        if (quoteLabel.isNotEmpty()) menu.add(Menu.NONE, QUOTE, COPY_ORDER, quoteLabel)
        return true
      }

      override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean = false

      override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
        if (item.itemId != QUOTE) return false
        val start = min(words.selectionStart, words.selectionEnd)
        val end = max(words.selectionStart, words.selectionEnd)
        val text = words.text
        if (start >= 0 && end > start && end <= text.length) {
          onQuote(mapOf("text" to text.subSequence(start, end).toString()))
        }
        mode.finish()
        return true
      }

      override fun onDestroyActionMode(mode: ActionMode) {}
    }
    // As wide as the view: a fixed width is what lets the words take a new layout at once (`WordsText`).
    addView(words, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
  }

  fun setContent(json: String) {
    val content = try {
      JSONObject(json)
    } catch (_: Throwable) {
      return
    }
    words.setText(spannable(content), TextView.BufferType.SPANNABLE)
    saidWidth = -1
    relayout()
  }

  /**
   * The words take focus on the first hold, and a scroll view over them brings a child that takes focus into view whole
   * (React Native's own does it whatever the hint): a long message jumped to its start under the finger. The scroll
   * stays where it was; the selection keeps itself in view as it moves (`bringPointIntoView`).
   */
  override fun requestChildFocus(child: View?, focused: View?) {
    val scroller = generateSequence(parent) { it.parent }.firstOrNull { it is ScrollView } as? ScrollView
    val y = scroller?.scrollY
    super.requestChildFocus(child, focused)
    if (scroller != null && y != null && scroller.scrollY != y) scroller.scrollTo(scroller.scrollX, y)
  }

  // React Native sets this view's frame and never lays out a child it doesn't know: the words are measured and placed
  // here, at the view's width and as tall as they are.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    relayout()
  }

  private fun relayout() {
    val width = width
    if (width <= 0) return
    words.measure(
      MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED),
    )
    val height = words.measuredHeight
    words.layout(0, 0, width, height)
    // Said when it changed, and again while the view isn't at it yet (a first word lost would leave no room for good).
    if (width == saidWidth && height == saidHeight && this.height == height) return
    saidWidth = width
    saidHeight = height
    onHeight(mapOf("height" to height / density.toDouble()))
  }

  private fun px(points: Double): Int = Math.round(points * density).toInt()

  private fun spannable(content: JSONObject): SpannableStringBuilder {
    val look = WordsLook(content.getJSONObject("look"))
    val text = content.getString("text")
    val out = SpannableStringBuilder(text)
    val length = out.length
    words.setTextSize(TypedValue.COMPLEX_UNIT_PX, px(look.size).toFloat())
    words.setTextColor(look.ink2)

    val runs = content.getJSONArray("runs")
    for (i in 0 until runs.length()) {
      val run = runs.getJSONObject(i)
      val start = run.getInt("start").coerceIn(0, length)
      val end = run.getInt("end").coerceIn(start, length)
      if (end <= start) continue
      val bold = run.optBoolean("bold")
      val italic = run.optBoolean("italic")
      val mono = run.optBoolean("mono")
      val size = when (run.optString("size")) {
        "heading" -> look.headingSize
        "code" -> look.codeSize
        else -> look.size
      }
      if (size != look.size) out.setSpan(AbsoluteSizeSpan(px(size)), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      if (bold || italic || mono) out.setSpan(FaceSpan(face(bold, italic, mono)), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      run.optString("tone").takeIf { it.isNotEmpty() }?.let {
        out.setSpan(ForegroundColorSpan(look.tone(it)), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      if (run.optBoolean("link")) out.setSpan(UnderlineSpan(), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      if (run.optBoolean("plate")) out.setSpan(BackgroundColorSpan(look.plate), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }

    val bodyPaint = Paint().apply {
      typeface = Typeface.DEFAULT
      textSize = px(look.size).toFloat()
    }
    val paragraphs = content.getJSONArray("paragraphs")
    for (i in 0 until paragraphs.length()) {
      val paragraph = paragraphs.getJSONObject(i)
      val start = paragraph.getInt("start").coerceIn(0, length)
      // The paragraph's line break belongs to it, as a paragraph's style must cover its whole line.
      val last = paragraph.getInt("end").coerceIn(start, length)
      val end = if (last < length && text[last] == '\n') last + 1 else last
      val line = when (paragraph.optString("line")) {
        "heading" -> look.headingLine
        "code" -> look.codeLine
        else -> look.line
      }
      val markerIndent = paragraph.optDouble("markerIndent", 0.0)
      var indent = paragraph.optDouble("indent", 0.0)
      paragraph.optString("marker").takeIf { it.isNotEmpty() }?.let {
        indent = max(indent, markerIndent + ceil(bodyPaint.measureText(it) / density + look.markerGap))
      }
      val gap = paragraph.optDouble("gap", 0.0)
      if (end <= start) continue
      out.setSpan(ParagraphLineSpan(px(line), px(gap)), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      if (indent > 0) {
        val first = if (paragraph.optBoolean("hang")) px(markerIndent) else px(indent)
        out.setSpan(LeadingMarginSpan.Standard(first, px(indent)), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(TabStopSpan.Standard(px(indent - markerIndent)), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    }
    return out
  }

  /** The words' face: the system's, Material's medium for bold (it has no semibold), the mono for code. */
  private fun face(bold: Boolean, italic: Boolean, mono: Boolean): Typeface {
    if (mono) return Typeface.create(Typeface.MONOSPACE, if (bold) Typeface.BOLD else Typeface.NORMAL)
    if (bold) {
      return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        Typeface.create(Typeface.DEFAULT, MEDIUM, italic)
      } else {
        Typeface.create("sans-serif-medium", if (italic) Typeface.ITALIC else Typeface.NORMAL)
      }
    }
    return Typeface.create(Typeface.DEFAULT, if (italic) Typeface.ITALIC else Typeface.NORMAL)
  }

  private companion object {
    const val QUOTE = 0x51554f54
    /** Where the system's toolbar puts Copy (`Editor`'s `MENU_ITEM_ORDER_COPY`). */
    const val COPY_ORDER = 5
    const val MEDIUM = 500
  }
}
