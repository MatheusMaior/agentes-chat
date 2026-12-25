import { useChannels, useDms, useLiveCalls } from "@agenteschat/client";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useCallState, useCalls } from "./CallProvider";

/** Opens a conversation by its channel: a DM at its own address, a channel at its. */
export function useOpenConversation() {
  const { org } = useOrg();
  const dms = useDms(org.id);
  const navigate = useNavigate();
  return useCallback(
    /** `file`: a live file to open beside it. `replace`: in place of this page in the history. */
    (channelId: string, file?: string, { replace = false }: { replace?: boolean } = {}) => {
      const search = (file ? { file } : {}) as never;
      const dm = dms.data?.find((d) => d.channelId === channelId);
      if (dm?.with.type === "agent")
        return void navigate({
          to: "/org/$orgId/dm/agent/$agentId",
          params: { orgId: org.id, agentId: dm.with.id },
          search,
          replace,
        });
      if (dm)
        return void navigate({
          to: "/org/$orgId/dm/person/$userId",
          params: { orgId: org.id, userId: dm.with.id },
          search,
          replace,
        });
      void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId }, search, replace });
    },
    [dms.data, navigate, org.id],
  );
}

/** Opens a call's own page: its tiles, with its chat or its people beside them. */
export function useOpenCall() {
  const { org } = useOrg();
  const navigate = useNavigate();
  return useCallback(
    /** `orgId`: the call's workspace, where it isn't the one on screen. */
    (channelId: string, orgId: string = org.id) =>
      void navigate({ to: "/org/$orgId/call/$channelId", params: { orgId, channelId } }),
    [navigate, org.id],
  );
}

/** Whether I am a guest in a conversation's call: in the call alone, never in the conversation, which I can't open. */
export function useIsGuest() {
  const { org } = useOrg();
  const live = useLiveCalls(org.id, Boolean(useCalls()?.available)).data;
  // My own call's too: once it ends, or takes me out, it is on no list.
  const mine = useCallState((s) => (s.guest ? s.channelId : null));
  return (channelId: string) => mine === channelId || Boolean(live?.some((c) => c.channelId === channelId && c.guest));
}

/** The conversation's name in a line: the DM's other side, the channel's name, or "Direct call" for a guest in it. */
export function useConversationName() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const isGuest = useIsGuest();
  const dms = useDms(org.id);
  const channels = useChannels(org.id);
  return (channelId: string | null) => {
    if (!channelId) return "";
    const dm = dms.data?.find((d) => d.channelId === channelId);
    const name = dm?.with.name ?? channels.data?.find((c) => c.id === channelId)?.name;
    return name ?? (isGuest(channelId) ? t("call.guestName") : "");
  };
}

/** Whether a conversation is a DM (its call is "Call with Ada"). */
export function useIsDm() {
  const { org } = useOrg();
  const dms = useDms(org.id);
  return (channelId: string) => Boolean(dms.data?.some((d) => d.channelId === channelId));
}
