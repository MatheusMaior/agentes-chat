import type { PackageCard, PackageDetails } from "@agenteschat/tokens/agent-package";
import type { TFunction } from "i18next";
import {
  type Agent,
  type AgentDraft,
  type AgentProposalCard,
  type AiStatus,
  type AppNotification,
  type AudienceMode,
  type CalendarProposal,
  type CardDelegate,
  type CostKind,
  type CostlyDecision,
  type Member,
  type PersonLimitCard,
  type ProposedRoutine,
  type Role,
  type Skill,
  type SuggestedAi,
  type TeamProposalCard,
  WORKSPACE_ACTION_IDS,
  type WorkspaceActionCard,
} from "../api/types";
import { isPluginId } from "../plugins/types";
import type { Level } from "./access-levels";
import { alwaysKindOfWords, workspaceActionContext, workspaceActionWords } from "./actions";
import { type AppPage, isAppPage } from "./app-pages";
import { approveAlwaysHint } from "./approval-words";
import type { ConnectedItem } from "./connected";
import { isHttpsUrl, serverCovers } from "./custom-tools";
import { formatBytes } from "./files";
import { formatUsd, joinNames } from "./format";
import { agentGrammar } from "./grammar";
import { serverBody } from "./message-body";
import { aiStateOf, PLAN_BRAIN } from "./no-ai";
import type { Permission } from "./permissions";
import { pluginName } from "./plugins";
import { COMPUTER_KEYS, COMPUTERS_ROW } from "./roles";
import { type TeamWeekCard, teamWeekCardOf } from "./team-week";
import { type UsagePauseCard, usagePauseCardOf } from "./usage-pause";

/**
 * An agent's action card (ADR 0061, `meta.actionCard`): its button opens the app's own dialog, filled in.
 * The card keeps no state; whether it's done comes from live data. Platform-neutral (web and phone).
 */

export type ConnectAiStep = "claude" | "chatgpt" | "api_key";

/** "Conectar uma IA": the Connect dialog at a step, for the agents the card names. */
export interface ConnectAiCard {
  kind: "connect_ai";
  /** Who the agent offered it to (the person behind its run). */
  forUserId: string | null;
  /** None: the dialog's first step (a plan or a key). */
  what?: ConnectAiStep;
  /** With `api_key`: the provider to pick. */
  provider?: string;
  /** None: any agent the person may change. */
  agentIds: string[];
  /** The agent's line for the person. */
  why: string;
}

const STEPS: ReadonlySet<string> = new Set<ConnectAiStep>(["claude", "chatgpt", "api_key"]);

/**
 * A stretch's pause card (ADR 0089): agents did what they may do on their own since a person last acted, and wait
 * here. Continuar (`api.chat.answerNow` on the card) lets them go on; the card then says who did, and when.
 */
export interface StretchCard {
  kind: "stretch_paused";
  state: "paused" | "continued";
  /** `runs`: the steps agents may take on their own ran out (`limit`, never shown); `spend`: `limit`% of an agent's monthly budget. */
  reason: "runs" | "spend";
  limit: number;
  /** The person behind the work (else the routine's creator): with the agents' owners and admins, who may go on. */
  forUserId: string | null;
  /** The agents that stopped. */
  agentIds: string[];
  continuedByUserId: string | null;
  continuedAt: string | null;
}

export function stretchCardOf(meta: Record<string, unknown> | null | undefined): StretchCard | null {
  const raw = meta?.actionCard as Partial<StretchCard> | undefined;
  if (raw?.kind !== "stretch_paused" || !Array.isArray(raw.agentIds) || typeof raw.limit !== "number") return null;
  return {
    kind: "stretch_paused",
    state: raw.state === "continued" ? "continued" : "paused",
    reason: raw.reason === "spend" ? "spend" : "runs",
    limit: raw.limit,
    forUserId: typeof raw.forUserId === "string" ? raw.forUserId : null,
    agentIds: raw.agentIds.filter((id): id is string => typeof id === "string"),
    continuedByUserId: typeof raw.continuedByUserId === "string" ? raw.continuedByUserId : null,
    continuedAt: typeof raw.continuedAt === "string" ? raw.continuedAt : null,
  };
}

/**
 * The pause card an inbox row still open tells of (the server's `stretch_paused:` rows), so Continuar is one tap there
 * too: its message id, else null.
 */
export function stretchPauseMessageOf(n: Pick<AppNotification, "kind" | "doneAt" | "latest" | "source">) {
  const code = n.latest.meta?.bodyCode;
  return n.kind === "agent_reply" && !n.doneAt && typeof code === "string" && code.startsWith("stretch_paused")
    ? (n.source.messageId ?? null)
    : null;
}

/**
 * "Ada e Theo pararam para checar com você antes de continuar", in the reader's language. A budget pause says the
 * share it used, and `cost` that share in money for people who may see it ("US$ 10,00"). No step count: it means
 * nothing to the person (an old card's `limit` on a run pause is never shown).
 */
export function stretchCardText(t: TFunction, card: StretchCard, names: string[], cost?: string | null) {
  // Plurals by `count` and the `_cost` context are past what the typed keys can check here.
  const say = t as unknown as (key: string, options: Record<string, unknown>) => string;
  const agents = joinNames(names, t);
  const count = names.length;
  if (card.reason === "runs") return say("chat.body.stretch_paused_runs", { agents, count });
  return say("chat.body.stretch_paused_spend", {
    agents,
    count,
    percent: card.limit,
    ...(cost ? { context: "cost", amount: cost } : {}),
  });
}

/** Continuar is for whoever asked, the agents' owners or an admin: the same people as Continuar under a stopped reply. */
export const mayContinueStretch = (
  card: StretchCard,
  meId: string | null,
  ownerOf: (agentId: string) => string | null | undefined,
  admin: boolean,
) => admin || (meId !== null && (card.forUserId === meId || card.agentIds.some((id) => ownerOf(id) === meId)));

/**
 * "Conectar Linear" / "Adicionar MCP" (`offer_connect_app`): the connect dialog at a catalog entry, or at connecting by
 * address with `url` filled in (neither: the address is typed there).
 */
export interface ConnectAppCard {
  kind: "connect_app";
  forUserId: string | null;
  connector?: string;
  url?: string;
  /** A server by address: how it signs in and the scopes it asks, when it answered as the card was posted. */
  signIn?: "oauth" | "key" | "open";
  scopes?: string[];
  /** Up to three people who may connect it for the team, for a reader who may not (`AdminAsk` asks them all). */
  deciderIds?: string[];
  why: string;
  /** Set once a connection settled the card (and woke its agent): that connection. */
  connectionId?: string;
}

/**
 * "Usar este proxy" (`offer_proxy`, ADR 0262): a proxy a person typed, saved with one click for the workspace's agents
 * (`machineId` null) or one computer's. The card never holds its password. `savedAt` and where agents come out
 * (`exit`) once saved.
 */
export interface ProxyCard {
  kind: "proxy_setup";
  forUserId: string | null;
  label: string;
  hasAuth: boolean;
  machineId: string | null;
  machineName: string | null;
  why: string;
  savedAt?: string;
  exit?: { ip: string; country: string | null } | { failed: "unreachable" | "auth" | "refused" };
}

/** "Convidar pessoas" (`offer_invites`): the invite dialog with these addresses filled in, as members. */
export interface InviteCard {
  kind: "invite_people";
  forUserId: string | null;
  emails: string[];
  why: string;
}

/**
 * "Instalar skill" (`offer_install_skill`): the install dialog with the skill read, from its GitHub link (`url`) or
 * from a .zip sent in the conversation (`file`), where a person who manages skills picks it and installs it.
 */
export interface InstallSkillCard {
  kind: "install_skill";
  forUserId: string | null;
  /** The skill's GitHub link; absent for a .zip (`file`). */
  url?: string;
  /** A .zip sent in the conversation: its Drive id, its name and the skills its SKILL.md files name. */
  file?: { id: string; name: string; skills: string[] };
  why: string;
}

/**
 * "Atualizar skills" (`update_skill_from_source`): the skills to update from their links, or whose update waits on
 * its files that run; each opens in Skills, where who manages skills updates it or applies what waits.
 */
export interface UpdateSkillsCard {
  kind: "update_skills";
  forUserId: string | null;
  skillIds: string[];
  why: string;
}

/**
 * The right hand's card of a teammate's settings (ADR 0137): one card, a row per agent and decider
 * (`proposals.list({ ids })` reads them).
 */
export interface SettingsProposalCard {
  kind: "settings_proposal";
  forUserId: string | null;
  proposalIds: string[];
  /** The right hand looked at it for the person it is for (ADR 0139 §2). */
  delegate?: CardDelegate | null;
}

/** "Decidir aprovações" (`offer_approvals`, ADR 0137 §4): approvals waiting for this person, decided on the card. */
export interface ApprovalsCard {
  kind: "approvals";
  forUserId: string | null;
  approvalIds: string[];
  why: string;
  /** The right hand posted it by itself: the summary of what waits on this person. */
  digest?: boolean;
}

/** One person's change on a people card (`propose_member_changes`). */
export type MemberChangeRow = { userId: string; name: string } & (
  | { role: Role }
  | { addRoleIds: string[]; removeRoleIds: string[] }
  | { remove: true }
);

/** "Mudar pessoas": a row per change, applied with the members screen's own calls and confirmation. */
export interface MemberChangesCard {
  kind: "member_changes";
  forUserId: string | null;
  rows: MemberChangeRow[];
  why: string;
}

/** "Abrir …" (`offer_open_page`): one of the app's screens, at an agent or a channel for those two. */
export interface OpenPageCard {
  kind: "open_page";
  forUserId: string | null;
  page: AppPage;
  agentId?: string;
  channelId?: string;
  why: string;
}

/**
 * What an Open card says: the step the person takes there (its why), else its message's own words (the right hand's
 * note on messages nobody answered), else nothing; then its button, which names where it goes. `screen` is the screen's name as the app shows it, an agent's or a
 * channel's (no `#`) for those pages, quoted so it reads in every language whatever its gender or case; `web`: the
 * phone opens it on the website.
 */
export function openPageWords(
  t: TFunction,
  card: OpenPageCard,
  message: { body: string; meta?: Record<string, unknown> | null },
  { screen, web = false, locale }: { screen: string; web?: boolean; locale?: string },
): { lead: string; button: string } {
  // The words every offer's message carries for pushes ("Open a screen") say nothing the button doesn't.
  const words =
    message.meta?.bodyCode === "action_open_page"
      ? ""
      : serverBody(t, message.body, message.meta ?? undefined, locale).trim();
  const lead = card.why.trim() || words;
  const button =
    card.page === "agent"
      ? t("rightHand.open.agent", agentGrammar(screen))
      : card.page === "channel"
        ? t("rightHand.open.channel", { channel: screen })
        : t(web ? "rightHand.open.screenWeb" : "rightHand.open.screen", { screen });
  return { lead, button };
}

/** "Ligar mensagens de voz" (`offer_voice_setup`): one click for the server's owner, an ask for anyone else. */
export interface VoiceSetupCard {
  kind: "voice_setup";
  forUserId: string | null;
  why: string;
}

/** An agent's event proposal (`propose_event`): the person who asked confirms it, which creates the event. */
export interface CalendarProposalCard {
  kind: "calendar_proposal";
  proposal: CalendarProposal;
}

const PROPOSAL_STATES: readonly string[] = ["pending", "confirmed", "dismissed"];

/** The proposal on its message (`meta.calendarProposal`), only as the server writes it whole. */
export function calendarProposalCardOf(meta: Record<string, unknown> | null | undefined): CalendarProposalCard | null {
  const p = meta?.calendarProposal as Partial<CalendarProposal> | undefined;
  if (!p || typeof p !== "object") return null;
  const texts = [p.id, p.agentId, p.title, p.start, p.end].every((v) => typeof v === "string");
  if (!texts || !Array.isArray(p.participants) || !PROPOSAL_STATES.includes(p.status ?? "")) return null;
  return { kind: "calendar_proposal", proposal: p as CalendarProposal };
}

/**
 * The right hand's card of a rule a person gave one agent that reads as one for every agent ("all", "just"), or of
 * agents' instructions that disagree (a "line" per version, its `label` and `line` the agents' own words). Each choice
 * accepts its `accept` rows and refuses the card's other rows: nothing is applied before a person picks.
 */
export interface RuleChoiceCard {
  kind: "rule_choice";
  forUserId: string | null;
  proposalIds: string[];
  choices: { key: "all" | "just" | "line"; accept: string[]; agentIds: string[]; label: string; line: string }[];
}

const RULE_CHOICE_KEYS: readonly string[] = ["all", "just", "line"];

function ruleChoiceCardOf(raw: object): RuleChoiceCard | null {
  const r = raw as { kind?: unknown; forUserId?: unknown; proposalIds?: unknown; choices?: unknown };
  if (r.kind !== "rule_choice" || !Array.isArray(r.choices)) return null;
  const proposalIds = strings(r.proposalIds);
  const choices = (r.choices as Record<string, unknown>[]).flatMap((c) =>
    c && typeof c.key === "string" && RULE_CHOICE_KEYS.includes(c.key)
      ? [
          {
            key: c.key as RuleChoiceCard["choices"][number]["key"],
            accept: strings(c.accept),
            agentIds: strings(c.agentIds),
            label: typeof c.label === "string" ? c.label : "",
            // Read on its own, out of the list it stands in.
            line: typeof c.line === "string" ? c.line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "") : "",
          },
        ]
      : [],
  );
  return proposalIds.length > 0 && choices.length > 1
    ? { kind: "rule_choice", forUserId: typeof r.forUserId === "string" ? r.forUserId : null, proposalIds, choices }
    : null;
}

/**
 * The choice a rule card's person picked, read from its rows as they stand: its rows applied (or put back since) and
 * the others refused. -1 while a row waits, or when it ended otherwise (overtaken by a newer text).
 */
export function ruleChoicePicked(card: RuleChoiceCard, rows: { id: string; status: string }[]): number {
  const status = new Map(rows.map((r) => [r.id, r.status]));
  const applied = (id: string) => status.get(id) === "accepted" || status.get(id) === "undone";
  if (card.proposalIds.some((id) => !status.has(id) || status.get(id) === "pending")) return -1;
  return card.choices.findIndex((c) => card.proposalIds.every((id) => c.accept.includes(id) === applied(id)));
}

/** What a rule card asks, whole and by its agents' names (`agents`): its message's words are only the fallback. */
export const ruleChoiceQuestion = (
  t: TFunction,
  message: { body: string; meta?: Record<string, unknown> | null | undefined },
  card: RuleChoiceCard,
  agents: string,
) =>
  card.choices.some((c) => c.key === "line")
    ? t("chat.body.rule_conflict", { agents })
    : serverBody(t, message.body, {
        ...message.meta,
        bodyParams: { ...(message.meta?.bodyParams as Record<string, unknown> | undefined), agent: agents },
      });

/** What one choice does to the card's rows. */
export const ruleChoiceDecision = (card: RuleChoiceCard, choice: RuleChoiceCard["choices"][number]) => ({
  accept: choice.accept,
  refuse: card.proposalIds.filter((id) => !choice.accept.includes(id)),
});

export type ActionCard =
  | PackageCard
  | CalendarProposalCard
  | RuleChoiceCard
  | WorkspaceActionCard
  | ApprovalsCard
  | MemberChangesCard
  | OpenPageCard
  | VoiceSetupCard
  | ConnectAiCard
  | ConnectAppCard
  | ProxyCard
  | InviteCard
  | InstallSkillCard
  | UpdateSkillsCard
  | SettingsProposalCard
  | AgentProposalCard
  | TeamProposalCard
  | StretchCard
  | UsagePauseCard
  | CostlyProposalCard
  | PersonLimitCard
  | TeamWeekCard;

/** The card an agent posts when the person behind its run is at their monthly limit (ADR 0141). */
export const personLimitCardOf = (meta: Record<string, unknown> | null | undefined): PersonLimitCard | null => {
  const c = meta?.actionCard as Partial<PersonLimitCard> | undefined;
  return c?.kind === "person_limit" && typeof c.agentId === "string" && typeof c.state === "string"
    ? (c as PersonLimitCard)
    : null;
};

/**
 * An agent asks before costly work nobody asked for directly (ADR 0131 §3): opening a PR, installing packages, a long
 * job. Its person (or the agent's owner, or who manages agents) says go for this time, always, not now, or never for
 * this kind; the card keeps what they said.
 */
export interface CostlyProposalCard {
  kind: "autonomy_proposal";
  signalId: string;
  agentId: string;
  cost: CostKind;
  /** What it wants to run or call, as the agent would (a command, a tool). */
  what: string;
  forUserId: string | null;
  state: "open" | CostlyDecision;
  decidedByUserId: string | null;
}

/** The costly-work proposal on a message, or null. */
export function costlyProposalOf(meta: Record<string, unknown> | null | undefined): CostlyProposalCard | null {
  const raw = meta?.actionCard as Partial<CostlyProposalCard> | undefined;
  if (raw?.kind !== "autonomy_proposal" || typeof raw.signalId !== "string" || typeof raw.agentId !== "string")
    return null;
  const cost: CostKind = raw.cost === "install" || raw.cost === "long" ? raw.cost : "pr";
  const states = ["go", "not_now", "never", "always"] as const;
  return {
    kind: "autonomy_proposal",
    signalId: raw.signalId,
    agentId: raw.agentId,
    cost,
    what: typeof raw.what === "string" ? raw.what : "",
    forUserId: typeof raw.forUserId === "string" ? raw.forUserId : null,
    state: states.find((s) => s === raw.state) ?? "open",
    decidedByUserId: typeof raw.decidedByUserId === "string" ? raw.decidedByUserId : null,
  };
}

/** Who may decide it: the person it is for, the agent's owner, or someone who manages agents. */
export const mayDecideCostly = (
  card: CostlyProposalCard,
  userId: string,
  ownerOf: (agentId: string) => string | null | undefined,
  managesAgents: boolean,
) => card.forUserId === userId || mayRememberCostly(card, userId, ownerOf, managesAgents);

/** Who may answer it for every time ("Sempre", "Nunca"), which changes the agent: its owner or who manages agents. */
export const mayRememberCostly = (
  card: CostlyProposalCard,
  userId: string,
  ownerOf: (agentId: string) => string | null | undefined,
  managesAgents: boolean,
) => ownerOf(card.agentId) === userId || managesAgents;

/** An agent's proposal of a new agent (ADR 0081), or null. Unlike the Connect card, it keeps its state. */
export function agentProposalOf(meta: Record<string, unknown> | null | undefined): AgentProposalCard | null {
  const raw = meta?.actionCard as Partial<AgentProposalCard> | undefined;
  return raw?.kind === "agent_proposal" && raw.params?.draft && typeof raw.expiresAt === "string"
    ? (raw as AgentProposalCard)
    : null;
}

/** The right hand's team card (ADR 0137 §10), or null. */
export function teamProposalOf(meta: Record<string, unknown> | null | undefined): TeamProposalCard | null {
  const raw = meta?.actionCard as Partial<TeamProposalCard> | undefined;
  return raw?.kind === "team_proposal" && Array.isArray(raw.params?.agents) && typeof raw.expiresAt === "string"
    ? (raw as TeamProposalCard)
    : null;
}

/**
 * Where a proposal stands: waiting for a person (also while someone creates it), expired, created, denied, or
 * superseded by a newer card for the same agent.
 */
export function proposalStatus(
  card: AgentProposalCard,
  now = Date.now(),
): "open" | "expired" | "created" | "denied" | "superseded" {
  if (card.state === "created" || card.state === "denied" || card.state === "superseded") return card.state;
  return Date.parse(card.expiresAt) <= now ? "expired" : "open";
}

/**
 * How a proposal of a new agent ended and who did it, for its card: "Criado por você", "Recusado por Ana", "Expirou"
 * (nobody decided one that ran out), or that a newer card took its place. `decider`: the name of who decided, when
 * the viewer can read it; without one it says only how it ended.
 */
export function agentProposalEnd(
  t: TFunction,
  card: AgentProposalCard,
  status: Exclude<ReturnType<typeof proposalStatus>, "open">,
  meId: string | null,
  decider: string | undefined,
): string {
  if (status === "expired") return t("approval.expired");
  if (status === "superseded") return t("rightHand.card.superseded");
  const mine = card.decidedByUserId !== null && card.decidedByUserId === meId;
  if (status === "created")
    return mine
      ? t("actionCard.agentProposal.createdByYou")
      : decider
        ? t("actionCard.agentProposal.createdBy", { name: decider })
        : t("actionCard.agentProposal.created");
  return mine
    ? t("rightHand.card.declinedByYou")
    : decider
      ? t("rightHand.card.declinedBy", { name: decider })
      : t("proposals.refused");
}

/** "Pensa com Claude Max", "Pensa pela API", "Sem IA ainda…": the AI a proposal suggests. */
export const suggestedAiText = (t: TFunction, ai: SuggestedAi) =>
  ai.kind === "account"
    ? t("actionCard.agentProposal.aiAccount", { account: ai.label })
    : t(ai.kind === "model" ? "actionCard.agentProposal.aiModel" : "actionCard.agentProposal.aiNone");

/** A created proposal's routine nobody made yet (its agent wasn't where it reports): it can still be made. */
export const routineLeft = (card: AgentProposalCard) =>
  card.state === "created" && !!card.agentId && !!card.params.draft.routine && !card.routineId;

/** The draft's connector levels as "Criar agente" keeps them (by connection; the rest none). */
export const draftLevels = (draft: AgentDraft): Record<string, Level> =>
  Object.fromEntries(draft.access.map((a) => [a.connectionId, a.level]));

/**
 * The draft's mailbox levels the reviewer gives (their own mailboxes: only a mailbox's owner gives an agent access to
 * it), as "Criar agente" keeps them.
 */
export const draftMailLevels = (draft: AgentDraft, meId: string): Record<string, Level> =>
  Object.fromEntries((draft.mail ?? []).filter((m) => m.ownerUserId === meId).map((m) => [m.accountId, m.level]));

/** Who gives a line of a proposal: an admin (a channel, an app), or only one person (their mailbox). */
export type LineGiver = { who: "admin" } | { who: "person"; userId: string };

/**
 * A line of what a proposed agent gets, as its card lists it: a channel, an app or a mailbox at a level, its routine.
 * `given`: created in one click, whether it got it (null while open, or when it was created from the review). `needs`:
 * who gives it when the viewer can't (open), or when nobody did yet (created in one click).
 */
export interface ProposalLine {
  key: string;
  kind: "channel" | "app" | "mail" | "routine" | "setting" | "approvals";
  /** The channel's, connection's or mailbox's id (the routine: its name; a setting: `settingKey`). */
  id: string;
  level?: "read" | "write";
  given: boolean | null;
  needs: LineGiver | null;
}

/** The lines of a proposal's card for this viewer (who may manage agents: `admin`). */
export function proposalLines(card: AgentProposalCard, viewer: { userId: string; admin: boolean }): ProposalLine[] {
  const { draft } = card.params;
  const status = proposalStatus(card);
  const applied = status === "created" ? card.applied : undefined;
  const settings = applied && (applied.settings ?? []);
  const admin: LineGiver = { who: "admin" };
  const line = (
    kind: ProposalLine["kind"],
    id: string,
    given: string[] | undefined,
    giver: LineGiver,
    viewerGives: boolean,
    level?: "read" | "write",
  ): ProposalLine => {
    const got = applied && given ? given.includes(id) : null;
    const needs = status === "open" ? (viewerGives ? null : giver) : got === false ? giver : null;
    return { key: `${kind}:${id}`, kind, id, ...(level ? { level } : {}), given: got, needs };
  };
  return [
    ...draft.channelIds.map((id) => line("channel", id, applied?.channelIds, admin, viewer.admin)),
    ...draft.access.map((a) => line("app", a.connectionId, applied?.connectionIds, admin, viewer.admin, a.level)),
    ...(draft.mail ?? []).map((m) =>
      line(
        "mail",
        m.accountId,
        applied?.mailAccountIds,
        { who: "person", userId: m.ownerUserId },
        // Only its owner gives it, admin or not; an admin who isn't sees who must.
        m.ownerUserId === viewer.userId,
        m.level,
      ),
    ),
    ...(draft.routine ? [routineLine(card, draft.routine, status, viewer.admin)] : []),
    // Its creator sets these (who talks to it, its skills…); a line refused when it was made waits for an admin, but
    // an AI account for its owner alone: the person it was proposed for (`propose_agent` takes no one else's).
    ...(draft.settings ?? []).map((l) =>
      l.field === "ai_account" && card.forUserId
        ? line(
            "setting",
            settingKey(l),
            settings,
            { who: "person", userId: card.forUserId },
            card.forUserId === viewer.userId,
          )
        : line("setting", settingKey(l), settings, admin, true),
    ),
    ...(draft.approvals ? [line("approvals", "approvals", settings, admin, viewer.admin)] : []),
  ];
}

/** Who a proposal says may talk to its agent, as "Criar agente" sends it; null: it didn't say. */
export function proposedAudience(
  draft: AgentDraft | undefined,
): { mode: AudienceMode; userIds: string[]; roleIds: string[] } | null {
  const to = draft?.settings?.find((l) => l.field === "audience")?.to as
    | { mode?: AudienceMode; userIds?: string[]; roleIds?: string[] }
    | undefined;
  return to?.mode ? { mode: to.mode, userIds: to.userIds ?? [], roleIds: to.roleIds ?? [] } : null;
}

/** One settings line of a draft, told apart from the others of its field; mirrors the server's `settingKey`. */
export const settingKey = (l: { field: string; channelId?: string; skillId?: string }) =>
  `${l.field}:${l.channelId ?? l.skillId ?? ""}`;

/** Its routine waits for whoever puts the agent in the channel it reports in (an admin), when nobody did yet. */
function routineLine(
  card: AgentProposalCard,
  routine: ProposedRoutine,
  status: ReturnType<typeof proposalStatus>,
  admin: boolean,
): ProposalLine {
  const applied = status === "created" ? card.applied : undefined;
  const given = status === "created" && (applied || card.routineId) ? Boolean(card.routineId) : null;
  const where = routine.reportsIn;
  const waits = !!where && !(applied ? applied.channelIds.includes(where) : admin);
  const needs = (status === "open" || given === false) && waits ? ({ who: "admin" } as const) : null;
  return { key: "routine", kind: "routine", id: routine.name, given, needs };
}

/**
 * Whether a card's message words carry what it means, so they show with it: Lodi's week in words. Every other card
 * says it all itself (an Open card with no line of its own leads with those words, `openPageWords`), its message's
 * text only the fallback for pushes and the conversation list.
 */
export function cardKeepsWords(card: ActionCard | null): boolean {
  return card?.kind === "team_week";
}

export function actionCardOf(meta: Record<string, unknown> | null | undefined): ActionCard | null {
  const proposal =
    agentProposalOf(meta) ??
    teamProposalOf(meta) ??
    stretchCardOf(meta) ??
    usagePauseCardOf(meta) ??
    costlyProposalOf(meta) ??
    personLimitCardOf(meta) ??
    teamWeekCardOf(meta) ??
    calendarProposalCardOf(meta);
  if (proposal) return proposal;
  const raw = meta?.actionCard;
  if (!raw || typeof raw !== "object") return null;
  const bundle = raw as Partial<PackageCard>;
  if (
    bundle.kind === "agent_package" &&
    typeof bundle.forUserId === "string" &&
    typeof bundle.name === "string" &&
    typeof bundle.digest === "string" &&
    typeof bundle.state === "string" &&
    Array.isArray(bundle.agents) &&
    (bundle.mcps === undefined ||
      (Array.isArray(bundle.mcps) &&
        bundle.mcps.every(
          (mcp) =>
            mcp &&
            typeof mcp.url === "string" &&
            isHttpsUrl(mcp.url) &&
            typeof mcp.label === "string" &&
            typeof mcp.why === "string" &&
            Array.isArray(mcp.agents) &&
            mcp.agents.length > 0 &&
            mcp.agents.every((a) => typeof a === "string"),
        ))) &&
    (bundle.plugins === undefined ||
      (Array.isArray(bundle.plugins) &&
        bundle.plugins.every(
          (p) => p && typeof p.plugin === "string" && typeof p.agent === "string" && typeof p.why === "string",
        ))) &&
    Array.isArray(bundle.schedules) &&
    bundle.totals
  )
    return bundle as PackageCard;
  const workspace = workspaceActionCardOf(raw);
  if (workspace) return workspace;
  const rules = ruleChoiceCardOf(raw);
  if (rules) return rules;
  if ((raw as { kind?: unknown }).kind === "settings_proposal") {
    const r = raw as { forUserId?: unknown; proposalIds?: unknown; delegate?: CardDelegate | null };
    const proposalIds = Array.isArray(r.proposalIds)
      ? r.proposalIds.filter((id): id is string => typeof id === "string")
      : [];
    return proposalIds.length > 0
      ? {
          kind: "settings_proposal",
          forUserId: typeof r.forUserId === "string" ? r.forUserId : null,
          proposalIds,
          delegate: r.delegate ?? null,
        }
      : null;
  }
  const card = raw as { kind?: unknown; forUserId?: unknown; params?: unknown };
  if (!card.params || typeof card.params !== "object") return null;
  const p = card.params as Record<string, unknown>;
  const forUserId = typeof card.forUserId === "string" ? card.forUserId : null;
  const why = typeof p.why === "string" ? p.why : "";
  if (card.kind === "connect_app") {
    const settled = (raw as { connectionId?: unknown }).connectionId;
    return {
      kind: "connect_app",
      forUserId,
      ...(typeof p.connector === "string" ? { connector: p.connector } : {}),
      ...(typeof p.url === "string" && isHttpsUrl(p.url) ? { url: p.url } : {}),
      ...(p.signIn === "oauth" || p.signIn === "key" || p.signIn === "open" ? { signIn: p.signIn } : {}),
      ...(strings(p.scopes).length ? { scopes: strings(p.scopes).slice(0, 12) } : {}),
      ...(strings(p.deciderIds).length ? { deciderIds: strings(p.deciderIds).slice(0, 3) } : {}),
      why,
      ...(typeof settled === "string" ? { connectionId: settled } : {}),
    };
  }
  if (card.kind === "proxy_setup") {
    const r = raw as { savedAt?: unknown; exit?: { ip?: unknown; country?: unknown; failed?: unknown } };
    if (typeof p.label !== "string") return null;
    const failed = r.exit?.failed;
    return {
      kind: "proxy_setup",
      forUserId,
      label: p.label,
      hasAuth: p.hasAuth === true,
      machineId: typeof p.machineId === "string" ? p.machineId : null,
      machineName: typeof p.machineName === "string" ? p.machineName : null,
      why,
      ...(typeof r.savedAt === "string" ? { savedAt: r.savedAt } : {}),
      ...(typeof r.exit?.ip === "string"
        ? { exit: { ip: r.exit.ip, country: typeof r.exit.country === "string" ? r.exit.country : null } }
        : failed === "unreachable" || failed === "auth" || failed === "refused"
          ? { exit: { failed } }
          : {}),
    };
  }
  if (card.kind === "install_skill") {
    if (typeof p.file === "string" && typeof p.name === "string") {
      const skills = Array.isArray(p.skills) ? p.skills.filter((n): n is string => typeof n === "string") : [];
      return { kind: "install_skill", forUserId, file: { id: p.file, name: p.name, skills }, why };
    }
    return typeof p.url === "string" && isHttpsUrl(p.url)
      ? { kind: "install_skill", forUserId, url: p.url, why }
      : null;
  }
  if (card.kind === "update_skills") {
    const skillIds = Array.isArray(p.skillIds) ? p.skillIds.filter((id): id is string => typeof id === "string") : [];
    return skillIds.length > 0 ? { kind: "update_skills", forUserId, skillIds, why } : null;
  }
  if (card.kind === "approvals") {
    const approvalIds = strings(p.approvalIds);
    return approvalIds.length > 0
      ? { kind: "approvals", forUserId, approvalIds, why, ...(p.digest === true ? { digest: true } : {}) }
      : null;
  }
  if (card.kind === "member_changes") {
    const rows = (Array.isArray(p.rows) ? p.rows : []).flatMap((r): MemberChangeRow[] => {
      const row = (r ?? {}) as Record<string, unknown>;
      if (typeof row.userId !== "string") return [];
      const who = { userId: row.userId, name: typeof row.name === "string" ? row.name : "" };
      if (row.remove === true) return [{ ...who, remove: true }];
      if (row.role === "owner" || row.role === "member") return [{ ...who, role: row.role }];
      const addRoleIds = strings(row.addRoleIds);
      const removeRoleIds = strings(row.removeRoleIds);
      return addRoleIds.length || removeRoleIds.length ? [{ ...who, addRoleIds, removeRoleIds }] : [];
    });
    return rows.length > 0 ? { kind: "member_changes", forUserId, rows, why } : null;
  }
  if (card.kind === "voice_setup") return { kind: "voice_setup", forUserId, why };
  if (card.kind === "open_page") {
    if (!isAppPage(p.page)) return null;
    return {
      kind: "open_page",
      forUserId,
      page: p.page,
      ...(typeof p.agentId === "string" ? { agentId: p.agentId } : {}),
      ...(typeof p.channelId === "string" ? { channelId: p.channelId } : {}),
      why,
    };
  }
  if (card.kind === "invite_people") {
    const emails = Array.isArray(p.emails) ? p.emails.filter((e): e is string => typeof e === "string") : [];
    return emails.length > 0 ? { kind: "invite_people", forUserId, emails, why } : null;
  }
  if (card.kind !== "connect_ai") return null;
  return {
    kind: "connect_ai",
    forUserId: typeof card.forUserId === "string" ? card.forUserId : null,
    ...(typeof p.what === "string" && STEPS.has(p.what) ? { what: p.what as ConnectAiStep } : {}),
    ...(typeof p.provider === "string" ? { provider: p.provider } : {}),
    agentIds: Array.isArray(p.agentIds) ? p.agentIds.filter((id): id is string => typeof id === "string") : [],
    why: typeof p.why === "string" ? p.why : "",
  };
}

/**
 * Done once every agent the card names can think, and for a plan's card thinks with that plan. A card that
 * names no agent (an organization's key) stays a button: nothing live says which key it was for.
 */
export function connectAiDone(
  card: ConnectAiCard,
  status: AiStatus | undefined,
  agentById: ReadonlyMap<string, Pick<Agent, "brain">>,
) {
  if (!status || card.agentIds.length === 0) return false;
  const brain = card.what === "claude" || card.what === "chatgpt" ? PLAN_BRAIN[card.what] : null;
  return card.agentIds.every(
    (id) => aiStateOf(status, id) === "ready" && (!brain || agentById.get(id)?.brain?.kind === brain),
  );
}

/**
 * Done once the workspace has it working: a connection of its catalog entry, or a server at its address, whose sign-in
 * still works (one to reconnect opens the card again).
 */
export const connectAppDone = (
  card: ConnectAppCard,
  items: readonly (Pick<ConnectedItem, "def" | "server"> & Partial<Pick<ConnectedItem, "needsReconnect" | "id">>)[],
) => connectAppItem(card, items) !== undefined;

/** The connection that does what the card asks, working now (the one that settled it first), or undefined. */
export const connectAppItem = <
  T extends Pick<ConnectedItem, "def" | "server"> & Partial<Pick<ConnectedItem, "needsReconnect" | "id">>,
>(
  card: ConnectAppCard,
  items: readonly T[],
): T | undefined => {
  const working = items.filter((i) => !i.needsReconnect);
  const settled = card.connectionId ? working.find((i) => i.id === card.connectionId) : undefined;
  if (settled) return settled;
  return card.connector
    ? working.find((i) => i.def?.id === card.connector)
    : card.url
      ? working.find((i) => serverCovers(i.server?.serverUrl, card.url))
      : undefined;
};

/** How a server by address signs in and what it asks, in one line ("Signs in with an account · Asks for: read, write"). */
export function connectSignInLine(t: TFunction, card: Pick<ConnectAppCard, "signIn" | "scopes">) {
  if (!card.signIn) return "";
  const how = t(`actionCard.connect_app.signIn_${card.signIn}`);
  return card.scopes?.length
    ? `${how} · ${t("actionCard.connect_app.scopes", { scopes: card.scopes.join(", ") })}`
    : how;
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * Whether a people card's row is settled now, by the members list: the person's ownership or roles hold, or they are
 * gone (removed, or left: nothing is left to apply to them).
 */
export function memberRowDone(row: MemberChangeRow, members: readonly Pick<Member, "userId" | "role" | "roleIds">[]) {
  const m = members.find((x) => x.userId === row.userId);
  if (!m) return true;
  if ("remove" in row) return false;
  if ("role" in row) return m.role === row.role;
  const has = new Set(m.roleIds ?? []);
  return row.addRoleIds.every((id) => has.has(id)) && row.removeRoleIds.every((id) => !has.has(id));
}

/**
 * What a people card's row does, in the reader's words: "Gets Owner", "Loses Sales", "Gets Sales · Loses Support",
 * "Remove from workspace". A role that is gone is left out.
 */
export function memberRowText(t: TFunction, row: MemberChangeRow, roleName: (id: string) => string | undefined) {
  if ("remove" in row) return t("members.remove.item");
  if ("role" in row)
    return t(row.role === "owner" ? "rightHand.people.gets" : "rightHand.people.loses", { roles: t("roles.owner") });
  const names = (ids: string[]) => ids.flatMap((id) => roleName(id) || []).join(", ");
  return [
    row.addRoleIds.length ? t("rightHand.people.gets", { roles: names(row.addRoleIds) }) : "",
    row.removeRoleIds.length ? t("rightHand.people.loses", { roles: names(row.removeRoleIds) }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The key a row's change asks of whoever applies it, as the members screen does: owners make and unmake owners and
 * remove one, who manages members does the rest. The server checks again at the click.
 */
export const memberRowNeeds = (
  row: MemberChangeRow,
  members: readonly Pick<Member, "userId" | "role">[],
): Permission =>
  "role" in row || ("remove" in row && members.find((m) => m.userId === row.userId)?.role === "owner")
    ? "manage_owners"
    : "manage_members";

/** Why a viewer who may apply no open row can't: a row only owners apply, else one for who manages members. */
export const memberRowsBlocked = (open: readonly MemberChangeRow[], may: (row: MemberChangeRow) => boolean) =>
  open.some((r) => "role" in r && !may(r)) ? "rightHand.people.onlyOwners" : "rightHand.people.onlyAdmins";

/** The roles a row leaves the person with: theirs now, with its roles given and taken. */
export const rolesAfter = (row: { addRoleIds: string[]; removeRoleIds: string[] }, now: readonly string[] = []) => [
  ...new Set([...now.filter((id) => !row.removeRoleIds.includes(id)), ...row.addRoleIds]),
];

/** Done once every address is invited (an invitation open or accepted), by the invitations the viewer may list. */
export const inviteDone = (card: InviteCard, invited: readonly string[]) => {
  const have = new Set(invited.map((e) => e.toLowerCase()));
  return card.emails.every((e) => have.has(e.toLowerCase()));
};

/** Done once the library has a skill installed from the card's link, or every skill its .zip names. */
export const installSkillDone = (card: InstallSkillCard, skills: readonly Pick<Skill, "sourceUrl" | "name">[]) =>
  card.file
    ? card.file.skills.length > 0 && card.file.skills.every((name) => skills.some((s) => s.name === name))
    : skills.some((s) => s.sourceUrl === card.url);

/** What the card offers to install, as it shows: its link, or its .zip's name. */
export const installSkillSource = (card: InstallSkillCard) => card.file?.name ?? card.url ?? "";

/**
 * The install an agent's card opened: its own link (or its .zip's Drive id) and the agent that posted it (kept by the
 * app that opened it).
 */
export interface CardInstall {
  url: string;
  agentId: string;
}

/** A kept `CardInstall` read back (JSON), or null when it isn't one. */
export function cardInstallOf(raw: string | null | undefined): CardInstall | null {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<CardInstall> | null;
    return typeof v?.url === "string" && typeof v.agentId === "string" ? { url: v.url, agentId: v.agentId } : null;
  } catch {
    return null;
  }
}

/**
 * The agent that what installs may go on for: only the one whose card opened the install, named by the screen it
 * opened (`agent`), and only for that card's own link. A link typed over it or a repository picked instead goes on for
 * nobody, and so does a link to the screen that merely names an agent.
 */
export const cardInstallAgent = (from: CardInstall | null | undefined, url?: string, agent?: string) =>
  from && agent && from.agentId === agent && from.url === url?.trim() ? agent : undefined;

/**
 * Where a skill of an update card stands: `waiting` (its update changes files that run), `done` (its link was read
 * after the card was posted and nothing waits) or `open` (to update from its link). A skill that's gone counts as done.
 */
export function skillUpdateState(skill: Pick<Skill, "checkedAt" | "pendingUpdate"> | undefined, postedAt: string) {
  if (!skill) return "done" as const;
  if (skill.pendingUpdate && !skill.pendingUpdate.dismissed) return "waiting" as const;
  return skill.checkedAt && skill.checkedAt >= postedAt ? ("done" as const) : ("open" as const);
}

/**
 * The right hand's card of a workspace change (`workspace_action`), or null: an action of its catalog for whoever may,
 * with the words of its sentence (`rightHand.action.{action}`).
 */
export function workspaceActionCardOf(raw: unknown): WorkspaceActionCard | null {
  const c = (raw ?? {}) as Partial<WorkspaceActionCard>;
  if (c.kind !== "workspace_action" || !c.params || typeof c.params.action !== "string") return null;
  const words = Object.fromEntries(
    Object.entries(c.params.words ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
  return {
    kind: "workspace_action",
    forUserId: typeof c.forUserId === "string" ? c.forUserId : "",
    params: {
      action: c.params.action,
      input: c.params.input && typeof c.params.input === "object" ? c.params.input : {},
      words,
      needs: typeof c.params.needs === "string" ? c.params.needs : null,
      why: typeof c.params.why === "string" ? c.params.why : "",
      ...(c.params.refused === true ? { refused: true } : {}),
      ...(c.params.self === true ? { self: true } : {}),
    },
    state: c.state === "applied" || c.state === "dismissed" ? c.state : "pending",
    decidedByUserId: typeof c.decidedByUserId === "string" ? c.decidedByUserId : null,
    decidedAt: typeof c.decidedAt === "string" ? c.decidedAt : null,
    askedAt: typeof c.askedAt === "string" ? c.askedAt : null,
  };
}

/** The addresses an applied invite card sent an invitation to: its sentence then says what happened. */
const invitedBy = (card: WorkspaceActionCard) =>
  card.params.action === "invite_people" && card.state === "applied" ? listed(card.params.words.invited) : [];

/**
 * Whether the card's sentence says what happened (an applied invite card's "Convites enviados para …"): nothing over
 * it then says that it proposes a change.
 */
export const actionCardSaysDone = (card: WorkspaceActionCard) => invitedBy(card).length > 0;

/**
 * The card's sentence: `rightHand.action.{action}`, or the plain one for an action this build doesn't know. An invite
 * card that was applied says who got an invitation instead of what it would do.
 */
export const actionCardKey = (card: WorkspaceActionCard) =>
  actionCardSaysDone(card)
    ? "rightHand.action.invite_people_sent"
    : (WORKSPACE_ACTION_IDS as readonly string[]).includes(card.params.action)
      ? `rightHand.action.${workspaceActionContext(card.params.action, card.params.words)}`
      : "rightHand.action.other";

/** The values of the card's sentence, in the reader's language (`workspaceActionWords`). */
export const actionCardWords = (card: WorkspaceActionCard, t: TFunction): Record<string, string | number> => {
  const invited = invitedBy(card);
  return invited.length > 0
    ? { emails: joinNames(invited, t), count: invited.length }
    : workspaceActionWords(card.params.action, card.params.words, t);
};

/**
 * Everything else the card changes, under its sentence, so whoever applies it from their inbox sees all of it: what a
 * role or a channel's exception gives or takes in the permissions' own words ("conversar, dar missões e editar a wiki";
 * "+ editar a wiki, − aprovar ações"), a new name, where a role moves, a channel turned private, a new budget. Empty when
 * the sentence says it all. An invite card's lines are each their own (a line break between them), its roles a
 * sentence ("Com os cargos Vendas e Suporte.").
 */
export function actionCardDetail(card: WorkspaceActionCard, t: TFunction, locale = "en"): string {
  const input = card.params.input;
  const keys = (v: unknown) => (Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []);
  const short = (k: string) => t(`permissions.${k}.short` as never, { defaultValue: k }) as string;
  const change = (add: unknown, take: unknown) =>
    [...keys(add).map((k) => `+ ${short(k)}`), ...keys(take).map((k) => `− ${short(k)}`)].join(", ");
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const parts = (...p: (string | false)[]) => p.filter(Boolean).join(" · ");
  const renamed = text(input.name) && `→ ${text(input.name)}`;
  switch (card.params.action) {
    case "create_role":
      return joinNames(keys(input.permissions).map(short), t);
    case "update_role":
      return parts(renamed, change(input.add_permissions, input.remove_permissions));
    case "move_role":
      return `${input.above === true ? "↑" : "↓"} ${card.params.words.other ?? ""}`.trim();
    case "set_permission_holders": {
      // Who has it once applied: everyone, then each role named; on the computers' ladder, each with its step, a line
      // each.
      const roles = (Array.isArray(input.roles) ? input.roles : []) as { name?: unknown; level?: unknown }[];
      const holders = [
        ...(Number(input.everyone) > 0
          ? [{ name: t("rolesPage.everyoneName") as string, level: Number(input.everyone) }]
          : []),
        ...roles.filter((r) => Number(r.level) > 0).map((r) => ({ name: text(r.name), level: Number(r.level) })),
      ];
      if (holders.length === 0) return t("rightHand.action.holdersOwnersOnly") as string;
      return input.row === COMPUTERS_ROW
        ? holders.map((h) => `${h.name}: ${short(COMPUTER_KEYS[h.level - 1] ?? "")}`).join("\n")
        : joinNames(
            holders.map((h) => h.name),
            t,
          );
    }
    case "set_channel_permissions":
      return change(input.allow, input.deny) || (t("channel.perms.clear") as string);
    case "update_channel":
      return parts(
        text(input.name) && `→ #${text(input.name).replace(/^#/, "")}`,
        text(input.topic),
        typeof input.private === "boolean" &&
          (t(input.private ? "channel.visibilityPrivate" : "channel.visibilityPublic") as string),
        typeof input.reply_in_threads === "boolean" &&
          (t(input.reply_in_threads ? "channel.replyInThreads" : "channel.replyInChannel") as string),
      );
    case "update_workspace":
      return parts(
        renamed,
        text(input.timezone),
        typeof input.default_budget_usd === "number" &&
          (t("agent.budgetDefaultChoice", {
            amount: t("agentPage.perMonth", { amount: formatUsd(locale, input.default_budget_usd) }),
          }) as string),
      );
    case "decide_join_request":
      return input.approve === true
        ? keys(input.roleNames)
            .map((n) => `+ ${n}`)
            .join(", ")
        : text(input.reason);
    case "invite_people":
      // The roles every address gets and, once sent, each address left out with why, a line each. Nothing on the
      // card resends: an address that held an invitation is only said.
      return [
        keys(input.roleNames).length > 0 &&
          (t("rightHand.action.invite_roles", {
            roles: joinNames(keys(input.roleNames), t),
            count: keys(input.roleNames).length,
          }) as string),
        ...INVITE_LEFT_OUT.flatMap((status) =>
          listed(card.params.words[status]).map(
            (email) => t(`members.batch.${status === "already_invited" ? "had_invite" : status}`, { email }) as string,
          ),
        ),
      ]
        .filter(Boolean)
        .join("\n");
    case "remove_ai_key":
      return text(card.params.words.provider);
    // Each number named, a line each: where it is read, and when less is the good way.
    case "track_kpi":
      return (Array.isArray(input.kpis) ? (input.kpis as Record<string, unknown>[]) : [])
        .map((k) => {
          const kind =
            k.sourceKind === "routine" ? "kpiRoutine" : k.sourceKind === "database" ? "kpiDatabase" : "kpiWidget";
          const from = t(`rightHand.action.${kind}`, { name: text(k.name), source: text(k.sourceName) }) as string;
          return k.higherIsBetter === false ? `${from} · ${t("rightHand.action.kpiLower")}` : from;
        })
        .join("\n");
    // What it covers and where to undo it, the line under the approval card's own "Aprovar sempre".
    case "approve_always":
      return approveAlwaysHint(
        t,
        { approveAlways: alwaysKindOfWords(card.params.words) },
        card.params.words.agent ?? "",
      );
    // What the level means, in the same line as its choice on the agent's page.
    case "set_approvals_level":
    case "set_agent_approvals_level":
      return text(input.level) ? (t(`approvalsLevel.${text(input.level)}.text` as never) as string) : "";
    default:
      return "";
  }
}

/**
 * Why an address on an applied invite card got no invitation, as the server's words name it (`words.{status}`).
 * `already_invited` comes only in the answer to the tap of whoever applied it: the stored card never says it.
 */
const INVITE_LEFT_OUT = ["already_invited", "already_member", "invalid_email"] as const;
/** The addresses of one of the server's words ("a@example.com, b@example.com"). */
const listed = (word: string | undefined) => (word ? word.split(", ").filter(Boolean) : []);

/** The mark beside the card's sentence, by what it changes: a channel, people, an AI key, else the workspace. */
export const actionCardMark = (card: WorkspaceActionCard): "channel" | "members" | "key" | "shield" => {
  const { action } = card.params;
  if (action.includes("channel")) return "channel";
  return action === "invite_people" ? "members" : action === "remove_ai_key" ? "key" : "shield";
};

/** A change nothing brings back (a role, a channel or a key deleted): its button reads as a danger. */
export const actionCardDestroys = (card: WorkspaceActionCard) => /^(delete|remove)_/.test(card.params.action);

/** The words of the button that does what the card says: "Apagar" on one that deletes, else "Aplicar". */
export const actionCardApplyKey = (card: WorkspaceActionCard) =>
  actionCardDestroys(card) ? "rightHand.card.delete" : "rightHand.card.apply";

/**
 * Whether this viewer gets Aplicar on the card: the key its screen asks for, unless they are the person it was for and
 * the screen already refused them (a role above theirs), who sends it on instead. The server checks again either way.
 */
export const mayApplyCard = (
  card: WorkspaceActionCard,
  viewer: { userId: string; may: (key: Permission) => boolean },
) =>
  !(card.forUserId === viewer.userId && card.params.refused) &&
  // Their own status or notifications: only theirs to apply.
  !(card.params.self && card.forUserId !== viewer.userId) &&
  (card.params.needs === null || viewer.may(card.params.needs));

/** The package's hand of cards. A pair stays in place as either comes forward. In a larger
 * team the current agent sits between its neighbours, including across the last/first edge. */
export function packageFan(total: number, active: number) {
  if (total === 0) return { previous: 0, next: 0, cards: [] };
  const previous = (active + total - 1) % total;
  const next = (active + 1) % total;
  const order = total < 2 ? [0] : total === 2 ? [0, 1] : [previous, active, next];
  return {
    previous,
    next,
    cards: order.map((index, i) => ({
      index,
      angle: total === 2 ? (i === 0 ? -7 : 7) : (i - (order.length - 1) / 2) * 10,
      selected: active === index,
    })),
  };
}

/** The same counts and outcome on both screens. */
export function packageWords(t: TFunction, card: PackageCard) {
  const { skills, pages, columns, tasks, routines, scripts } = card.totals;
  const counts = [
    { label: t("skills.title"), total: skills },
    { label: t("wiki.title"), total: pages },
    { label: t("agentPackage.columns"), total: columns },
    { label: t("issues.title"), total: tasks },
    { label: t("routines.title"), total: routines },
  ].filter((row) => row.total > 0);
  const end =
    card.state === "installed"
      ? t("agentPackage.installed", { name: card.name })
      : card.state === "declined"
        ? t("agentPackage.declined")
        : card.state === "invalid"
          ? t(`agentPackage.${card.problem ?? "archive"}`)
          : null;
  const notes = scripts ? [t("agentPackage.scripts", { total: scripts })] : [];
  return { counts, notes, end };
}

/** Review text comes from the archive. Both screens render it as plain text, including file and folder names. */
export function packageSections(t: TFunction, locale: string, data: PackageDetails) {
  const rows: { title: string; text: string }[] = [];
  for (const agent of data.agents) rows.push({ title: `${agent.name} · @${agent.handle}`, text: agent.instructions });
  for (const mcp of data.mcps ?? []) {
    rows.push({
      title: `${t("agentPackage.apps")} · ${mcp.label}`,
      text: [mcp.why, mcp.agents.map((a) => `@${a}`).join(" · "), mcp.connector ?? mcp.url].join("\n"),
    });
  }
  for (const request of data.plugins ?? []) {
    rows.push({
      title: `${t("plugins.settings.title")} · ${isPluginId(request.plugin) ? pluginName(t, request.plugin) : request.plugin}`,
      text: [request.why, `@${request.agent}`].join("\n"),
    });
  }
  for (const skill of data.skills)
    rows.push({
      title: `${t("skills.title")} · ${skill.name}`,
      text: [
        skill.description,
        skill.body,
        ...skill.files.map((f) => `${f.path} · ${formatBytes(locale, f.size)}`),
      ].join("\n\n"),
    });
  for (const page of data.wiki)
    rows.push({ title: [t("wiki.title"), page.folder, page.title].filter(Boolean).join(" / "), text: page.body });
  if (data.board) {
    rows.push({
      title: `${t("issues.board")} · ${data.board.name}`,
      text: data.board.columns.map((c) => `${c.name} · ${t(`issues.status.${c.stage}`)}`).join("\n"),
    });
    for (const task of data.board.tasks)
      rows.push({
        title: [task.column, task.title, task.agent ? `@${task.agent}` : ""].filter(Boolean).join(" · "),
        text: task.description,
      });
  }
  // When each routine runs on its own, first: what installing it agrees to. Local wall time in the named zone.
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  const days = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
  for (const r of data.routines) {
    const day = r.weekdays.length
      ? r.weekdays.map((code) => weekday.format(new Date(Date.UTC(2024, 0, 1 + days.indexOf(code))))).join(", ")
      : t("agentPackage.daily");
    rows.push({ title: `${r.name} · @${r.agent}`, text: `${day} ${r.time} (${r.timezone})\n\n${r.prompt}` });
  }
  return rows;
}
