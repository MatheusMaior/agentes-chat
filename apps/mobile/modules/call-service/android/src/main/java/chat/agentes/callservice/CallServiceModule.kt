package chat.agentes.callservice

import android.content.Intent
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Starts the call's ongoing notification (again, when what it shows or the camera changes) and stops it. Its buttons
 * come to the app's code as `onHangUp` and `onMute`.
 */
class CallServiceModule : Module() {
  private val tell: (String, String) -> Unit = { event, callId -> sendEvent(event, mapOf("callId" to callId)) }

  override fun definition() = ModuleDefinition {
    Name("CallService")

    Events(CallService.HANG_UP, CallService.MUTE)

    OnCreate { CallService.onPress = tell }

    // On a reload the next module may be here already. The code that was in the call is gone, and nothing else would
    // take its notification away.
    OnDestroy {
      if (CallService.onPress === tell) CallService.onPress = null
      stop()
    }

    Function("start") {
        callId: String, text: String, place: String, face: String, since: Double, mic: String, mute: String, camera: Boolean ->
      val context = appContext.reactContext ?: return@Function false
      val intent = Intent(context, CallService::class.java)
        .setData(CallService.callUri(callId))
        .putExtra(CallService.EXTRA_TEXT, text)
        .putExtra(CallService.EXTRA_PLACE, place)
        .putExtra(CallService.EXTRA_SINCE, since.toLong())
        .putExtra(CallService.EXTRA_FACE, face)
        .putExtra(CallService.EXTRA_MIC, mic)
        .putExtra(CallService.EXTRA_MUTE, mute)
        .putExtra(CallService.EXTRA_CAMERA, camera)
      try {
        ContextCompat.startForegroundService(context, intent)
        true
      } catch (e: Exception) {
        false
      }
    }

    Function("stop") {
      stop()
      null
    }
  }

  private fun stop() {
    appContext.reactContext?.let { it.stopService(Intent(it, CallService::class.java)) }
  }
}
