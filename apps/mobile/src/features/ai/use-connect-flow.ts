import { type Agent, keys, useAiStatus } from "@agenteschat/client";
import { ownsAgentMe } from "@agenteschat/client/lib/agent-owner";
import { aiStateOf, type ConnectWay, connectsPlanFor, connectWay } from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import type { AiSource } from "@agenteschat/client/lib/who-uses";
import { useIsFetching } from "@tanstack/react-query";
import { useEffect } from "react";
import { useOrg } from "@/providers/org";
import { router } from "@/ui/navigation";
import { useDirectory, useMeId } from "../shared/hooks";
import {
  addsAi,
  type ConnectAiAsk,
  type ConnectAiFlow,
  connectAiHref,
  type PushedPage,
  patchConnectAi,
  pickedFor,
  startsWith,
} from "./connect-flow";
import { useAnswer } from "./parts";
import { openWhoUses } from "./WhoUses";
import type { KeySaid } from "./who-uses";

/** What each page of "Conectar uma IA" reads: which way it opened, whom it is for, how it goes on and how it ends. */
export interface Flow {
  id: string;
  ask: ConnectAiAsk;
  way: ConnectWay;
  /** The one agent that waits for an AI: what is connected here goes on it, and the flow ends on it, in place. */
  one: Agent | undefined;
  /** On the sky: whom it is for, else the agents this person connects an AI for. */
  cast: readonly Agent[];
  /** Whether any of them has no AI. */
  asleep: boolean;
  /** An API key is the workspace's: only who manages keys adds one. */
  mayAddKey: boolean;
  /** The next page, pushed over this one: the system's back comes back here. */
  go: (next: PushedPage) => void;
  /** Every page of the flow goes, back to where it was opened from. */
  leave: () => void;
  /** Its agent has an AI now: the message it was opened from is answered. */
  answer: () => void;
  /** An AI with nobody on it yet: "Quem usa?" takes the flow's place, whom it was for checked. */
  added: (source: AiSource, said?: readonly KeySaid[]) => void;
}

/** The flow as a page `depth` pages deep reads it; null until the agents and their AI say which way it opens. */
export function useFlow(id: string, { ask, opened: kept }: ConnectAiFlow, depth: number): Flow | null {
  const { orgId, org } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const status = useAiStatus(orgId);
  const answer = useAnswer(ask.from);
  const adds = addsAi(ask);
  const named = ask.agentId ? dir.agentById.get(ask.agentId) : undefined;
  // One just made is on its way into the list being read.
  const reading = useIsFetching({ queryKey: keys.agents(orgId), exact: true }) > 0;
  const coming = ask.agentId !== undefined && !named && reading;
  const asleep = (agentId: string) => (aiStateOf(status.data, agentId) ?? "no_ai") === "no_ai";
  const waiting = ask.agentId ? [] : dir.agents.filter((a) => (ownsAgentMe(a, meId) || isRightHand(a)) && asleep(a.id));
  const picked = pickedFor(ask).flatMap((agentId) => dir.agentById.get(agentId) ?? []);
  const opened = kept ?? {
    way: connectWay({ adds, one: named, waits: waiting.length > 0 }, meId, org),
    agentIds: (named ? [named] : adds ? picked : waiting).map((a) => a.id),
  };
  const known = kept !== null || !(dir.loading || status.isPending || coming);
  useEffect(() => {
    if (known && !kept) patchConnectAi(id, { opened });
  });
  if (!known) return null;
  const asked = opened.agentIds.flatMap((agentId) => dir.agentById.get(agentId) ?? []);
  const cast = asked.length > 0 ? asked : dir.agents.filter((a) => connectsPlanFor(a, meId));
  const leave = () => router.dismiss(depth);
  return {
    id,
    ask,
    way: opened.way,
    one: opened.way === "connect" && asked.length === 1 ? asked[0] : undefined,
    cast,
    asleep: cast.some((a) => asleep(a.id)),
    mayAddKey: can(org, "manage_credentials"),
    go: (next) => router.push(connectAiHref(id, depth + 1, next) as never),
    leave,
    answer,
    added: (source, said) => {
      // "Quem usa?" answers what "Mudar IA" asked: that screen goes too.
      router.dismiss(picked.length > 0 ? depth + 1 : depth);
      openWhoUses(source, startsWith(ask), { from: ask.from, said });
    },
  };
}
