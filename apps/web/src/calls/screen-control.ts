import { desktopMode, useBrowserHandoffMutations, useChannelCall, useDesktopStatus } from "@agenteschat/client";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { errorText } from "@agenteschat/client/lib/errors";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useCallState } from "./CallProvider";

/**
 * Control of an agent's computer from its tile (ADR 0298). `on`: its live screen is up on a tile that may drive it, so
 * never the small window's or the recording's, which only watch.
 */
export function useScreenControl(
  member: Pick<CallMember, "kind" | "id">,
  { on, main }: { on: boolean; main: boolean },
) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const callId = useCallState((s) => s.callId);
  const channelId = useCallState((s) => s.channelId);
  const call = useChannelCall(org.id, member.kind === "agent" ? channelId : null);
  // Absent from a server that shares no control: there the others would lose the screen.
  const by = call?.participants.find((p) => p.kind === "agent" && p.id === member.id)?.controlledBy;
  // Read alone: the live view on the tile asks for it.
  const status = useDesktopStatus(org.id, member.id, { enabled: false }).data;
  const { takeover, done } = useBrowserHandoffMutations(org.id);
  const mine = on && main && status !== undefined && desktopMode(status, me.user.id) === "control";
  const handoff = mine ? (status.handoff ?? null) : null;
  const pending = takeover.isPending || done.isPending;
  const failed = (error: unknown) => {
    const { status: http, code } = error as { status?: number; code?: string };
    toast.show(
      http === 409 && !code?.startsWith("call.") ? t("browser.live.notInControl") : errorText(t, error),
      "error",
    );
  };
  // Free, or in someone else's hands from this same call: whoever may drive it takes it over from them.
  const from = by && by !== me.user.id ? by : null;
  const may =
    on &&
    callId !== null &&
    status?.canControl === true &&
    !status.held &&
    (from
      ? status.controllerUserId === from && status.controlShared === true
      : by === null && !status.controllerUserId);
  return {
    /** Who is in control of it from this call, if anyone. */
    by: by ?? null,
    /** This person is, on this tile. */
    mine,
    /** The others see what they do there (false: a control taken outside the call, or of their own seat of the right hand). */
    shared: handoff !== null && handoff.callId === callId,
    pending,
    take:
      may && callId !== null
        ? () => {
            if (pending) return;
            takeover.mutate(
              { agentId: member.id, screen: "desktop", callId, ...(from ? { from } : {}) },
              { onError: failed },
            );
          }
        : null,
    handBack: handoff
      ? {
          label: t(handoff.kind === "ask" ? "browser.inCard.done" : "browser.inCard.handBack"),
          run: () => {
            if (!pending) done.mutate(handoff.id, { onError: failed });
          },
        }
      : null,
  };
}
