package chat.agentes.homewidgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class HomeWidgetsModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("HomeWidgets")

    Function("read") { HomeCards.read(context) }
    Function("replace") { json: String -> HomeCards.replace(context, json) }

    // A true result means the launcher took the request. Only its callback means a widget was added.
    Function("requestPin") { key: String ->
      val app = context
      val manager = AppWidgetManager.getInstance(app)
      if (Build.VERSION.SDK_INT < 26 || manager == null || !manager.isRequestPinAppWidgetSupported) {
        return@Function false
      }
      val card = HomeCards.all(app).firstOrNull { it.optString("key") == key } ?: return@Function false
      val preview = Bundle().apply {
        putParcelable(AppWidgetManager.EXTRA_APPWIDGET_PREVIEW, widgetViews(app, card, Bundle.EMPTY))
      }
      val provider = ComponentName(app, HomeWidgetProvider::class.java)
      // The launcher supplies EXTRA_APPWIDGET_ID. Give each card its own explicit, single-use callback so a
      // later request cannot take an earlier request's place, even with the app gone by the time it arrives.
      val intent = Intent(app, HomeWidgetProvider::class.java).apply {
        action = HomeWidgetProvider.PINNED
        data = Uri.parse("agenteschat://home-widget/${Uri.encode(key)}")
      }
      val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
      val callback = PendingIntent.getBroadcast(app, 0, intent, PendingIntent.FLAG_ONE_SHOT or mutable)
      try {
        manager.requestPinAppWidget(provider, preview, callback)
      } catch (_: IllegalStateException) {
        false // The activity already left the foreground.
      }
    }
  }
}
