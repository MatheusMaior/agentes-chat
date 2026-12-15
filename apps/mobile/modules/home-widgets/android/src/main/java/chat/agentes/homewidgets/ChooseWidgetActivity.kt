package chat.agentes.homewidgets

import android.app.Activity
import android.app.AlertDialog
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle

/** Adding from Widgets or changing a placement in the launcher. A direct pin uses the success callback instead. */
class ChooseWidgetActivity : Activity() {
  private var dialog: AlertDialog? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setResult(RESULT_CANCELED)
    val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    if (intent.action != AppWidgetManager.ACTION_APPWIDGET_CONFIGURE || !HomeCards.owns(this, id)) {
      finish()
      return
    }

    val cards = HomeCards.all(this)
    val builder = AlertDialog.Builder(this)
      .setTitle(R.string.home_widget_choose)
      .setNegativeButton(android.R.string.cancel, null)
      .setOnDismissListener { finish() }
    if (cards.isEmpty()) {
      builder.setMessage(R.string.home_widget_empty)
      builder.setPositiveButton(R.string.home_widget_brand) { _, _ -> startActivity(HomeCards.open(this)) }
    } else {
      val names = cards.map { it.optString("title") }.toTypedArray()
      builder.setItems(names) { _, index ->
        if (HomeCards.choose(this, id, cards[index].optString("key"))) {
          setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
        }
      }
    }
    dialog = builder.show()
  }

  override fun onDestroy() {
    // A theme change or rotation recreates this activity. Dismissing the old window must not finish its replacement.
    dialog?.setOnDismissListener(null)
    dialog?.dismiss()
    super.onDestroy()
  }
}
