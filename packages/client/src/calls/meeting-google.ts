import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import { useMeetingGoogle } from "../api/queries";
import type { CallMeetingCard, CallRecapCard } from "./types";

/** Google's page for connecting the account Lodi knows me by in meetings; its answer changes nothing yet. */
export function useStartMeetingGoogle() {
  const api = useApi();
  return useMutation({
    mutationFn: (input: { orgId: string; returnTo?: string }) => api.meetingGoogle.start(input.orgId, input.returnTo),
    meta: { silent: true },
  });
}

export function useUnlinkMeetingGoogle() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.meetingGoogle.unlink(),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.meetingGoogle }),
  });
}

/** The calls of the meetings whose offer was closed here, gone before the server answers. */
const closedOffers = new Set<string>();
/** How long the card a meeting left may offer it. The server decides; an older card asks it nothing. */
const AFTER_MS = 7 * 24 * 3600_000;

/**
 * Connecting Google, offered on a Google Meet's cards: to who sent its link while Lodi is on it and can't know them
 * there, and for a week on the one it leaves. The server says to whom, and on which. `offered`: the line that offers it.
 */
export function useMeetingGoogleOffer(
  card: CallMeetingCard | CallRecapCard,
  orgId: string,
  me: string | null | undefined,
) {
  const api = useApi();
  const qc = useQueryClient();
  const { callId, endedAt } = card;
  const meeting = "meetingId" in card ? card : null;
  const live = meeting !== null && meeting.state !== "ended";
  const may =
    (meeting ? meeting.platform === "meet" : "outside" in card && card.outside === true) &&
    (live ? Boolean(me) && meeting.byUserId === me : Date.now() - Date.parse(endedAt ?? "") < AFTER_MS);
  const known = useMeetingGoogle(may).data;
  const open = may && known?.offer === true && !closedOffers.has(callId);
  const on = useQuery({
    queryKey: [...keys.meetingGoogle, orgId, callId, live],
    queryFn: () => api.meetingGoogle.offer(orgId, callId),
    enabled: open,
    // The recap that comes moves the offer to itself.
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  }).data?.on;
  const skip = useMutation({
    mutationFn: () => api.meetingGoogle.skip(orgId, callId),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.meetingGoogle }),
    // It is gone from the card already: a refusal changes nothing they see.
    meta: { silent: true },
  });
  return {
    offered:
      open && on === (meeting ? "meeting" : "recap")
        ? live
          ? ("meetingGoogle.offer" as const)
          : ("meetingGoogle.after" as const)
        : null,
    close: () => {
      closedOffers.add(callId);
      skip.mutate();
    },
  };
}
