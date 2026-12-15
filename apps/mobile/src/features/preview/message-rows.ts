import type { Message } from "@agenteschat/client";
import { runPosition } from "@agenteschat/client/lib/chat";
import type { ChatStyle } from "@agenteschat/client/lib/chat-look";
import { buildRows } from "../chat/logic";

/** Use the same bylines, neighbours and corners as the timeline, even in a short measuring walk. */
export function previewRows(messages: Message[], style: ChatStyle) {
  return buildRows(messages, undefined, style).flatMap((row) =>
    row.kind === "message"
      ? [
          {
            message: row.message,
            grouped: row.grouped,
            above: row.above,
            run: runPosition(row.grouped, Boolean(row.continued)),
          },
        ]
      : [],
  );
}
