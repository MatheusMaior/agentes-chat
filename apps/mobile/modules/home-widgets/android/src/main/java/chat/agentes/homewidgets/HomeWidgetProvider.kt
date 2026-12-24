package chat.agentes.homewidgets

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException

/** Only the snapshots are private data. The launcher's per-instance settings hold an opaque choice key. */
internal object HomeCards {
  private fun file(context: Context) = AtomicFile(File(context.noBackupFilesDir, "HomeCards.json"))
  private fun choices(context: Context) = context.getSharedPreferences("home-widgets", Context.MODE_PRIVATE)

  @Synchronized
  fun read(context: Context): String? = try {
    file(context).readFully().toString(Charsets.UTF_8)
  } catch (_: IOException) {
    null
  }

  fun all(context: Context): List<JSONObject> = runCatching {
    val cards = JSONArray(read(context) ?: "[]")
    List(cards.length()) { cards.getJSONObject(it) }
  }.getOrDefault(emptyList())

  @Synchronized
  fun replace(context: Context, json: String): Boolean {
    val store = file(context)
    try {
      if (json == "[]") {
        store.delete()
      } else {
        val out = store.startWrite()
        try {
          out.write(json.toByteArray(Charsets.UTF_8))
          store.finishWrite(out)
        } catch (failure: IOException) {
          store.failWrite(out)
          return false
        }
      }
    } catch (_: IOException) {
      return false
    }
    val manager = AppWidgetManager.getInstance(context) ?: return true
    val ids = manager.getAppWidgetIds(ComponentName(context, HomeWidgetProvider::class.java))
    update(context, manager, ids)
    return true
  }

  fun owns(context: Context, id: Int): Boolean {
    val manager = AppWidgetManager.getInstance(context) ?: return false
    return id != AppWidgetManager.INVALID_APPWIDGET_ID &&
      manager.getAppWidgetInfo(id)?.provider == ComponentName(context, HomeWidgetProvider::class.java)
  }

  fun choose(context: Context, id: Int, key: String): Boolean {
    if (!owns(context, id) || all(context).none { it.optString("key") == key }) return false
    choices(context).edit().putString(id.toString(), key).apply()
    update(context, AppWidgetManager.getInstance(context), intArrayOf(id))
    return true
  }

  fun forget(context: Context, ids: IntArray) {
    val edit = choices(context).edit()
    for (id in ids) edit.remove(id.toString())
    edit.apply()
  }

  /** `press`: its button's, which opens the address the card keeps, else the widget (ADR 0324 §7). */
  fun open(context: Context, key: String? = null, press: Boolean = false): Intent {
    val path = when {
      key == null -> "dashboards"
      press -> "home-widget/${Uri.encode(key)}?press=button"
      else -> "home-widget/${Uri.encode(key)}"
    }
    return Intent(Intent.ACTION_VIEW, Uri.parse("agenteschat://$path"))
      .setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
  }

  fun update(context: Context, manager: AppWidgetManager, ids: IntArray) {
    if (ids.isEmpty()) return
    val cards = all(context).associateBy { it.optString("key") }
    val pinned = choices(context)
    for (id in ids) {
      // Never fall back to another card if the original one was withdrawn.
      val card = pinned.getString(id.toString(), null)?.let { cards[it] }
      val views = widgetViews(context, card, manager.getAppWidgetOptions(id))
      val intent = open(context, card?.optString("key"))
      val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      views.setOnClickPendingIntent(android.R.id.background, PendingIntent.getActivity(context, id, intent, flags))
      val key = card?.optString("key")
      if (key != null && card.optJSONObject("button") != null) {
        val press = PendingIntent.getActivity(context, id, open(context, key, press = true), flags)
        views.setOnClickPendingIntent(R.id.home_widget_button, press)
      }
      manager.updateAppWidget(id, views)
    }
    nextTurn(context)
  }

  /**
   * A countdown switches to the system clock at 99:59:59 and says its words at zero (ADR 0324 §7). Wake the
   * provider at the next of those turns to draw it again, without waking the phone for it.
   */
  private fun nextTurn(context: Context) {
    val now = System.currentTimeMillis()
    val next = all(context).mapNotNull { countdownAt(it) }.flatMap { listOf(it - CLOCK_WINDOW_MS, it) }
      .filter { it > now }.minOrNull()
    val alarms = context.getSystemService(AlarmManager::class.java) ?: return
    val intent = Intent(context, HomeWidgetProvider::class.java).setAction(HomeWidgetProvider.TURN)
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val pending = PendingIntent.getBroadcast(context, 0, intent, flags)
    if (next == null) alarms.cancel(pending) else alarms.setAndAllowWhileIdle(AlarmManager.RTC, next, pending)
  }
}

/** Registered by the library manifest. The system can recreate a widget without opening React Native. */
class HomeWidgetProvider : AppWidgetProvider() {
  companion object {
    const val PINNED = "chat.agentes.homewidgets.PINNED"
    const val TURN = "chat.agentes.homewidgets.TURN"
  }

  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      PINNED -> {
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val key = intent.data?.lastPathSegment ?: return
        HomeCards.choose(context, id, key)
      }
      TURN -> {
        val manager = AppWidgetManager.getInstance(context) ?: return
        HomeCards.update(context, manager, manager.getAppWidgetIds(ComponentName(context, HomeWidgetProvider::class.java)))
      }
      else -> super.onReceive(context, intent)
    }
  }

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
    HomeCards.update(context, manager, ids)

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
    HomeCards.update(context, manager, intArrayOf(id))

  override fun onDeleted(context: Context, ids: IntArray) = HomeCards.forget(context, ids)
}
