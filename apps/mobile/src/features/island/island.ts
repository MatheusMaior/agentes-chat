import type { NotificationEvent } from "@agenteschat/client";
import { createIsland, type OnScreen, raisesIsland, settledBy } from "@agenteschat/client/lib/island";
import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { AppState } from "react-native";
import { openConversationNow } from "@/lib/push";

/**
 * The island on the phone (ADR 0071 §9): one list for the workspace on screen, fed by the socket
 * (`useUserEvents`) and drawn by `NoticeIsland` over the top of the current screen.
 */
export const island = createIsland();

/** How many screens in front are IA e uso's: its own, an account's, or the steps that sign one in again. */
let aiAccounts = 0;

/** This screen is IA e uso's (`on`): while it is in front, what its accounts already say there stays off the island. */
export function useAiAccountsOnScreen(on = true) {
  useFocusEffect(
    useCallback(() => {
      if (!on) return;
      aiAccounts += 1;
      island.opened({ aiAccounts: true });
      return () => {
        aiAccounts -= 1;
      };
    }, [on]),
  );
}

/**
 * A notification event, for the island: what was read, done or removed leaves it; something new shows while the app
 * is in front (in the background the push does), never for the place on screen.
 */
export function feedIsland(event: NotificationEvent) {
  const settled = settledBy(event);
  if (settled) island.settle(settled);
  if (event.type !== "notification.upserted" || AppState.currentState !== "active") return;
  const open = openConversationNow();
  const screens: OnScreen[] = [
    ...(open ? [{ channelId: open.channelId, threadId: open.threadId ?? null }] : []),
    ...(aiAccounts > 0 ? [{ aiAccounts: true as const }] : []),
  ];
  if (raisesIsland(event, screens)) island.arrive(event.notification);
}
