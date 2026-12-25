import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { AlbumScreen } from "@/features/files/AlbumScreen";
import { isSafeId } from "@/features/shared/logic";

/**
 * A message's pictures and videos one under the other, opened from its mosaic in the conversation:
 * `/album?files=<id>@<version>~i,…&r=<shapes>&at=<index>`, with the message it came on (`c` its conversation, `m` the
 * message, `t` its thread) for Reply and the lightbox's words (`albumRoute`).
 */
export default function AlbumRoute() {
  const { files, r, at, c, m, t } = useLocalSearchParams<{
    files?: string;
    r?: string;
    at?: string;
    c?: string;
    m?: string;
    t?: string;
  }>();
  const from = useMemo(
    () => (isSafeId(c) && isSafeId(m) ? { channelId: c, messageId: m, threadId: isSafeId(t) ? t : null } : null),
    [c, m, t],
  );
  return <AlbumScreen files={files} ratios={r} at={at} from={from} />;
}
