package chat.agentes.appperf

import android.app.Application
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import android.widget.ImageView
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.typedarray.Float32Array
import expo.modules.kotlin.views.ExpoView
import java.net.HttpURLConnection
import java.net.URL
import java.util.Collections
import java.util.concurrent.Executors

/**
 * In-memory Bitmap cache for static agent avatars: one decoded Bitmap per appearance+size key,
 * rendered by a plain Android ImageView instead of allocating a GPU TextureView/Skia Canvas per row.
 */
internal object StaticAvatarCache {
  private const val MAX_BYTES = 12 * 1024 * 1024
  private val cache = object : LruCache<String, Bitmap>(MAX_BYTES) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount.coerceAtLeast(1)
  }

  fun get(key: String): Bitmap? = cache.get(key)

  fun contains(key: String): Boolean = cache.get(key) != null

  fun store(key: String, bytes: ByteArray): Boolean {
    if (bytes.isEmpty()) return false
    val options = BitmapFactory.Options().apply {
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return false
    cache.put(key, bitmap)
    return true
  }

  /** The same picture drawn here from its numbers (`Drawing`), with no PNG made and read on the way. */
  fun draw(key: String, drawing: FloatArray): Boolean {
    if (drawing.size <= Drawing.HEADER) return false
    val width = drawing[0].toInt().coerceAtLeast(1)
    val height = drawing[1].toInt().coerceAtLeast(1)
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.scale(drawing[2], drawing[2])
    Drawing().play(canvas, drawing)
    cache.put(key, bitmap)
    return true
  }
}

/** The numbers themselves, copied: JavaScript's memory is only ours to read while it waits for the call. */
private fun Float32Array.copied(): FloatArray {
  val numbers = FloatArray(length)
  toDirectBuffer().asFloatBuffer().get(numbers)
  return numbers
}

class StaticAvatarView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val imageView = ImageView(context).apply {
    scaleType = ImageView.ScaleType.CENTER_CROP
    layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
  }
  private var currentKey: String = ""

  init {
    isClickable = false
    isFocusable = false
    addView(imageView)
  }

  fun setAvatarKey(key: String) {
    if (key == currentKey && imageView.drawable != null) return
    currentKey = key
    imageView.setImageBitmap(StaticAvatarCache.get(key))
  }
}

internal object AppPerfPreconnect {
  private val warmed = Collections.synchronizedSet(HashSet<String>())
  private val executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "agentes-preconnect").apply {
      priority = Thread.MIN_PRIORITY
      isDaemon = true
    }
  }

  fun warm(urlString: String) {
    val parsed = try {
      URL(urlString)
    } catch (_: Throwable) {
      return
    }
    val protocol = parsed.protocol.lowercase()
    if ((protocol != "https" && protocol != "http") || parsed.host.isNullOrEmpty()) return
    val port = if (parsed.port > 0) ":${parsed.port}" else ""
    val origin = "$protocol://${parsed.host}$port"
    if (!warmed.add(origin)) return

    executor.execute {
      var conn: HttpURLConnection? = null
      try {
        // Warms DNS, TCP, and TLS session tickets on Android before Hermes boots JS.
        conn = (URL("$origin/health").openConnection() as? HttpURLConnection) ?: return@execute
        conn.requestMethod = "HEAD"
        conn.connectTimeout = 4000
        conn.readTimeout = 4000
        conn.useCaches = false
        conn.instanceFollowRedirects = false
        conn.connect()
        conn.responseCode
      } catch (_: Throwable) {
        // Best-effort warm-up only; never interferes with app launch.
      } finally {
        conn?.disconnect()
      }
    }
  }
}

class AppPerfModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AppPerf")

    Function("hasAvatar") { key: String ->
      StaticAvatarCache.contains(key)
    }

    Function("storeAvatar") { key: String, bytes: ByteArray, _scale: Double ->
      StaticAvatarCache.store(key, bytes)
    }

    Function("drawAvatar") { key: String, drawing: Float32Array ->
      StaticAvatarCache.draw(key, drawing.copied())
    }

    Function("drawFace") { id: Int, sky: String, drawing: Float32Array ->
      LiveFaces.draw(id, sky, drawing.copied())
    }

    Function("dropFace") { id: Int ->
      LiveFaces.drop(id)
    }

    Function("holdAuras") { still: Boolean ->
      AuraClock.hold(still)
    }

    Function("preconnect") { urlString: String ->
      AppPerfPreconnect.warm(urlString)
    }

    Function("hasPixels") { key: String ->
      PixelPictures.get(key) != null
    }

    Function("keepPixels") { key: String, columns: Int, cells: ByteArray ->
      PixelPictures.keep(key, columns, cells)
    }

    Function("ditherPixels") { key: String, columns: Int, lines: Float32Array, tones: ByteArray, wave: Double ->
      PixelPictures.dither(key, columns, lines.copied(), tones, wave.toFloat())
    }

    Function("blowSky") { blowing: Boolean ->
      Handler(Looper.getMainLooper()).post { SkyClock.blow(blowing) }
      Unit
    }

    View(StaticAvatarView::class) {
      Prop("avatarKey") { view: StaticAvatarView, key: String ->
        view.setAvatarKey(key)
      }
    }

    View(LiveAvatarView::class) {
      Prop("face") { view: LiveAvatarView, id: Int ->
        view.setFace(id)
      }

      Prop("avatarKey") { view: LiveAvatarView, key: String ->
        view.setAvatarKey(key)
      }

      Prop("living") { view: LiveAvatarView, living: Boolean ->
        view.setLiving(living)
      }

      OnViewDestroys<LiveAvatarView> { view ->
        view.release()
      }
    }

    View(AuraView::class) {
      Prop("auras") { view: AuraView, auras: List<List<Double>> ->
        view.setAuras(auras)
      }

      Prop("pixels") { view: AuraView, perPoint: Float ->
        view.setPixels(perPoint)
      }

      Prop("moving") { view: AuraView, moving: Boolean ->
        view.setMoving(moving)
      }

      Prop("steady") { view: AuraView, steady: Boolean ->
        view.setSteady(steady)
      }
    }

    View(PixelPictureView::class) {
      Prop("picture") { view: PixelPictureView, key: String ->
        view.setPicture(key)
      }

      Prop("smooth") { view: PixelPictureView, smooth: Boolean ->
        view.setSmooth(smooth)
      }

      Prop("moving") { view: PixelPictureView, moving: Boolean ->
        view.setMoving(moving)
      }

      Prop("drift") { view: PixelPictureView, numbers: List<Double>? ->
        view.setDrift(numbers.orEmpty())
      }

      Prop("rise") { view: PixelPictureView, numbers: List<Double>? ->
        view.setRise(numbers.orEmpty())
      }

      Prop("open") { view: PixelPictureView, numbers: List<Double>? ->
        view.setOpen(numbers.orEmpty())
      }
    }

    OnDestroy {
      LiveFaces.clear()
    }
  }
}

class AppPerfPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
    listOf(AppPerfLifecycleListener())
}

class AppPerfLifecycleListener : ApplicationLifecycleListener {
  override fun onCreate(application: Application) {
    try {
      val info = application.packageManager.getApplicationInfo(
        application.packageName,
        PackageManager.GET_META_DATA,
      )
      val url = info.metaData?.getString("chat.agentes.API_URL")
      if (!url.isNullOrBlank()) {
        AppPerfPreconnect.warm(url)
      }
    } catch (_: Throwable) {
      // Missing metadata or package error: skip warm-up quietly.
    }
  }
}
