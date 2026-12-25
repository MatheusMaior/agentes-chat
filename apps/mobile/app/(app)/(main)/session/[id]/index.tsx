import { useLocalSearchParams } from "expo-router";
import { SessionScreen } from "@/features/coding/session/SessionScreen";
import { isSafeId } from "@/features/shared/logic";
import { LandOn } from "@/ui/navigation";

/**
 * A coding app's session (ADR 0320): `?review=1` at what changed, `?at=<step>` at that step, `?still=1` to look at
 * only, `?channel=<id>&thread=<id>` the thread it was started from.
 */
export default function CodingSessionRoute() {
  const { id, review, at, still, channel, thread } = useLocalSearchParams<{
    id: string;
    review?: string;
    at?: string;
    still?: string;
    channel?: string;
    thread?: string;
  }>();
  if (!isSafeId(id)) return <LandOn href="/" />;
  return (
    <SessionScreen
      key={id}
      id={id}
      opened={{
        review: review === "1",
        at: at && /^\d+$/.test(at) ? Number(at) : undefined,
        readOnly: still === "1",
        thread: isSafeId(channel) && isSafeId(thread) ? { channelId: channel, rootId: thread } : null,
      }}
    />
  );
}
