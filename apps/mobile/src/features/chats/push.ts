import { Platform } from "react-native";
import { slideListeners } from "@/agent/live";
import { noteChatPush, noteChatRoute, PERF_BENCH } from "@/lib/perf-bench";
import { openFromChatsHome } from "./home-push";

/** Show an accepted iPhone touch promptly while letting a scroll take the row first. */
export const chatPress = Platform.OS === "ios" ? { unstable_pressDelay: 40 } : {};

/** A confirmed tap, after a scroll or a long press has had its chance. Native transitionStart reaches JS
 * after the screen has been built, too late to keep avatar work out of that first render. Reuse the stack's
 * hold, including its timeout for a cancelled navigation. */
export function startChatPush(channelId: string) {
  if (PERF_BENCH) noteChatPush(channelId);
  slideListeners.transitionStart();
}

/** A tap on an existing DM or channel, including the same action on a measuring walk. */
export function openChatRow(channelId: string, followLink: () => void) {
  startChatPush(channelId);
  if (openFromChatsHome(channelId, PERF_BENCH ? noteChatRoute : undefined)) return;
  followLink();
}
