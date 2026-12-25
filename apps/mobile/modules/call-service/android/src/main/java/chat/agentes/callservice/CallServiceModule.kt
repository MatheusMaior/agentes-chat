package chat.agentes.callservice

import android.content.Intent
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Starts the call's ongoing notification (again, when what it shows or the camera changes) and stops it. Its Hang up
 * comes to the app's code as `onHangUp`.
 */
class CallServiceModule : Module() {
  private val tellHangUp: (String) -> Unit = { callId -> sendEvent("onHangUp", mapOf("callId" to callId)) }

  override fun definition() = ModuleDefinition {
    Name("CallService")

    Events("onHangUp")

    OnCreate { CallService.onHangUp = tellHangUp }

    // On a reload the next module may be here already.
    OnDestroy { if (CallService.onHangUp === tellHangUp) CallService.onHangUp = null }

    Function("start") { callId: String, text: String, place: String, since: Double, mic: Boolean, camera: Boolean ->
      val context = appContext.reactContext ?: return@Function false
      val intent = Intent(context, CallService::class.java)
        .setData(CallService.callUri(callId))
        .putExtra(CallService.EXTRA_TEXT, text)
        .putExtra(CallService.EXTRA_PLACE, place)
        .putExtra(CallService.EXTRA_SINCE, since.toLong())
        .putExtra(CallService.EXTRA_MIC, mic)
        .putExtra(CallService.EXTRA_CAMERA, camera)
      try {
        ContextCompat.startForegroundService(context, intent)
        true
      } catch (e: Exception) {
        false
      }
    }

    Function("stop") {
      val context = appContext.reactContext ?: return@Function null
      context.stopService(Intent(context, CallService::class.java))
      null
    }
  }
}
