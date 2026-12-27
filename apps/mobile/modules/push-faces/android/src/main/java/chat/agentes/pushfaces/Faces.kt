package chat.agentes.pushfaces

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Build
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread
import kotlin.math.min

/**
 * The face a push from someone shows (ADR 0071, addendum of 2026-12-10), round: the one the app saved for them
 * (`push-faces/<id>.png`: an agent's still face on its night sky, a person's photo), else a person's photo at an
 * outside address, else their initial on the app's neutral tile, as `PersonAvatar` draws a person with no photo. A
 * ring's own screen draws it larger, an agent from the drawings saved beside it (`<id>.ring`, `RingArt`).
 */
internal object Faces {
  private const val FOLDER = "push-faces"

  /** The side in pixels: a conversation's avatar at the densest screens' 48 dp. */
  private const val PX = 192

  /** The same on a ring's own screen, 120 dp there. */
  private const val RING_PX = 360

  /** A photo fetched for a push is a person's picture: past this it is something else, and the initial shows. */
  private const val MAX_BYTES = 2 * 1024 * 1024
  private const val TIMEOUT_MS = 5_000

  fun directory(context: Context) = File(context.filesDir, FOLDER)

  /** How long a call that rings waits for its caller's photo. */
  private const val SOON_MS = 1_500L
  private val photos = ConcurrentHashMap<String, Bitmap>()

  /** The caller whose drawings were last read, and those: none for a person, and for an agent the app saved none of. */
  @Volatile private var lastArt: Pair<String, RingArt?>? = null

  /** Reads what this caller's ring is drawn from, and gives their photo a moment to arrive: it never waits for a slow one. */
  fun soon(context: Context, from: Sender) {
    art(context, from)
    val address = from.photo ?: return
    if (photos.containsKey(address) || saved(context, from.id) != null) return
    photos.clear()
    thread { fetched(address)?.let { photos[address] = it } }.join(SOON_MS)
  }

  /** Their face with nothing fetched: the saved one, the photo `soon` brought, else their initial. */
  fun kept(context: Context, from: Sender): Bitmap = round(square(context, from, night = true))

  /** The same not cut round, their initial on the tile of that scheme. */
  fun square(context: Context, from: Sender, night: Boolean): Bitmap =
    saved(context, from.id) ?: from.photo?.let { photos[it] } ?: initial(from.name, night)

  fun art(context: Context, from: Sender): RingArt? {
    if (!from.agent) return null
    lastArt?.let { (id, art) -> if (id == from.id) return art }
    return RingArt.read(artFile(context, from.id)).also { lastArt = from.id to it }
  }

  fun keepArt(context: Context, id: String, numbers: FloatArray) {
    RingArt.save(artFile(context, id), numbers)
    lastArt = null
  }

  private fun artFile(context: Context, id: String) = File(directory(context), "$id.ring")

  fun of(context: Context, from: Sender): Bitmap {
    val square = saved(context, from.id) ?: from.photo?.let { fetched(it) } ?: initial(from.name, night = true)
    return round(square)
  }

  private fun saved(context: Context, id: String): Bitmap? {
    val file = File(directory(context), "$id.png")
    if (!file.isFile) return null
    return BitmapFactory.decodeFile(file.path)?.let { squared(it) }
  }

  private fun fetched(address: String): Bitmap? {
    return runCatching {
      val connection = URL(address).openConnection() as HttpURLConnection
      try {
        connection.connectTimeout = TIMEOUT_MS
        connection.readTimeout = TIMEOUT_MS
        if (connection.url.protocol != "https" || connection.responseCode !in 200..299) return null
        val out = ByteArrayOutputStream()
        connection.inputStream.use { input ->
          val chunk = ByteArray(16 * 1024)
          while (true) {
            val n = input.read(chunk)
            if (n < 0) break
            out.write(chunk, 0, n)
            if (out.size() > MAX_BYTES) return null
          }
        }
        val bytes = out.toByteArray()
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.let { squared(it) }
      } finally {
        connection.disconnect()
      }
    }.getOrNull()
  }

  /** The middle square, at most `RING_PX` a side. */
  private fun squared(source: Bitmap): Bitmap {
    val side = min(source.width, source.height)
    val crop = Bitmap.createBitmap(source, (source.width - side) / 2, (source.height - side) / 2, side, side)
    return if (side <= RING_PX) crop else Bitmap.createScaledBitmap(crop, RING_PX, RING_PX, true)
  }

  /** Their first letter on the neutral tile of a person with no photo. */
  private fun initial(name: String, night: Boolean): Bitmap {
    val bitmap = Bitmap.createBitmap(RING_PX, RING_PX, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val side = RING_PX.toFloat()
    val tile = Paint(Paint.ANTI_ALIAS_FLAG)
    val top = if (night) 0xFF3C3C42.toInt() else 0xFFECECF1.toInt()
    val bottom = if (night) 0xFF29292E.toInt() else 0xFFD5D5DC.toInt()
    tile.shader = LinearGradient(side * 0.3f, 0f, side * 0.7f, side, top, bottom, Shader.TileMode.CLAMP)
    canvas.drawRect(0f, 0f, side, side, tile)
    val ink = Paint(Paint.ANTI_ALIAS_FLAG)
    ink.color = if (night) 0xFFF1F1F3.toInt() else 0xFF34343A.toInt()
    ink.textSize = side * 0.42f
    ink.textAlign = Paint.Align.CENTER
    ink.typeface =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        Typeface.create(Typeface.DEFAULT, 600, false)
      } else {
        Typeface.DEFAULT_BOLD
      }
    canvas.drawText(firstLetter(name), side / 2, side / 2 - (ink.descent() + ink.ascent()) / 2, ink)
    return bitmap
  }

  /** The first letter or digit, upper case (an emoji before the name gives way to it); "?" with none. */
  private fun firstLetter(name: String): String {
    var at = 0
    while (at < name.length) {
      val code = name.codePointAt(at)
      if (Character.isLetterOrDigit(code)) return String(Character.toChars(code)).uppercase()
      at += Character.charCount(code)
    }
    return "?"
  }

  private fun round(square: Bitmap): Bitmap {
    val out = Bitmap.createBitmap(PX, PX, Bitmap.Config.ARGB_8888)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    paint.shader = BitmapShader(Bitmap.createScaledBitmap(square, PX, PX, true), Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
    Canvas(out).drawCircle(PX / 2f, PX / 2f, PX / 2f, paint)
    return out
  }
}
