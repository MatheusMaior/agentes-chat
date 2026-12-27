package chat.agentes.pushfaces

import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

/**
 * Who a push is from, as the server sends it in FCM's `sender` (`PushFrom`, packages/adapters/src/push.ts): their id
 * (the name of the face the app saved), their name, what they did besides speaking (`line`) and a person's photo at an
 * outside address. With it, the workspace it came from (`workspace`, FCM's `subtitle`; addendum of 2026-12-23), which
 * the server names only on a phone that hears more than one, and that workspace's id (`orgId` in the push's data).
 * Null for a push from no one, or one that doesn't read as this.
 */
internal data class Sender(
  val id: String,
  val agent: Boolean,
  val name: String,
  val line: String?,
  val photo: String?,
  val workspace: String?,
  val orgId: String?,
) {
  /**
   * Their conversation's shortcut and locus: one per sender, whatever place they wrote from, and one per workspace
   * where it is named, since the shortcut's label is the notification's title.
   */
  val key: String
    get() = if (workspace == null) "face:$id" else "face:${orgId ?: workspace}/$id"

  companion object {
    private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")

    fun of(message: RemoteMessage): Sender? = of(message.data)

    fun of(data: Map<String, String>): Sender? {
      val raw = data["sender"] ?: return null
      return runCatching {
        val json = JSONObject(raw)
        val id = json.optString("id")
        val kind = json.optString("kind")
        val name = json.optString("name").trim()
        if (!ID.matches(id) || (kind != "agent" && kind != "person") || name.isEmpty()) return null
        Sender(
          id = id,
          agent = kind == "agent",
          name = name.take(80),
          line = json.optString("line").trim().takeIf { it.isNotEmpty() }?.take(120),
          photo = json.optString("photo").takeIf { it.startsWith("https://") },
          workspace = data["subtitle"]?.trim()?.takeIf { it.isNotEmpty() }?.take(80),
          orgId = data["body"]?.let { JSONObject(it).optString("orgId") }?.takeIf { ID.matches(it) },
        )
      }.getOrNull()
    }
  }
}
