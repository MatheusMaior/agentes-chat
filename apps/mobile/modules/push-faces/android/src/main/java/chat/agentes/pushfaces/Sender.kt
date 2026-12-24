package chat.agentes.pushfaces

import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

/**
 * Who a push is from, as the server sends it in FCM's `sender` (`PushFrom`, packages/adapters/src/push.ts): their id
 * (the name of the face the app saved), their name, what they did besides speaking (`line`) and a person's photo at an
 * outside address. Null for a push from no one, or one that doesn't read as this.
 */
internal data class Sender(
  val id: String,
  val name: String,
  val line: String?,
  val photo: String?,
) {
  /** Their conversation's shortcut and locus: one per sender, whatever workspace or place they wrote from. */
  val key: String
    get() = "face:$id"

  companion object {
    private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")

    fun of(message: RemoteMessage): Sender? {
      val raw = message.data["sender"] ?: return null
      return runCatching {
        val json = JSONObject(raw)
        val id = json.optString("id")
        val kind = json.optString("kind")
        val name = json.optString("name").trim()
        if (!ID.matches(id) || (kind != "agent" && kind != "person") || name.isEmpty()) return null
        Sender(
          id = id,
          name = name.take(80),
          line = json.optString("line").trim().takeIf { it.isNotEmpty() }?.take(120),
          photo = json.optString("photo").takeIf { it.startsWith("https://") },
        )
      }.getOrNull()
    }
  }
}
