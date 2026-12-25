import type { TFunction } from "i18next";
import type {
  AccountReleaseResult,
  Agent,
  AgentBrain,
  AgentSetup,
  AgentSetupResult,
  AiComputer,
  AiHub,
  AiHubAccount,
  AiHubKey,
  MachineAccountKind,
  PlanAccountInfo,
  PlanAccountUsage,
} from "../api/types";
import { changes, setupResultLine, withComputer } from "./agent-setup";
import { ownSignInLower, runsFreeModels } from "./ai-accounts";
import { accountShortInLine, accountShortName, aiChoiceSetup } from "./ai-choice";
import { brainLine } from "./brain";
import { errorText } from "./errors";
import { planLabel, planMark, planOfAccount } from "./no-ai";
import { accountName } from "./plan-usage";
import { planOf, planReplies } from "./plans";
import { AUTO, apiModelName, makerName } from "./providers";
import { isRightHand } from "./right-hand";

/*
 * "Quem usa esta IA?", the one list that puts agents on an AI account or an API key and takes them off it (web and
 * phone): the last step of adding an AI, an account's Agentes and "Usar em mais agentes" are all this list.
 */

/** The AI the list is about: a plan's account (any of its logins), an API key, or a computer's own sign-in. */
export type AiSource = { account: string } | { key: string } | { own: { machineId: string; kind: MachineAccountKind } };

/** The same AI once found: what the list names and puts agents on. */
export type WhoAi = { account: AiHubAccount } | { key: AiHubKey } | { own: PlanAccountInfo };

/**
 * OpenCode's free models on a computer where no agent uses them yet, for the list to name and put agents on: the usage
 * views tell of a computer's own sign-in only once one does. Null where they don't run.
 */
export const freeModelsOn = (c: AiComputer | undefined): PlanAccountUsage | null =>
  c && runsFreeModels(c)
    ? {
        key: `${c.machineId}:opencode:computer`,
        machineId: c.machineId,
        machineName: c.name,
        kind: "opencode",
        accountId: null,
        label: null,
        plan: null,
        provider: null,
        ownerName: null,
        mine: c.mine,
        email: null,
        signedOut: false,
        usage: null,
        agents: [],
        monthTokens: 0,
      }
    : null;

/** OpenCode's free models: nobody's sign-in, so nobody's plan. */
const isFree = (ai: WhoAi | PlanAi) => "own" in ai && ai.own.kind === "opencode";

/**
 * Who starts checked besides the agents already on it: `idle`, the ones with no AI yet (an AI just added); ids, the
 * agents the flow was opened for; none.
 */
export type WhoStart = "idle" | "none" | readonly string[];

/** From this many agents the list has a search. */
export const WHO_SEARCH_FROM = 9;

/** One agent of the list. */
export interface WhoRow {
  agent: Agent;
  /** It thinks with it now. */
  on: boolean;
  checked: boolean;
  /** Its check can't change: the line says why (or that it already uses it, where nothing takes it off). */
  fixed: boolean;
  /** What putting it on would do (the server's preview). */
  into?: AgentSetupResult;
  /** Where it goes when taken off (the server's preview). */
  out?: AccountReleaseResult;
}

export interface WhoInput {
  agents: readonly Agent[];
  on: ReadonlySet<string>;
  into: ReadonlyMap<string, AgentSetupResult>;
  out: ReadonlyMap<string, AccountReleaseResult>;
  /** An account's agents can come off it; a key's and an own sign-in's move by picking another AI. */
  releases: boolean;
  start: WhoStart;
  /** The agents with no AI at all. */
  idle: ReadonlySet<string>;
  /** What the person checked; null: still as it opened. */
  picked: ReadonlySet<string> | null;
}

/** It takes the AI itself, not the rest of the setup on an account it keeps. */
const takesIt = (r: AgentSetupResult | undefined) => !!r && changes(r) && !r.keeps;

/**
 * The rows: the agents on it first, then the ones that start checked (what the button would do is in sight as it opens),
 * then the others that can take it, then the ones that can't, each in the order given. A check never moves its row.
 */
export function whoRows(o: WhoInput): WhoRow[] {
  const starts = (id: string) =>
    o.start === "none" ? false : o.start === "idle" ? o.idle.has(id) : o.start.includes(id);
  const rows = o.agents.map((agent): WhoRow => {
    const { id } = agent;
    const into = o.into.get(id);
    const out = o.out.get(id);
    const on = o.on.has(id);
    const fixed = on ? !o.releases || out?.status !== "moved" : !takesIt(into);
    const checked = fixed ? on : o.picked ? o.picked.has(id) : on || starts(id);
    return { agent, on, checked, fixed, ...(into ? { into } : {}), ...(out ? { out } : {}) };
  });
  const rank = (r: WhoRow) => (r.on ? 0 : r.fixed ? 3 : starts(r.agent.id) ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b));
}

/** "Selecionar todos" over the rows shown: its check, how many are checked and out of how many it can reach. */
export function whoAll(rows: readonly WhoRow[]): {
  checked: boolean | "indeterminate";
  count: number;
  total: number;
  /** Some row's check can change. */
  free: boolean;
} {
  const reach = rows.filter((r) => r.on || !r.fixed);
  const count = reach.filter((r) => r.checked).length;
  return {
    checked: reach.length > 0 && count === reach.length ? true : count > 0 ? "indeterminate" : false,
    count,
    total: reach.length,
    free: reach.some((r) => !r.fixed),
  };
}

/** The checks after "Selecionar todos" on the rows shown, the others left as they are. */
export function whoSetAll(rows: readonly WhoRow[], shown: readonly WhoRow[], on: boolean): Set<string> {
  const next = new Set(rows.filter((r) => r.checked).map((r) => r.agent.id));
  for (const r of shown) {
    if (r.fixed) continue;
    if (on) next.add(r.agent.id);
    else next.delete(r.agent.id);
  }
  return next;
}

/** What Salvar does: the agents that go onto it and the ones that come off. */
export const whoChanges = (rows: readonly WhoRow[]) => ({
  added: rows.filter((r) => !r.on && r.checked).map((r) => r.agent.id),
  removed: rows.filter((r) => r.on && !r.checked).map((r) => r.agent.id),
});

/** The setup that puts an agent on it, each keeping how it thinks (`accountOnly`): the account, the sign-in or the key. */
export function whoSetup(ai: WhoAi): AgentSetup {
  if ("key" in ai) {
    const { id, isDefault } = ai.key;
    return { ...aiChoiceSetup({ brain: "model", key: isDefault ? null : id, model: AUTO }), accountOnly: true };
  }
  const at = "own" in ai ? { ...ai.own, id: null } : ai.account;
  const { kind: brain, id: account, machineId } = at;
  return { ...aiChoiceSetup({ brain, account, machineId, model: null }), accountOnly: true };
}

/**
 * Its name, and the same name inside a sentence ("Quem usa a conta que os seus agentes dividem?"): an account with no
 * name goes by its maker there ("Quem usa Claude?").
 */
export function whoName(t: TFunction, ai: WhoAi): { title: string; inline: string } {
  if ("key" in ai) return { title: ai.key.label, inline: ai.key.label };
  if ("own" in ai) {
    const title = accountName(t, ai.own);
    return { title, inline: ai.own.mine || isFree(ai) ? ownSignInLower(t, ai.own.kind) : title };
  }
  return { title: accountShortName(t, ai.account), inline: accountShortInLine(t, ai.account) };
}

/** What an agent thinks with, as every "IA e uso" list says it. */
export interface AgentAi {
  /** `ProviderLogo`'s id; null with no AI, or a maker not known. */
  mark: string | null;
  /** "Trabalho", "ChatGPT", "Chave da Ana", "Sem IA". */
  name: string;
  /** With its maker before it where the name doesn't say it: "Claude · Trabalho". */
  text: string;
  none?: true;
  account?: AiHubAccount;
  key?: AiHubKey;
}

/** The hub's account an agent thinks with, by its logins. */
const accountOfAgent = (hub: AiHub | null | undefined, agentId: string) =>
  hub?.accounts.find((a) => a.usedByIds?.includes(agentId));

const withMaker = (maker: string | null, name: string) =>
  !maker || name.toLowerCase().includes(maker.toLowerCase()) ? name : `${maker} · ${name}`;

/** On a plan: its account by name, else what is known of it (`said`), else the plan. */
function planAi(
  t: TFunction,
  at: Parameters<typeof planOfAccount>[0],
  account: AiHubAccount | undefined,
  said?: string | null,
): AgentAi {
  const plan = planOfAccount(at);
  const name = account ? whoName(t, { account }).inline : (said ?? planLabel(t, plan));
  return { mark: planMark(plan), name, text: withMaker(planLabel(t, plan), name), ...(account ? { account } : {}) };
}

const keyAi = (key: Pick<AiHubKey, "provider" | "label">): AgentAi => ({
  mark: key.provider,
  name: key.label,
  text: withMaker(makerName(key.provider), key.label),
});

/**
 * What the team's right hand thinks with for the viewer (`view`, their own): the AI they chose for it, else the
 * workspace's while it answers them. "Sua IA" until that is known.
 */
export function handAi(t: TFunction, hub: AiHub | null | undefined, view: AgentBrain | undefined): AgentAi {
  if (view && view.brain !== "model") {
    const account = hub?.accounts.find((a) => a.id === view.account);
    return planAi(t, { kind: view.brain, provider: account?.provider ?? null }, account);
  }
  const ai = view?.workspaceAi;
  if (ai?.key) return keyAi(ai.key);
  if (ai && ai.brain !== "model" && ai.servesYou) return planAi(t, { kind: ai.brain, provider: null }, undefined);
  return { mark: null, name: t("aiFlow.yours"), text: t("aiFlow.yours") };
}

/** An agent's AI by name: its account, its computer's own sign-in, its API key, or none. */
export function agentAi(
  t: TFunction,
  hub: AiHub | null | undefined,
  agent: Pick<Agent, "id" | "brain" | "model">,
  o: { idle: boolean; modelLabel?: string | undefined; maker?: string | undefined },
): AgentAi {
  const { brain } = agent;
  if (brain && brain.kind !== "model") {
    const at = { kind: brain.kind, provider: brain.provider ?? null };
    return planAi(t, at, accountOfAgent(hub, agent.id), brain.account);
  }
  if (o.idle) return { mark: null, name: t("aiFlow.none"), text: t("aiFlow.none"), none: true };
  const key = hub?.keys.find((k) => k.usedBy?.some((u) => u.id === agent.id));
  if (key) return { ...keyAi(key), key };
  const name = brainLine(t, brain, apiModelName(t, agent.model, o.modelLabel, o.maker)).text;
  return { mark: brain?.maker ?? o.maker ?? null, name, text: name };
}

/** The plan an AI is on: its account, or a computer's own sign-in by what its row says. */
export type PlanAi = { account: AiHubAccount } | { own: Pick<PlanAccountInfo, "kind" | "plan" | "provider"> };

/** Whom the agents put on a plan answer, the one line over them (`whoAnswers`). */
interface WhoAnswers {
  /** They answer whoever may talk to them; else only their own owner. */
  on: boolean;
  line: string;
  /** The words that change it, where the viewer may do it here. */
  action: string | null;
  /** What the plan's terms say about it, for the line's ⓘ (`about` names it); null with no plan (free models). */
  about: string;
  text: string | null;
}

/**
 * Whom the agents going onto a plan answer there (ADR 0059 §5), for every list that puts several on one: a new account
 * answers only each agent's own owner until someone opens it to the team, here on the viewer's own account, else in its
 * "Quem os agentes atendem". Null once an account is set for more people. `opened`: it was opened from this list, so
 * the line stays, with the way back.
 */
export function whoAnswers(
  t: TFunction,
  o: { ai: PlanAi; agents: readonly Pick<Agent, "ownerUserId" | "builtin">[]; meId: string; opened: boolean },
): WhoAnswers | null {
  const account = "account" in o.ai ? o.ai.account : null;
  const at = "own" in o.ai ? o.ai.own : o.ai.account;
  const mode = account?.permissions.reply.mode ?? "owner";
  const on = mode === "everyone";
  if (mode !== "owner" && !(on && o.opened)) return null;
  // The team's right hand answers each person on their own AI: it says nothing here.
  const theirs = o.agents.some((a) => !isRightHand(a) && a.ownerUserId !== o.meId);
  const { about, text } = planReplies(t, {
    on,
    agent: null,
    brain: at.kind,
    plan: at.plan,
    ...(planOf(at.provider) ? { coding: planOf(at.provider) } : {}),
  });
  return {
    on,
    line: t(
      on
        ? "connectAi.team.audience.onAll"
        : theirs || isFree(o.ai)
          ? "aiFlow.eachOwner"
          : "connectAi.team.audience.offAll",
    ),
    action:
      account?.mine && account.rights.canReplyAll
        ? t(on ? "connectAi.team.audience.unshare" : "connectAi.team.audience.share")
        : null,
    about,
    text: isFree(o.ai) ? null : text,
  };
}

/** The one button's words: how many agents it goes to, or how many changes it saves once some come off. */
export const whoAction = (t: TFunction, o: { added: readonly string[]; removed: readonly string[] }): string =>
  o.removed.length > 0
    ? t("aiHub.detail.saveChanges", { count: o.added.length + o.removed.length })
    : o.added.length > 0
      ? t("agentPage.work.brain.copy.use", { count: o.added.length })
      : t("common.save");

/**
 * What saving it said: the agents that changed (with a way back), one alone by its name (`one`), and how many stayed
 * as they were, or why where that is the right hand alone (`refused`).
 */
export const whoSaid = (
  t: TFunction,
  o: {
    changed: number;
    missed: number;
    removed: readonly string[];
    name: string;
    one?: string | undefined;
    refused?: unknown;
  },
): { done: string | null; missed: string | null } => ({
  done:
    o.changed === 0
      ? null
      : o.removed.length > 0
        ? t("aiHub.detail.agentsSaved", { count: o.changed })
        : o.one
          ? t("aiAccounts.done.savedAgent", { agent: o.one, label: o.name })
          : t("agentPage.work.brain.copy.done", { count: o.changed, setup: o.name }),
  missed:
    o.missed === 0
      ? null
      : o.missed === 1 && o.refused
        ? errorText(t, o.refused)
        : t("agentPage.work.brain.copy.missed", { count: o.missed }),
});

/**
 * The line under an agent: what it thinks with now, where it goes, or why it can't; "" where its check says it all. The
 * team's right hand thinks with each person's own AI, checked or not (`hand`): on an account it is the viewer's choice
 * alone (`mine`), on a key it is for whoever has none (`rest`). It stays on the only AI there is, and with none chosen
 * it thinks with each person's own. On an account that is the workspace's for it, any agent's line.
 */
export function whoLine(
  t: TFunction,
  row: WhoRow,
  o: { now: string; hand?: "mine" | "rest" | undefined; owner?: string | undefined; uses?: string | undefined },
): string {
  const hand = isRightHand(row.agent);
  if (hand && o.hand === "mine" && row.fixed && row.out) return t("aiFlow.onlyAi");
  if (hand && o.hand && (row.on ? row.checked : !row.fixed))
    return t(o.hand === "rest" ? "aiFlow.onKey" : "aiFlow.onlyYou");
  if (row.on) {
    if (row.fixed && row.out) return t("aiHub.detail.cantMove");
    if (row.checked) return o.uses ?? (row.fixed ? t("aiFlow.uses") : "");
    const to = row.out?.to;
    return to?.kind === "account"
      ? t("aiHub.detail.movesTo", { name: to.name })
      : to?.kind === "own"
        ? t("aiHub.detail.movesOwn")
        : to?.kind === "api"
          ? t("aiHub.detail.movesApi")
          : t(to?.kind !== "none" ? "aiHub.detail.leaves" : hand ? "aiFlow.yours" : "aiFlow.none");
  }
  if (row.fixed && row.into) return setupResultLine(t, row.into, { now: o.now, owner: o.owner });
  return withComputer(t, row.into, o.now);
}
