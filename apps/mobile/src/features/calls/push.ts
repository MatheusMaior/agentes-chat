import type { ApiClient } from "@agenteschat/client";
import * as Notifications from "expo-notifications";
import type { TFunction } from "i18next";
import type { PushData } from "@/lib/push-payload";
import { callsApiOf } from "./api";
import { endRing } from "./rings";

/**
 * A call that rings this person (ADR 0298): the push's kind, and on an iPhone its category, whose buttons are Decline
 * (the call is told no, nothing opens) and Answer (the app opens on the call and answers it).
 */
export const RING_CATEGORY = "call_incoming";

export function registerCallActions(t: TFunction) {
  return Notifications.setNotificationCategoryAsync(RING_CATEGORY, [
    {
      identifier: "decline",
      buttonTitle: t("mobile.phoneCall.decline"),
      options: { opensAppToForeground: false, isDestructive: true },
    },
    { identifier: "answer", buttonTitle: t("mobile.phoneCall.answer"), options: { opensAppToForeground: true } },
  ]).catch(() => undefined);
}

/**
 * Decline pressed on a ringing call's notification: it stops ringing here, the server is told, and nothing opens. True
 * when it was that.
 */
export function runCallAction(api: ApiClient, orgId: string, d: PushData, action: string): boolean {
  if (d.kind !== RING_CATEGORY || !d.callId || action !== "decline") return false;
  endRing({ ringId: d.notificationId, callId: d.callId, orgId });
  void callsApiOf(api)
    .decline(orgId, d.callId)
    .catch(() => undefined);
  return true;
}
