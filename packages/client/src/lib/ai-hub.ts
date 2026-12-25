import { planState } from "@agenteschat/ui/plan-state";
import type { TFunction } from "i18next";
import type { Agent, AiHub, AiHubAccount, AiHubKey, AiStatus, MachineAccount, PlanUsage } from "../api/types";
import { newestUsage, offersSignInAgain } from "./ai-accounts";
import { hubAccountsInOrder } from "./ai-choice";
import { aiStateOf, connectsPlanFor } from "./no-ai";
import { isRightHand } from "./right-hand";

/*
 * "IA e uso" › Contas, the same on the web and the phone: the order of its list, and what on it needs a press.
 */

/** The login that speaks for an account: the one shared by its agents, else its first. */
export const leadLogin = <A extends MachineAccount>(logins: readonly A[]): A =>
  logins.find((l) => l.shared === true) ?? (logins[0] as A);

/** Who thinks with an account, on any of its logins. */
export const accountAgentIds = (logins: readonly Pick<AiHubAccount, "usedByIds">[]): string[] => [
  ...new Set(logins.flatMap((l) => l.usedByIds ?? [])),
];

/**
 * Who thinks with a key now. The server lists on it every agent that holds it, and one moved to a plan keeps its key for
 * when the plan ends: it thinks with the plan, so it isn't here. One not among `agents` is as the server has it.
 */
export function keyAgents(
  key: Pick<AiHubKey, "usedBy">,
  agents: readonly Pick<Agent, "id" | "brain">[],
): { id: string; name: string }[] {
  const onPlan = new Set(agents.flatMap((a) => (a.brain && a.brain.kind !== "model" ? [a.id] : [])));
  return (key.usedBy ?? []).filter((a) => !onPlan.has(a.id));
}

/** Every account's logins, the viewer's own first, each side by maker and then in the order of use. */
export const hubBlocks = (accounts: readonly AiHubAccount[], viewerId: string): AiHubAccount[][] =>
  hubAccountsInOrder(accounts, viewerId).sort((x, y) => Number(leadLogin(y).mine) - Number(leadLogin(x).mine));

/**
 * The button at the end of an AI's row: how many agents use it, else "Add agents"; it opens "Quem usa?" on it. `usable`
 * false: it can take no agent now (signed out, only its owner's), so with nobody on it there is nothing to open.
 */
export function usesButton(
  t: TFunction,
  o: { name: string; count: number; usable: boolean },
): { label: string; said: string } | null {
  if (o.count === 0 && !o.usable) return null;
  const label = o.count > 0 ? t("aiFlow.agents", { count: o.count }) : t("aiFlow.addAgents");
  return { label, said: `${t("aiFlow.who", { name: o.name })} ${label}` };
}

export interface HubNotes {
  /** Signed out while its agents wait for it, and the viewer's own to sign in again. */
  out: AiHubAccount | null;
  /**
   * At its limit, and the viewer's account on that computer its agents can go to: one of the same maker, where each
   * keeps its model, then the one with the most room.
   */
  full: { account: AiHubAccount; usage: PlanUsage; agentIds: string[]; free: AiHubAccount | null } | null;
}

/**
 * What needs a press on an account some agent uses: the first signed out, the first at its limit. `only`: on that
 * account alone (one of `blocks`), for its own row.
 */
export function hubNotes(
  blocks: readonly (readonly AiHubAccount[])[],
  now = Date.now(),
  only?: readonly AiHubAccount[],
): HubNotes {
  const views = blocks.map((logins) => {
    const usage = newestUsage(logins);
    return {
      logins,
      account: leadLogin(logins),
      agentIds: accountAgentIds(logins),
      usage,
      plan: usage ? planState(usage, now) : null,
      again: logins.some(offersSignInAgain),
    };
  });
  const used = views.filter((v) => v.agentIds.length > 0 && (!only || v.logins === only));
  const out = used.find((v) => v.account.mine && v.account.status !== "active" && v.again)?.account ?? null;
  const full = used.find((v) => v.account.status === "active" && v.plan?.state === "limited");
  if (!full?.usage) return { out, full: null };
  const far = (a: AiHubAccount) =>
    Number(a.kind !== full.account.kind || (a.provider ?? null) !== (full.account.provider ?? null));
  const [free] = views
    .filter(
      ({ account: a, plan }) =>
        a !== full.account &&
        a.mine &&
        a.machineId === full.account.machineId &&
        a.status === "active" &&
        !a.hold &&
        a.rights.canUse &&
        plan?.state !== "limited",
    )
    .sort((x, y) => far(x.account) - far(y.account) || (x.plan?.used ?? 101) - (y.plan?.used ?? 101));
  return {
    out,
    full: { account: full.account, usage: full.usage, agentIds: full.agentIds, free: free?.account ?? null },
  };
}

/**
 * The viewer's agents with no AI, and whom choosing one is for: the team's right hand thinks with each person's own
 * AI, so it is asked alone, once the others have theirs. Those whose account is signed out and the viewer's to sign in
 * again wait for that: the account's own row has them, with its way back (`hubNotes`).
 */
export function idleAgents(
  agents: readonly Agent[],
  status: AiStatus | undefined,
  viewerId: string,
): { idle: Agent[]; asked: Agent[] } {
  const back = new Set(
    (status?.agents ?? []).flatMap(({ agentId, signedOut: out }) =>
      out && !out.hold && out.ownerUserId === viewerId ? [agentId] : [],
    ),
  );
  const idle = agents.filter(
    (a) => connectsPlanFor(a, viewerId) && aiStateOf(status, a.id) === "no_ai" && !back.has(a.id),
  );
  const others = idle.filter((a) => !isRightHand(a));
  return { idle, asked: others.length > 0 ? others : idle };
}

/** Whether something here can already think for them: an account the viewer may use, or an API key. */
export const hubHasAi = (hub: Pick<AiHub, "accounts" | "keys">): boolean =>
  hub.keys.length > 0 || hub.accounts.some((a) => a.status === "active" && a.rights.canUse);
