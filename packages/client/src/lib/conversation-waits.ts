import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useApi } from "../api/context";
import { dmsQuery, useApprovals, useChannelsPick, useThreadInfo, useWaitingOnMe } from "../api/queries";
import type { Channel, ChannelMember, DirectMessage, ThreadInfo } from "../api/types";
import { threadTitle } from "./threads";
import { type ConversationApproval, type ConversationWait, conversationAgents, waitingAway } from "./waiting";

// Ignore changes to unread counts and last messages elsewhere in the workspace.
const memberChannels = (channels: Channel[]) => channels.filter((c) => c.isMember).map((c) => [c.id, c.name] as const);
const myDms = (dms: DirectMessage[]) => dms.map((d) => [d.channelId, null] as const);

/** One view for both composers, backed by the live inbox and approval caches. */
export function useConversationWaits(
  orgId: string,
  {
    channelId,
    threadId,
    members,
    dmAgentId,
    thread,
    loaded,
    loading,
  }: {
    channelId: string;
    threadId: string | null;
    members?: readonly ChannelMember[];
    dmAgentId?: string | null;
    thread?: ThreadInfo;
    loaded: ReadonlySet<string>;
    loading: boolean;
  },
) {
  const items = useWaitingOnMe(orgId).data?.items;
  const approvals = useApprovals(orgId).data;
  const channels = useChannelsPick(orgId, memberChannels);
  const dms = useQuery({ ...dmsQuery(useApi(), orgId), select: myDms }).data;
  const origins = useMemo(() => new Map([...(channels ?? []), ...(dms ?? [])]), [channels, dms]);
  const agents = useMemo(
    () => conversationAgents(threadId ? undefined : members, dmAgentId, thread),
    [threadId, members, dmAgentId, thread],
  );

  // Let a deadline pass even if the server's expiry event hasn't arrived. Only one timer, never polling.
  const [now, setNow] = useState(Date.now);
  const deadline = useMemo(() => {
    let next = Infinity;
    for (const a of approvals ?? []) {
      if (a.status !== "pending" || !a.canDecide || !a.messageId || loaded.has(a.messageId)) continue;
      if (a.channelId !== channelId && !agents.has(a.agentId)) continue;
      const end = Date.parse(a.expiresAt);
      if (end > now && end < next) next = end;
    }
    return next;
  }, [approvals, channelId, agents, loaded, now]);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      const left = deadline - Date.now();
      if (left > 0) timer = setTimeout(wait, Math.min(2_147_483_647, left));
      else setNow(Date.now());
    };
    wait();
    return () => clearTimeout(timer);
  }, [deadline]);

  const { waitingHere, approvalsAway } = useMemo(() => {
    // Until the first page arrives, even a local question looks like it needs a shortcut to another
    // conversation. Don't show that link (or a second approval) while opening the destination.
    if (loading) return { waitingHere: [], approvalsAway: [] };
    const waits = waitingAway(items, channelId, threadId, loaded, {
      agents,
      channels: origins,
      approvals,
      now: Math.max(now, Date.now()),
    });
    // The dock owns the actionable cards. Everything else keeps its link in the activity line.
    const approvalsAway = waits.filter((w): w is ConversationApproval => Boolean(w.review && w.source.messageId));
    return { waitingHere: waits.filter((w) => !w.review), approvalsAway };
  }, [items, channelId, threadId, loaded, agents, origins, approvals, now, loading]);
  return { waitingOnMe: items, waitingHere, approvalsAway };
}

/**
 * Read only the thread the visible link opens. The thread list supplies the title while the read is in flight. `gone`:
 * `threadTitle`'s.
 */
export function useWaitOrigin(orgId: string, wait: ConversationWait | undefined, dmLabel: string, gone?: string) {
  const info = useThreadInfo(orgId, wait?.fromThread);
  const title =
    info.data && !info.isError && info.data.channelId === wait?.source.channelId
      ? threadTitle(info.data, undefined, gone)
      : "";
  const channel = wait?.fromChannel;
  return [channel === null ? dmLabel : channel ? `#${channel}` : "", title].filter(Boolean).join(" · ");
}

/** Keep a chosen card in view through live updates. If it ends, go back to the first remaining request. */
export function useWaitSelection(waits: readonly ConversationWait[]) {
  const [selected, setSelected] = useState<string>();
  const index = Math.max(
    0,
    waits.findIndex((w) => w.source.messageId === selected),
  );
  const next = waits[index + 1] ?? waits[0];
  return {
    current: waits[index],
    next: waits.length > 1 ? () => setSelected(next?.source.messageId) : undefined,
  };
}
