import { useChannelCall } from "@agenteschat/client";
import { callOffices, type OfficeView, officeWalks, type Walk } from "@agenteschat/ui/camera/office";
import { useMemo } from "react";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { useCallState } from "./CallProvider";

/**
 * The shared office an agent sits in during this tab's call, for its camera: its desk, the walks on, who speaks, on
 * the call's clock. Null for an agent in its own room. Every selection here is a string, so a tile renders again only
 * when the office itself changes, not on every face event.
 */
export function useOfficeView(identity: string): OfficeView | null {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const channelId = useCallState((s) => s.channelId);
  const startedAt = useCallState((s) => s.startedAt);
  const call = useChannelCall(org.id, channelId, Boolean(channelId));
  const scenes = useCallState((s) =>
    s.members
      .filter((m) => m.kind === "agent")
      .map((m) => `${m.identity}=${m.scene ?? ""}`)
      .join(","),
  );
  const walkKey = useCallState((s) => JSON.stringify(officeWalks(s.faces)));
  const speakingKey = useCallState((s) =>
    s.members
      .filter((m) => m.speaking || m.activity === "speaking")
      .map((m) => m.identity)
      .join(","),
  );
  const offices = call?.participants
    .map((p) => (p.kind === "agent" && p.office ? `${p.id}:${p.office}` : ""))
    .join(",");
  const seats = useMemo(() => {
    const groups = new Map(
      (offices ?? "")
        .split(",")
        .filter(Boolean)
        .map((x) => x.split(":") as [string, string]),
    );
    return callOffices(
      scenes
        .split(",")
        .filter(Boolean)
        .map((x) => {
          const [who, scene] = x.split("=") as [string, string];
          const agent = dir.anyAgent(who.slice(2));
          return {
            identity: who,
            office: groups.get(who.slice(2)),
            scene: scene || agent?.cameraScene,
            color: lookOf(agent)?.color ?? "sky",
          };
        }),
    );
  }, [scenes, offices, dir]);
  const walks = useMemo(() => JSON.parse(walkKey) as Walk[], [walkKey]);
  const speaking = useMemo(() => new Set(speakingKey.split(",").filter(Boolean)), [speakingKey]);
  const seat = seats.get(identity);
  const clock0 = startedAt ? Date.parse(startedAt) : 0;
  return useMemo(() => (seat ? { ...seat, walks, clock0, speaking } : null), [seat, walks, clock0, speaking]);
}
