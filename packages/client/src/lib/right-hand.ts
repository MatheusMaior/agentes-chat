import type { TFunction } from "i18next";
import type { ApiClient } from "../api/client";
import type {
  Agent,
  AgentBrain,
  AgentStatus,
  Credential,
  DirectMessage,
  Me,
  Memory,
  Message,
  Model,
  RightHandPlace,
} from "../api/types";
import { upperFirst } from "./format";
import { agentGrammar } from "./grammar";
import { modelOnKey, providerLabel, savedKeyReach } from "./providers";
import { answerAfter } from "./team-plan";

/** The workspace's right hand (ADR 0137): every surface that treats it apart asks here. */
export const isRightHand = (agent: Pick<Agent, "builtin"> | null | undefined) => agent?.builtin === "right_hand";

/** One group of the right hand's memory list: what is the viewer's alone, or what everyone in one channel sees. */
export interface MemoryAudienceGroup {
  key: string;
  /** Null: "Only you". */
  channel: string | null;
  items: Memory[];
}

/**
 * The right hand's memory as its Memory tab groups it: "Only you" first (a preference of theirs, what came from their
 * DM), then one group per channel it learned in, in the order the list had them. An older server sends no `onlyYou`:
 * by channel only.
 */
export function memoryAudienceGroups(list: Memory[]): MemoryAudienceGroup[] {
  const mine: Memory[] = [];
  const byChannel = new Map<string, MemoryAudienceGroup>();
  for (const m of list) {
    if (m.onlyYou) {
      mine.push(m);
      continue;
    }
    const key = m.channelId ?? "";
    const group = byChannel.get(key) ?? { key, channel: m.origin?.channel ?? null, items: [] };
    group.items.push(m);
    byChannel.set(key, group);
  }
  return [...(mine.length ? [{ key: "you", channel: null, items: mine }] : []), ...byChannel.values()];
}

/** Whether a channel's member pickers offer the agent: never the right hand, in no channel (an @mention reaches it). */
export const joinsChannels = (agent: Pick<Agent, "builtin">) => !isRightHand(agent);

/**
 * Whether an @mention in a conversation of `kind` reaches the agent though it isn't a member there: the right hand, in
 * any channel, never a DM (the server's `rightHandReaches`). The "@" pickers count it as in, with nothing to add.
 */
export const mentionReaches = (agent: Pick<Agent, "builtin">, kind: "channel" | "dm") =>
  kind === "channel" && isRightHand(agent);

/**
 * What the person's DM thinks with while they have no AI of their own (ADR 0137 §11), as one line: the workspace's key,
 * its plan where that serves them, or that it doesn't. `name`: its grammar (`agentGrammar`); `firstName`: of a member.
 */
export function rightHandFallback(
  t: TFunction,
  ai: NonNullable<AgentBrain["workspaceAi"]>,
  meId: string | undefined,
  name: Record<string, unknown>,
  firstName: (userId: string) => string | undefined,
  /** This server has a key of its own, which serves where the workspace has none. */
  platform = false,
): string {
  if (ai.brain === "model") {
    if (ai.key) return t("rightHand.settings.fallbackKeyOf", { label: ai.key.label });
    return t(ai.key === null && !platform ? "rightHand.settings.fallbackNoKey" : "rightHand.settings.fallbackKey");
  }
  const owner = (ai.ownerId && firstName(ai.ownerId)) ?? "";
  if (!ai.servesYou) return t("rightHand.settings.fallbackNone", { ...name, owner });
  return ai.ownerId === meId ? t("rightHand.settings.fallbackYours") : t("rightHand.settings.fallbackPlan", { owner });
}

/**
 * "Sua IA" as one status, web and phone alike: what answers the person in their own DM with the right hand. `own`: a
 * plan of theirs or one shared with them (`ownerId` when it isn't theirs); `key`: the workspace's API key, or this
 * server's own where the workspace has none (by its maker, the right hand's brain line's `maker`, when known); `plan`:
 * the workspace's plan, which serves them; `nobody`: nothing does yet. Null while the view loads.
 */
export type MineStatus =
  | { kind: "own"; brain: AgentBrain["brain"]; label?: string; ownerId?: string }
  | { kind: "key"; label?: string; provider?: string }
  | { kind: "plan"; brain: AgentBrain["brain"] }
  | { kind: "nobody" };

export function mineStatus(
  view: AgentBrain | undefined,
  meId: string,
  platform: boolean,
  maker?: string,
): MineStatus | null {
  if (!view) return null;
  if (view.brain !== "model") {
    const signIn = view.accounts.find((a) => a.id === view.account);
    const ownerId = signIn?.ownerId && signIn.ownerId !== meId ? signIn.ownerId : undefined;
    return { kind: "own", brain: view.brain, label: signIn?.label, ownerId };
  }
  const ai = view.workspaceAi;
  if (!ai) return { kind: "nobody" };
  if (ai.brain === "model") {
    if (ai.key) return { kind: "key", label: ai.key.label, provider: ai.key.provider };
    if (ai.key === null && !platform) return { kind: "nobody" };
    return maker ? { kind: "key", label: providerLabel(maker), provider: maker } : { kind: "key" };
  }
  return ai.servesYou ? { kind: "plan", brain: ai.brain } : { kind: "nobody" };
}

/**
 * The right hand on a workspace key, web and phone: the workspace's AI goes to its API key, the key is pinned, with one
 * of the key's own models where the model chosen before can't run on it (`modelOnKey`: an endpoint's own, since
 * Automático there fails every run as no AI), and the person's own DM goes back to that AI. In that order: someone the
 * workspace's AI refuses keeps their own as it was.
 */
export async function rightHandOnKey(
  api: ApiClient,
  orgId: string,
  agent: Pick<Agent, "id" | "model">,
  key: Pick<Credential, "id" | "provider"> & Partial<Pick<Credential, "endpoint">>,
  models: readonly Model[],
) {
  await api.agents.setBrain(orgId, agent.id, { scope: "workspace", brain: "model" });
  await api.agents.update(orgId, agent.id, { credentialId: key.id, ...modelOnKey(key, agent.model, models) });
  await api.agents.setBrain(orgId, agent.id, { brain: "model" });
}

/**
 * One agent onto a workspace key, web and phone: the model brain, the key, and the agent's model where the key runs it,
 * else one the key does (`modelOnKey`: an endpoint's own for an endpoint key, Automático for a catalog one).
 */
export async function agentOnKey(
  api: ApiClient,
  orgId: string,
  agent: { id: string; model?: string | undefined; brain?: string | undefined },
  key: Pick<Credential, "id" | "provider"> & Partial<Pick<Credential, "endpoint">>,
  models: readonly Model[],
) {
  if (agent.brain !== "model") await api.agents.setBrain(orgId, agent.id, { brain: "model" });
  await api.agents.update(orgId, agent.id, { credentialId: key.id, ...modelOnKey(key, agent.model, models) });
}

/**
 * What saving a key came to. `agent`: it was put on the one agent the flow was for. `all`: the agents without an AI of
 * their own think with it. `made`: it became the workspace's default instead of `other`, which couldn't think. `other`:
 * they still think with `other` (a button may make this one the default).
 */
export type SavedKey = { kind: "agent"; agent: string } | { kind: "all" } | { kind: "made" | "other"; other: string };

/**
 * After a key is saved in a connect flow, web and phone: for one agent, the key goes on it; for every agent, it becomes
 * the default by itself only where the default can't think and it can (`savedKeyReach`).
 */
export async function settleSavedKey(
  api: ApiClient,
  orgId: string,
  key: Credential,
  agent: { id: string; name: string; model?: string | undefined; brain?: string | undefined } | undefined,
  models: readonly Model[],
): Promise<SavedKey> {
  if (agent) {
    await agentOnKey(api, orgId, agent, key, models);
    return { kind: "agent", agent: agent.name };
  }
  const [keys, settings] = await Promise.all([api.agents.credentials(orgId), api.orgs.settings(orgId)]);
  const reach = savedKeyReach(key, keys, settings.defaultCredentialId);
  if (reach.kind !== "make") return reach;
  await api.agents.makeDefaultCredential(orgId, key.id);
  return { kind: "made", other: reach.other };
}

/**
 * What a connect flow says once a key that thinks is saved, web and phone (ADR 0160, addendum of 2026-12-13): a title
 * that names who thinks with it now, then the lines under it (it was already there, whom else it reaches, what it took
 * the place of, that its provider didn't answer the check). `saved` null: nothing was moved onto it (putting it on
 * the agent failed and said why), so the title says it is saved and no more. A key its provider didn't answer reads as
 * saved, never as thinking: it may still fail.
 */
export function keyResult(
  t: TFunction,
  saved: SavedKey | null,
  key: Pick<Credential, "label" | "check" | "reused">,
): { title: string; lines: string[] } {
  const label = key.label;
  const unchecked = key.check === "unchecked";
  const title =
    saved === null || saved.kind === "other" || unchecked
      ? t("connectAi.result.saved", { label })
      : saved.kind === "agent"
        ? t("connectAi.result.thinks", { ...agentGrammar(saved.agent), label })
        : t("connectAi.result.thinksAll", { label });
  const reach =
    saved === null || saved.kind === "agent"
      ? undefined
      : saved.kind === "all"
        ? t("connectAi.result.allLine")
        : t(saved.kind === "made" ? "connectAi.result.madeLine" : "connectAi.result.otherLine", { other: saved.other });
  const lines = [
    key.reused ? t("settings.keyResaved") : undefined,
    unchecked ? t("connectAi.result.unchecked", { provider: label }) : reach,
  ];
  return { title, lines: lines.filter((line): line is string => line !== undefined) };
}

/**
 * Whether this is the person's first visit to the right hand's DM, so it waves under its greeting (ADR 0137 §6):
 * they never read it, on any device. Unknown (undefined) while their DMs load or before it is one of them.
 */
export function firstVisitOf(dms: readonly DirectMessage[] | undefined, agentId: string): boolean | undefined {
  const dm = dms?.find((d) => d.with.type === "agent" && d.with.id === agentId);
  return dm ? dm.everRead === false : undefined;
}

/** The workspace's right hand among its agents, when this person may see it. */
export const rightHandOf = <A extends Pick<Agent, "builtin">>(agents: readonly A[]) => agents.find(isRightHand);

/** The right hand's name in a workspace, or null while its agents load or when it has none. */
export const rightHandName = (agents: readonly Pick<Agent, "builtin" | "name">[] | undefined) =>
  (agents && rightHandOf(agents)?.name) ?? null;

/** The sentences that name the right hand in {{assistant}}. */
export type RightHandSentence =
  | "surface.link.consent"
  | "surface.link.title"
  | "surface.link.doneText"
  | "surface.row.hint"
  | "surface.row.none"
  | "surface.row.unlinkText"
  | "surface.row.unlinkTextShared"
  | "surface.nudge.hint"
  | "surface.app.consent"
  | "surface.app.title"
  | "surface.app.doneText"
  | "surface.app.hint"
  | "surface.app.none"
  | "surface.app.unlinkText";

/**
 * A sentence that names the right hand: by `name`, else the generic words in lower case, capitalized only where the
 * translation starts the sentence with them (where {{assistant}} stands differs by language).
 */
export function rightHandSays(
  t: TFunction,
  key: RightHandSentence,
  name: string | null,
  vars: Record<string, string> = {},
) {
  const generic = t("rightHand.label");
  const text = t(key, { ...vars, assistant: name ?? generic });
  return name === null && text.startsWith(generic) ? upperFirst(text) : text;
}

/** The agents a scene of the team shows: the right hand in front (second in the row), then the others, four at most. */
export function sceneTeam<A extends { id: string }>(agents: readonly A[], lead: A | undefined): A[] {
  const rest = agents.filter((a) => a.id !== lead?.id).slice(0, lead ? 3 : 4);
  if (!lead) return rest;
  return rest.length > 1 ? [rest[0] as A, lead, ...rest.slice(1)] : [lead, ...rest];
}

/**
 * Its name and look before the workspace exists (the onboarding's first question): the server's
 * `RIGHT_HAND_DEFAULTS` (packages/engine/src/right-hand.ts).
 */
export const RIGHT_HAND_DEFAULT = {
  name: "Lodi",
  appearance: { color: "sky", eyes: "round", accessory: "headset" },
} as const;

/** Where its name comes from ("lodestar") is told only while it keeps that name: a renamed one has another story. */
export const tellsNameStory = (agent: Pick<Agent, "builtin" | "name"> | null | undefined) =>
  isRightHand(agent) && agent?.name === RIGHT_HAND_DEFAULT.name;

/** Where a workspace whose onboarding just ended opens, and `/me` as it is now (null: ask for it). */
export interface OpenedAt {
  orgId: string;
  agentId: string | null;
  me: Me | null;
}

/**
 * Ends a workspace's onboarding, for good, in one call, and says where it opens: its right hand's DM (ADR 0137), which
 * takes the setup on from there; the workspace itself (`agentId` null) when there is none to open. An older server
 * doesn't say: its agents do.
 */
export async function finishOnboarding(api: ApiClient, orgId: string): Promise<OpenedAt> {
  const done = await api.orgs.saveOnboarding(orgId, { finished: true });
  const agentId =
    done?.rightHandId !== undefined
      ? done.rightHandId
      : (rightHandOf(await api.agents.list(orgId).catch(() => []))?.id ?? null);
  return { orgId, agentId, me: done?.me ?? null };
}

/**
 * Whether its first-run card leads with the plan for this person (the card's plan row, `firstRunSteps`, ADR 0162):
 * the card still up, the workspace waiting for its first agentes.chat plan, and an owner who may pay. Here, apart from
 * the card's rows, for the hold's banner, which every page loads.
 */
export const leadsWithPlan = (
  agent: Pick<Agent, "setup" | "builtin">,
  may: { owner: boolean; pay: boolean; waitsForPlan?: boolean },
) => agent.builtin === "right_hand" && Boolean(agent.setup) && may.owner && Boolean(may.waitsForPlan) && may.pay;

/**
 * The line under its greeting, only on a billing hold with no team yet: how the team comes and that it works with the
 * plan. Otherwise the greeting says it alone (once a team is here, the checklist's plan row and the hold's banner
 * already say the plan; ADR 0162).
 */
export const introLeadKey = (held: boolean, hasTeam: boolean) =>
  held && !hasTeam ? ("rightHand.intro.heldLead" as const) : null;

/**
 * The right hand's stored greeting of someone who joined the workspace (`meta.bodyCode`, worded by
 * `chat.body.welcome_member`; the engine's `WELCOME_BODY`): it asks them one thing, so the top of its DM asks no other.
 */
export const welcomesMember = (meta: Record<string, unknown> | null | undefined) => meta?.bodyCode === "welcome_member";

/**
 * Whether that greeting is still the open question of this conversation: it is among `messages` and the person has
 * not answered it. Older pages never change the answer: an unanswered greeting is in the newest page until a whole
 * page of the right hand's own messages follows it, and by then it is far from the top of the DM. Once they answered,
 * the top asks what it asks anyone. While the messages load, it counts as open for anyone it may have greeted (never
 * an owner): a card that waits, not one that shows and leaves.
 */
export const welcomeOpen = (
  messages: readonly Pick<Message, "id" | "createdAt" | "author" | "body" | "local" | "meta">[] | undefined,
  owner: boolean,
) => {
  if (!messages) return !owner;
  const greeting = messages.find((m) => welcomesMember(m.meta));
  return greeting !== undefined && answerAfter(messages, greeting.id) === null;
};

/** Where the first-run checklist stands for this person (ADR 0155 §6): `none` when it isn't theirs. */
export type FirstRunState = "none" | "open" | "complete";

/**
 * Whether its greeting ends with the way to build the team again, for whoever may create agents once an AI is there:
 * only with a team, no card left under the greeting (`cards`), no open checklist, which would offer the same or
 * ask something first, and no unanswered greeting of a newcomer below, which already asks what to set up.
 */
export const offersTeamSetup = (s: {
  noAi: boolean;
  aiKnown: boolean;
  createsAgents: boolean;
  hasTeam: boolean;
  /** `introCards`. */
  cards: readonly string[];
  /** A billing hold (`planHoldOf`): it can't answer, so its line would send a message that gets refused. */
  held?: boolean;
  checklist?: FirstRunState;
  /** `welcomeOpen`. */
  welcomed?: boolean;
}) =>
  s.aiKnown &&
  !s.noAi &&
  !s.held &&
  !s.welcomed &&
  s.createsAgents &&
  s.hasTeam &&
  s.cards.length === 0 &&
  s.checklist !== "open";

/**
 * The cards under the right hand's greeting at the top of its DM besides the first-run checklist (ADR 0137, ADR 0155
 * §6), one question at a time. The owner's checklist has the setup in its rows: while it is open nothing else asks,
 * and once complete, how the person wants agents to talk to them (ADR 0147) until they pick, asked only once the team
 * answered them (`answered`), so it never stands beside the first task. Anyone else: Connect AI while there is none,
 * then that question. On a billing hold neither: an AI comes after the plan. Someone the right hand greeted when they
 * joined gets Connect AI alone until they answer it (`welcomed`): its greeting below is the one question.
 */
export function introCards(s: {
  noAi: boolean;
  /** The AI status has loaded. */
  aiKnown: boolean;
  /** They never picked how agents talk to them (`agentStyle` null; undefined from an older server). */
  askStyle?: boolean;
  /** A billing hold (`planHoldOf`). */
  held?: boolean;
  /** A no-AI card already answered them in this conversation: its Connect is the one to press. */
  noAiCard?: boolean;
  checklist?: FirstRunState;
  /** `teamAnswered`; absent, nothing to wait for. */
  answered?: boolean;
  /** `welcomeOpen`. */
  welcomed?: boolean;
}): ("connect" | "style")[] {
  if (s.checklist === "open") return [];
  if (s.noAi && !s.held && s.checklist !== "complete") return s.noAiCard ? [] : ["connect"];
  if (s.welcomed) return [];
  if (s.askStyle && s.aiKnown && !s.held && s.answered !== false) return ["style"];
  return [];
}

/**
 * A team agent has worked (`activeAt`: its last run's end, null while it never did): the person's first task had its
 * answer, or a routine ran. With no team there is no first task to wait for; before the statuses load, it waits.
 */
export const teamAnswered = (
  team: readonly Pick<Agent, "id">[],
  statuses: readonly Pick<AgentStatus, "agentId" | "activeAt">[] | undefined,
) => team.length === 0 || (statuses?.some((s) => s.activeAt !== null && team.some((a) => a.id === s.agentId)) ?? false);

/**
 * Why the right hand has no computer for anyone in this workspace, as its desktop's state says it (`reason`), by the
 * line that tells it: the workspace has no computer of its own (on a self-hosted server, this server made the agents'
 * computer, `selfHost`). Null when it has one, or for any other state (offline, starting), which its computer's own
 * view tells.
 */
export const rightHandNoComputer = (reason: string | null | undefined, selfHost = false) =>
  reason === "no_home"
    ? selfHost
      ? ("rightHand.computerNoHomeServer" as const)
      : ("rightHand.computerNoHome" as const)
    : null;

/**
 * What its "Computador" row says of the viewer's own place: kept apart from everyone else's where each agent is its
 * own OS user, and only a folder of the one user every agent shares on a computer that runs them all as one (`single`).
 */
export const rightHandComputerLine = (machine: { mode?: "system" | "single" } | null | undefined) =>
  machine?.mode === "single" ? ("rightHand.computerOneUser" as const) : ("rightHand.computerYours" as const);

/**
 * What only the right hand does, in the order its page lists them (`rightHand.powers.<id>`), each with the server's
 * grants behind it (`RIGHT_HAND_GRANTS` in the engine's `right-hand.ts`). `mentions` is no grant: the server's
 * `rightHandReaches`.
 */
export const RIGHT_HAND_POWERS = [
  { id: "team", grants: ["setup:write"] },
  { id: "routines", grants: ["schedule:write"] },
  { id: "asYou", grants: ["drive:read", "wiki:read", "issues:read"] },
  { id: "mentions", grants: [] },
] as const;

/**
 * Where the viewer's own right hand works, as its "Computador" row reads it (ADR 0175, amendment of 2026-12-02): the
 * computer of theirs it works on (`own`, null on the workspace's), the computers they may pick (`choices`, none when
 * their role can't), and the row's line: why it went back to the workspace's, that their computer is offline, or what
 * working there means. `line` null: the row says what it says of the workspace's computer.
 */
export function rightHandPlaceFacts(place: RightHandPlace | undefined) {
  if (!place) return null;
  const now = place.current;
  const own = now?.own ? (place.computers.find((m) => m.machineId === now.machineId) ?? null) : null;
  const choices = place.canPick ? place.computers : [];
  const line = place.fallback
    ? {
        key: place.fallback.reason === "role" ? ("rightHand.place.role" as const) : ("rightHand.place.gone" as const),
        computer: place.fallback.name ?? "",
      }
    : own && !own.online
      ? { key: "rightHand.place.offlineLine" as const, computer: own.name }
      : own
        ? { key: "rightHand.place.own" as const, computer: own.name }
        : null;
  return { own, choices, value: now?.machineId ?? null, workspace: place.workspace, line };
}

/** What a computer of theirs says under its name in the picker: whether it's online, and who else may use it. */
export const placeAudienceKey = (audience: RightHandPlace["computers"][number]["audience"]) =>
  audience === "owner"
    ? ("rightHand.place.onlyYou" as const)
    : audience === "people"
      ? ("rightHand.place.people" as const)
      : ("rightHand.place.everyone" as const);
