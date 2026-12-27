package chat.agentes.pushfaces

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The app's side of the calls that ring this phone by themselves (`CallRings`): src/features/calls/system-ring.ts. */
class CallRingModule : Module() {
  private val tell: (Map<String, String>) -> Unit = { ring -> sendEvent("onOver", ring) }
  private val tellLocked: (Map<String, Boolean>) -> Unit = { page -> sendEvent("onLocked", page) }

  override fun definition() = ModuleDefinition {
    Name("CallRing")

    Events("onOver", "onLocked")

    OnCreate {
      CallRings.tellApp = tell
      LockedCallActivity.tell = tellLocked
    }

    // On a reload the next module may be here already.
    OnDestroy {
      if (CallRings.tellApp === tell) CallRings.tellApp = null
      if (LockedCallActivity.tell === tellLocked) LockedCallActivity.tell = null
    }

    Function("here") { ringId: String ->
      appContext.reactContext?.let { CallRings.here(it, ringId) }
      null
    }

    Function("over") { ringId: String ->
      appContext.reactContext?.let { CallRings.end(it, ringId) }
      null
    }

    Function("fullScreenHeld") { appContext.reactContext?.let { CallRings.fullScreenHeld(it) } ?: false }

    Function("openFullScreenSettings") {
      val context = appContext.reactContext ?: return@Function null
      val page = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}"))
      runCatching { context.startActivity(page.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
      null
    }

    Function("theme") { preference: String ->
      appContext.reactContext?.let { CallRings.keepTheme(it, preference) }
      null
    }

    Function("words") { words: Map<String, String> ->
      appContext.reactContext?.let { CallRings.keepWords(it, words) }
      null
    }

    Function("locked") { LockedCallActivity.told }

    Function("leaveLocked") {
      LockedCallActivity.leave()
      null
    }

    Function("hideLocked") {
      LockedCallActivity.hide()
      null
    }

    Function("decline") { push: String ->
      appContext.reactContext?.let { DeclineService.start(it, push) }
      null
    }

    Function("unlock") {
      LockedCallActivity.unlock()
      null
    }
  }
}
