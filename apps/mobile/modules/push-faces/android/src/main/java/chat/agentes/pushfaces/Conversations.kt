package chat.agentes.pushfaces

import android.app.Notification
import android.app.Person
import android.content.Context
import android.content.LocusId
import android.graphics.Bitmap
import android.graphics.drawable.Icon
import android.os.Build
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat

/**
 * A push from someone as their conversation (ADR 0071, addendum of 2026-12-10): expo-notifications' notification, its
 * tap, buttons, channel and data unchanged, with the sender's name as the title, what they did over the text
 * (`line`), and their face where the app's icon was. From Android 9 a `MessagingStyle` with the sender as its `Person`;
 * from Android 11 backed by a long-lived shortcut per sender, which is what makes it a conversation (the face in the
 * icon's place, the conversations' section). Earlier, the face as the large icon.
 *
 * Where the push names its workspace (addendum of 2026-12-23), the title is the workspace and the sender's name goes
 * before what they said, as a group's messages read. Beside the name, one of the two was cut on most phones, and
 * Android leaves the header's own line (`subText`) out of a conversation.
 */
internal object Conversations {
  fun dress(context: Context, built: Notification, from: Sender, now: Long): Notification {
    val face = Faces.of(context, from)
    val builder = Notification.Builder.recoverBuilder(context, built)
    val said = built.extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.takeIf { it.isNotBlank() }
    val text = listOfNotNull(from.line, said).joinToString("\n")
    builder.setContentTitle(from.name).setContentText(text)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
      // Its header still says the workspace (`subText`, expo-notifications').
      return builder.setLargeIcon(face).setStyle(Notification.BigTextStyle().bigText(text)).build()
    }
    val sender = Person.Builder().setKey(from.key).setName(from.name).setIcon(Icon.createWithBitmap(face)).build()
    val me = Person.Builder().setName(context.applicationInfo.loadLabel(context.packageManager)).build()
    val style = Notification.MessagingStyle(me).setGroupConversation(from.workspace != null)
    if (from.workspace != null) {
      style.setConversationTitle(from.workspace)
      builder.setContentTitle(from.workspace).setSubText(null)
    }
    builder.setStyle(style.addMessage(Notification.MessagingStyle.Message(text, now, sender)))
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && publish(context, from, face)) {
      builder.setShortcutId(from.key).setLocusId(LocusId(from.key))
    } else {
      builder.setLargeIcon(face)
    }
    return builder.build()
  }

  /** Their conversation's shortcut, published (or refreshed) before the notification that names it. */
  private fun publish(context: Context, from: Sender, face: Bitmap): Boolean {
    return runCatching {
      val open = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return false
      val icon = IconCompat.createWithBitmap(face)
      val person =
        androidx.core.app.Person.Builder().setKey(from.key).setName(from.name).setIcon(icon).build()
      val shortcut =
        ShortcutInfoCompat.Builder(context, from.key)
          // The system writes this label over the notification's title.
          .setShortLabel(from.workspace ?: from.name)
          .setLongLived(true)
          .setPerson(person)
          .setIcon(icon)
          .setIntent(open)
          .setLocusId(LocusIdCompat(from.key))
          .build()
      ShortcutManagerCompat.pushDynamicShortcut(context, shortcut)
      true
    }.getOrDefault(false)
  }
}
