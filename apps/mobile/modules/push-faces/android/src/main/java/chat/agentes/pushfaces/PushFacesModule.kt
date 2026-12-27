package chat.agentes.pushfaces

import android.net.Uri
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.typedarray.Float32Array

/**
 * Where the app saves the faces its pushes show (ADR 0071, addendum of 2026-12-10): a folder of the app's own files,
 * which `FacesNotificationsService` reads when a push arrives, the app open or not. A file URL, as expo-file-system
 * takes it; null before the app has a context.
 */
class PushFacesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PushFaces")

    Function("directory") {
      val context = appContext.reactContext ?: return@Function null
      val folder = Faces.directory(context)
      folder.mkdirs()
      Uri.fromFile(folder).toString()
    }

    Function("keepRing") { id: String, drawings: Float32Array ->
      val numbers = FloatArray(drawings.length)
      drawings.toDirectBuffer().asFloatBuffer().get(numbers)
      appContext.reactContext?.let { Faces.keepArt(it, id, numbers) }
      null
    }
  }
}
