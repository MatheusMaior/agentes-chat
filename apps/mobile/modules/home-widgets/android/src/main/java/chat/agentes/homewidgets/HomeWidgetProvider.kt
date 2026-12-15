package chat.agentes.homewidgets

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

  fun open(context: Context, key: String? = null): Intent {
    val path = if (key == null) "dashboards" else "home-widget/${Uri.encode(key)}"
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
      manager.updateAppWidget(id, views)
    }
  }
}

/** Registered by the library manifest. The system can recreate a widget without opening React Native. */
class HomeWidgetProvider : AppWidgetProvider() {
  companion object {
    const val PINNED = "chat.agentes.homewidgets.PINNED"
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != PINNED) return super.onReceive(context, intent)
    val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    val key = intent.data?.lastPathSegment ?: return
    HomeCards.choose(context, id, key)
  }

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
    HomeCards.update(context, manager, ids)

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
    HomeCards.update(context, manager, intArrayOf(id))

  override fun onDeleted(context: Context, ids: IntArray) = HomeCards.forget(context, ids)
}
