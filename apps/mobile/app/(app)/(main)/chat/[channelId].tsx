import { useChannels, useDms } from "@agenteschat/client";
import { type ErrorBoundaryProps, useIsPreview, useLocalSearchParams } from "expo-router";
import { Platform } from "react-native";
import { ChatScreen } from "@/features/chat/ChatScreen";
import { chatHref } from "@/features/links/logic";
import { useRememberPlace } from "@/features/me/useStart";
import { isSafeId } from "@/features/shared/logic";
import { ScreenError } from "@/features/shared/ScreenError";
import { useOrgId } from "@/providers/org";
import { useConversationUnder, useSettleStill } from "@/ui/navigation";
import { PeekPlate } from "@/ui/PeekPlate";

/** A conversation that breaks while drawing shows what happened in its own screen; back still goes back. */
export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <ScreenError {...props} />;
}

/**
 * Back from a thread reached from elsewhere (Threads, a notification) goes to its conversation. A task's or a
 * file's has none to go to. Only a thread needs both lists, and later activity elsewhere needn't redraw the chat.
 */
function ThreadParent({ channelId, threadId }: { channelId: string; threadId: string }) {
  const orgId = useOrgId();
  const channels = useChannels(orgId).data;
  const dms = useDms(orgId).data;
  const listed = channels?.some((c) => c.id === channelId) || dms?.some((d) => d.channelId === channelId);
  useConversationUnder(channelId, listed ? threadId : null);
  return null;
}

/**
 * A conversation (deep link `agenteschat://chat/<channelId>?thread=<rootId>`). `handoff=<id>`: an agent's
 * request for help in its browser, whose card opens in place, in control. `m=<id>`: open at that message. `end=1`: open
 * at its latest message, whatever "Abrir em" says (a tapped push). `still=1`: opened in place at launch (the start
 * screen, ADR 0108), without its slide.
 */
export default function ChatRoute() {
  const params = useLocalSearchParams<{
    channelId: string;
    thread?: string;
    handoff?: string;
    m?: string;
    end?: string;
    still?: string;
  }>();
  const { channelId, thread, handoff, m, end } = params;
  const preview = useIsPreview();
  const threadId = isSafeId(thread) ? thread : null;
  useSettleStill(params);
  // Where "Onde você parou" opens the next time the app starts (ADR 0108).
  useRememberPlace(chatHref(channelId, threadId));
  return (
    <PeekPlate>
      {threadId ? <ThreadParent channelId={channelId} threadId={threadId} /> : null}
      <ChatScreen
        key={`${channelId}:${thread ?? ""}`}
        channelId={channelId}
        threadId={threadId}
        pushed={Platform.OS === "ios" && !preview && !params.still}
        handoffId={isSafeId(handoff) ? handoff : null}
        focusId={isSafeId(m) ? m : null}
        openAtEnd={end === "1"}
      />
    </PeekPlate>
  );
}
