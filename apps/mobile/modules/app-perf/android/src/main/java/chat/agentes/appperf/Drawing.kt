package chat.agentes.appperf

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF

/**
 * Plays a drawing that came from JavaScript as plain numbers (`src/agent/drawing-numbers.ts` writes them, in this very
 * order): the agents' engine keeps being the one that draws them, here on a canvas of the system's.
 */
internal class Drawing {
  private val path = Path()
  private val box = RectF()
  private val radii = FloatArray(8)
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }

  /** Everything the clip in force leaves out, and how many saves are open right inside it (`NONE`: no clip). */
  private val outside = Path()
  private var clip = NONE
  private val eraser = Paint(Paint.ANTI_ALIAS_FLAG).apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_OUT) }

  private var numbers = FloatArray(0)
  private var at = 0

  private fun next(): Float = numbers[at++]
  private fun count(): Int = next().toInt()

  /** Two halves of an ARGB value: a float holds 24 bits whole, not 32. */
  private fun color(): Int {
    val high = count()
    return (high shl 16) or count()
  }

  /** Everything after the header (`HEADER` numbers), on a canvas already in points. */
  fun play(canvas: Canvas, drawing: FloatArray) {
    numbers = drawing
    at = HEADER
    clip = NONE
    while (at < drawing.size) {
      when (count()) {
        SAVE -> canvas.save()
        RESTORE -> {
          if (canvas.saveCount == clip) endClip(canvas)
          canvas.restore()
        }
        TRANSLATE -> canvas.translate(next(), next())
        SCALE -> canvas.scale(next(), next())
        ROTATE -> canvas.rotate(next())
        RECTS -> {
          fill.color = color()
          readRects()
          canvas.drawPath(path, fill)
        }
        FILL -> {
          fill.color = color()
          readPath()
          canvas.drawPath(path, fill)
        }
        STROKE -> {
          stroke.color = color()
          stroke.strokeWidth = next()
          stroke.strokeCap = CAPS[count()]
          stroke.strokeJoin = JOINS[count()]
          readPath()
          canvas.drawPath(path, stroke)
        }
        CLIP -> {
          readPath()
          if (clip == NONE) startClip(canvas) else canvas.clipPath(path)
        }
        // A command this build doesn't know: what follows can't be read.
        else -> return
      }
    }
  }

  /**
   * A clip with a smooth edge: `clipPath`'s is jagged before Android 11, and this one is an agent's own outline. What
   * follows goes on a layer, and what fell outside the path is wiped off it as the clip ends.
   */
  private fun startClip(canvas: Canvas) {
    outside.set(path)
    outside.fillType = Path.FillType.INVERSE_WINDING
    canvas.saveLayer(null, null)
    canvas.save()
    clip = canvas.saveCount
  }

  private fun endClip(canvas: Canvas) {
    // Back to where the clip began, whatever moved since.
    canvas.restore()
    canvas.drawPath(outside, eraser)
    canvas.restore()
    clip = NONE
  }

  /** One path for all of one tone's cells: drawn one by one, the edges two of them share would show through. */
  private fun readRects() {
    path.rewind()
    repeat(count()) {
      val x = next()
      val y = next()
      path.addRect(x, y, x + next(), y + next(), Path.Direction.CW)
    }
  }

  private fun readPath() {
    path.rewind()
    repeat(count()) {
      when (count()) {
        MOVE -> path.moveTo(next(), next())
        LINE -> path.lineTo(next(), next())
        CUBIC -> path.cubicTo(next(), next(), next(), next(), next(), next())
        QUAD -> path.quadTo(next(), next(), next(), next())
        CLOSE -> path.close()
        ROUND -> {
          readBox()
          for (corner in 0 until 4) {
            val radius = next()
            radii[corner * 2] = radius
            radii[corner * 2 + 1] = radius
          }
          path.addRoundRect(box, radii, Path.Direction.CW)
        }
        ARC -> {
          readBox()
          path.arcTo(box, next(), next(), false)
        }
      }
    }
  }

  private fun readBox() {
    val x = next()
    val y = next()
    box.set(x, y, x + next(), y + next())
  }

  companion object {
    /** Its width and height in pixels, and how many pixels make a point. */
    const val HEADER = 3

    private const val NONE = -1

    private const val SAVE = 0
    private const val RESTORE = 1
    private const val TRANSLATE = 2
    private const val SCALE = 3
    private const val ROTATE = 4
    private const val RECTS = 5
    private const val FILL = 6
    private const val STROKE = 7
    private const val CLIP = 8

    private const val MOVE = 0
    private const val LINE = 1
    private const val CUBIC = 2
    private const val QUAD = 3
    private const val CLOSE = 4
    private const val ROUND = 5
    private const val ARC = 6

    private val CAPS = arrayOf(Paint.Cap.BUTT, Paint.Cap.ROUND, Paint.Cap.SQUARE)
    private val JOINS = arrayOf(Paint.Join.MITER, Paint.Join.ROUND, Paint.Join.BEVEL)
  }
}
