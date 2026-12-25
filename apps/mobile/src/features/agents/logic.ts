import type {
  Agent,
  AgentAccess,
  AgentBrainLine,
  AgentForYouItem,
  AgentGroup,
  AgentStatusLine,
  AgentUsage,
  Approval,
  ApprovalsLevel,
  DirectMessage,
  MediaKind,
  Memory,
  OrgSummary,
  PreviewMeta,
  Proposal,
} from "@agenteschat/client";
import { asksAt, type Level, levelOf, resourcesOf } from "@agenteschat/client/lib/access-levels";
import { agentSections } from "@agenteschat/client/lib/agent-groups";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { dateFormat, formatPercent, lowerFirst, numberFormat } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { planLabel, planOfAccount } from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { planMeterText, usageShown } from "@agenteschat/client/lib/plan-usage";
import { isOutOfOffice } from "@agenteschat/client/lib/presence";
import { type ChangeState, changeState, removalOf, reviewWords } from "@agenteschat/client/lib/proposals";
import { isAuto, makerName } from "@agenteschat/client/lib/providers";
import { splitPinned } from "@agenteschat/client/lib/sidebar-view";
import { breaksAfterAt } from "@agenteschat/client/lib/text";
import { type WorkItem, workByAgent } from "@agenteschat/client/lib/working";
import { planLine } from "@agenteschat/ui/plan-state";
import type { TFunction } from "i18next";
import { latestFirst } from "../chats/logic";
import { daysAgo, genderOf, previewOf } from "../shared/logic";

/**
 * Who is working now (runs in progress and active missions), the crew on
 * Início, and what an agent's profile shows about its month.
 */

export { type WorkItem, workByAgent, workingNow } from "@agenteschat/client/lib/working";

/** Agents with something in progress. */
export const busyAgents = (work: WorkItem[]) => new Set(work.map((w) => w.agentId));

/** Conversations where an agent is on something now (an agent DM shows "trabalhando…"). */
export const busyChannels = (work: WorkItem[]) => new Set(work.map((w) => w.channelId));

/** One agent on Agentes: what waits on you, what it is on (working) or its last conversation (free). */
export interface TeamLine {
  agent: Agent;
  /** What it is on now; null when free, or at work where you don't read (its line says the bare state). */
  work: WorkItem | null;
  /** Waiting on you: the request asked first (the exact item), and how many there are. */
  approval: Pick<Approval, "id" | "title" | "createdAt"> | null;
  waitingCount: number;
  /** Waiting: since it asked. Working: since when. Free: its DM's last message. */
  at: string | null;
  /** Free: the last message of its DM (one line), else null. */
  preview: string | null;
  /** Free: that message's body was written by the server; show it in the reader's language (`previewBody`). */
  previewMeta?: PreviewMeta | null;
  /** Free: that message was a GIF or a sticker with no text (ADR 0091): its word stands for it. */
  previewMedia?: MediaKind | null;
  /** Its brain's computer is offline and it waits for it ("Esperando o MacBook Air"): the computer's name. */
  computer?: string;
}

/**
 * Agentes: "Esperando você" (agents with a request you may decide, the one asked
 * first; `waiting` as `waitingApprovals` gives it), "Trabalhando agora" (in `workByAgent` order:
 * missions, then the newest runs, then those at work where you don't read, `atWork`) and "Livres" (the latest
 * conversation first, then by name), each agent once.
 */
export function teamLines(
  agents: Agent[],
  work: WorkItem[],
  dms: Pick<DirectMessage, "with" | "lastMessage">[],
  waitingOnYou: Pick<Approval, "id" | "agentId" | "title" | "createdAt">[] = [],
  /** Agents waiting for an offline computer (`waitingComputerByAgent`): never "working", listed first in Livres. */
  offline: ReadonlyMap<string, { name: string }> = new Map(),
  /**
   * Agents at work by their work for you (`AgentStatus.work`, ADR 0084 addendum), with since when: also work in places
   * you don't read, which `work` leaves out. A routine's is not "working" (the agent is out on it).
   */
  atWork: ReadonlyMap<string, string> = new Map(),
): { waiting: TeamLine[]; working: TeamLine[]; free: TeamLine[] } {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const waiting: TeamLine[] = [];
  const counts = new Map<string, number>();
  for (const a of waitingOnYou) counts.set(a.agentId, (counts.get(a.agentId) ?? 0) + 1);
  const firstWork = new Map(workByAgent(work).map((w) => [w.agentId, w]));
  for (const a of waitingOnYou) {
    const agent = byId.get(a.agentId);
    if (!agent || waiting.some((l) => l.agent.id === a.agentId)) continue;
    waiting.push({
      agent,
      work: firstWork.get(a.agentId) ?? null,
      approval: { id: a.id, title: a.title, createdAt: a.createdAt },
      waitingCount: counts.get(a.agentId) ?? 1,
      at: a.createdAt,
      preview: null,
    });
  }
  const asking = new Set(waiting.map((l) => l.agent.id));
  const working: TeamLine[] = [];
  for (const w of workByAgent(work)) {
    const agent = byId.get(w.agentId);
    if (agent && !asking.has(agent.id) && !offline.has(agent.id))
      working.push({ agent, work: w, approval: null, waitingCount: 0, at: w.since, preview: null });
  }
  for (const [id, since] of atWork) {
    const agent = byId.get(id);
    if (agent && !asking.has(id) && !offline.has(id) && !firstWork.has(id))
      working.push({ agent, work: null, approval: null, waitingCount: 0, at: since, preview: null });
  }
  const busy = new Set([...asking, ...working.map((l) => l.agent.id)]);
  const lastOf = new Map<string, NonNullable<DirectMessage["lastMessage"]>>();
  for (const d of dms) {
    if (d.with.type !== "agent" || !d.lastMessage) continue;
    const prev = lastOf.get(d.with.id);
    if (!prev || d.lastMessage.createdAt > prev.createdAt) lastOf.set(d.with.id, d.lastMessage);
  }
  const free = agents
    .filter((a) => !busy.has(a.id))
    .map((agent): TeamLine => {
      const last = lastOf.get(agent.id);
      return {
        agent,
        work: null,
        approval: null,
        waitingCount: 0,
        at: last?.createdAt ?? null,
        preview: last ? previewOf(last.body) || null : null,
        ...(last?.meta ? { previewMeta: last.meta } : {}),
        ...(last?.mediaKind ? { previewMedia: last.mediaKind } : {}),
        ...(offline.has(agent.id) ? { computer: offline.get(agent.id)?.name ?? "" } : {}),
      };
    })
    .sort((a, b) => {
      if (a.computer !== undefined || b.computer !== undefined) {
        if (a.computer === undefined) return 1;
        if (b.computer === undefined) return -1;
      }
      if (a.at && b.at) return latestFirst(a.at, b.at);
      if (a.at) return -1;
      if (b.at) return 1;
      return a.agent.name.localeCompare(b.agent.name);
    });
  return { waiting, working, free };
}

/**
 * Livres by the workspace's groups of agents (ADR 0083), as the web sidebar shows them: the agents in no group
 * (`group` null), in Livres' order, then each group with its free agents in the group's order, each section with its
 * pinned ones first (`pinned`, in their order; `pinnedCount` of them). Empty ones are left out, so with no groups
 * this is Livres alone.
 */
export function freeSections(
  free: TeamLine[],
  groups: readonly AgentGroup[] | undefined,
  pinned: readonly string[] = [],
): { group: AgentGroup | null; lines: TeamLine[]; pinnedCount: number }[] {
  const { ungrouped, groups: grouped } = agentSections(free, groups, (l) => l.agent.id);
  return [{ group: null, items: ungrouped }, ...grouped]
    .map(({ group, items }) => {
      const { top, rest } = splitPinned(items, pinned, (l) => l.agent.id);
      return { group, lines: [...top, ...rest], pinnedCount: top.length };
    })
    .filter((s) => s.lines.length > 0);
}

/** "há 4 min": how long ago, in the largest whole unit (under a minute: now). */
export type Ago = { unit: "now" } | { unit: "minutes" | "hours" | "days"; count: number };

export function agoOf(iso: string, now = Date.now()): Ago {
  const min = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(min) || min < 1) return { unit: "now" };
  if (min < 60) return { unit: "minutes", count: min };
  const h = Math.floor(min / 60);
  if (h < 24) return { unit: "hours", count: h };
  return { unit: "days", count: Math.floor(h / 24) };
}

/**
 * "Este mês": money only when the API gives it to this person (ADR 0026: members
 * see a percentage), else the share of the budget used, as the server says it
 * (`formatPercent` writes it, "<1%" for a little).
 */
export type Spend =
  | { kind: "money"; spentUsd: number; budgetUsd: number; fraction: number }
  | { kind: "percent"; percent: number; fraction: number };

interface MonthUsage {
  budgetUsedPercent: number;
  monthlyBudgetUsd?: number | null;
  defaultBudgetUsd?: number;
  usage?: AgentUsage | null;
}

export function spendOf(input: MonthUsage): Spend {
  const budget = input.monthlyBudgetUsd ?? input.defaultBudgetUsd ?? null;
  const fraction = Math.min(1, Math.max(0, input.budgetUsedPercent / 100));
  if (input.usage && budget != null && budget > 0)
    return {
      kind: "money",
      spentUsd: input.usage.costUsd,
      budgetUsd: budget,
      fraction: Math.min(1, Math.max(0, input.usage.costUsd / budget)),
    };
  return { kind: "percent", percent: Math.max(0, input.budgetUsedPercent), fraction };
}

/** The profile uses the same cached formatters for every agent in a language. */
export const profileFormats = (locale: string) => ({
  locale,
  money: numberFormat(locale, { style: "currency", currency: "USD" }),
  month: dateFormat(locale, { month: "long", timeZone: "UTC" }),
});

/** The account and the month's usage each have a destination and the full text column on the profile. */
export function profileAiRows(
  t: TFunction,
  { locale, money }: ReturnType<typeof profileFormats>,
  now: number,
  {
    brain,
    fallback,
    month,
    name,
    unpriced,
  }: {
    brain: AgentBrainLine | undefined;
    fallback: string | null;
    month: MonthUsage | null;
    name: string;
    unpriced: boolean;
  },
) {
  const shown = usageShown(brain, month?.budgetUsedPercent ?? 0);
  const meter = planMeterText(t, locale, new Date(now));
  const plan = shown.plan ? planLine(shown.plan.usage, meter, now) : null;
  // A plan may also have spent through the API. Keep the two amounts on a line of their own (ADR 0063 §5).
  const spend = shown.budget && month ? spendOf(month) : null;
  const budget = () => {
    if (!spend) return null;
    if (spend.kind === "percent") return `${formatPercent(locale, spend.percent)} ${t("mobile.agent.ofMonthBudget")}`;
    return t("settings.usageAgentLine", { spent: money.format(spend.spentUsd), budget: money.format(spend.budgetUsd) });
  };
  const usage = [
    [plan?.line, plan?.alert].filter(Boolean).join(" · "),
    budget(),
    !shown.plan && spend?.kind === "money" && spend.fraction >= 1
      ? t(`mobile.agent.exhausted${genderOf(name)}`, { name })
      : null,
    spend && unpriced ? t("endpoint.budgetUnpriced") : null,
  ]
    .filter(Boolean)
    .join("\n");
  const row = (label: string, sub: string | null) => ({ label, labelLines: 0, ...(sub ? { sub, subLines: 0 } : {}) });
  return {
    // The account is known even before the computer reports a usage window.
    thinks: row(t("mobile.intentAgents.thinks"), brain?.account ? breaksAfterAt(brain.account) : fallback),
    usage: row(t("agentPage.tabs.usage"), usage),
  };
}

/** "Pode usar": the apps it may use (granted or inherited), then the built-in groups, by label. */
export function canUse(access: AgentAccess | null | undefined): { key: string; label: string; app: boolean }[] {
  if (!access) return [];
  const on = (s: string) => s === "granted" || s === "inherited";
  const apps = access.connectors
    .filter((c) => access.all || on(c.state) || c.scopes.some((s) => on(s.state)))
    .map((c) => ({ key: `c:${c.connectionId}`, label: c.label, app: true }));
  const builtins = access.builtins
    .filter((s) => access.all || on(s.state) || s.tools.some((x) => on(x.state)))
    .map((s) => ({ key: `b:${s.scope}`, label: s.label, app: false }));
  return [...apps, ...builtins];
}

/* ---------- The profile as a teammate ("Perfil do agente") ---------- */

/** Openings of a system prompt that name the agent ("Você é o Theo, …", "You are Theo, …"). */
const SELF_INTRO = /^(voc[eê] [eé]|you are|tu [eé]s)(?=[\s,]|$)/i;
/** Longest role line the profile shows. */
const PLAIN_MAX = 90;

/**
 * Its role in one plain sentence, from what someone wrote it should do: the first sentence that isn't the
 * prompt's self-introduction ("Você é o Theo, desenvolvedor…" keeps what follows the comma), short, without
 * markdown, starting in upper case. Null when nothing plain is left (the profile then shows only the role).
 */
export function plainRole(instructions: string | null | undefined): string | null {
  const sentences = (instructions ?? "")
    .split(/\n+/)
    .flatMap((l) => l.split(/[.!?;]\s+/))
    .map((l) => previewOf(l).replace(/[.!?;:]+$/, ""));
  for (const sentence of sentences) {
    let line = sentence;
    // "Você é o Theo, desenvolvedor do Time" → "desenvolvedor do Time"; "Você é o Theo" alone → the next one.
    if (SELF_INTRO.test(line)) {
      const comma = line.indexOf(",");
      line = comma >= 0 ? line.slice(comma + 1).trim() : "";
    }
    if (line.length < 3) continue;
    if (line.length > PLAIN_MAX) {
      const cut = line.slice(0, PLAIN_MAX);
      line = `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).replace(/[,;:]$/, "")}…`;
    }
    return line.charAt(0).toUpperCase() + line.slice(1);
  }
  return null;
}

/**
 * Whether the profile shows the agent's status card under what it is on now (ADR 0084), so each thing is said once:
 * its own words always, and out of office always (it says when it is back); a line the server picked for its work
 * only while no running job's row says it; a wait unless it is the request already shown as a card.
 */
export function statusCardShown(
  line: Pick<AgentStatusLine, "by" | "kind"> | null | undefined,
  now: { working: boolean; asking: boolean },
): boolean {
  if (!line) return false;
  if (line.by === "self" || isOutOfOffice(line)) return true;
  if (line.by === "wait") return !(now.asking && line.kind === "waiting_approval");
  return !now.working;
}

/**
 * Only who answers for the agent (its owner, or who holds the role that does: ADR 0085, addendum of 2026-11-21) or who
 * reviews memory may correct or forget its memories (the server checks it again). `roleIds`: the viewer's roles.
 */
export function canEditMemories(
  agent: Pick<Agent, "ownerUserId" | "ownerRoleId"> | undefined,
  viewer: {
    id: string | null;
    org: Pick<OrgSummary, "permissions"> | null | undefined;
    roleIds?: readonly string[];
  },
): boolean {
  if (!viewer.id) return false;
  if (can(viewer.org, "review_memory")) return true;
  return Boolean(agent && ownsAgentAs(agent, viewer.id, viewer.roleIds ?? []));
}

/** Where a memory came from, said from the viewer's side. */
export type MemoryOrigin =
  | { kind: "saidDm"; at: string }
  | { kind: "saidChannel"; channel: string | null; at: string }
  | { kind: "wrote"; at: string }
  | { kind: "learned"; at: string };

export function memoryOrigin(m: Pick<Memory, "from" | "origin" | "editedByUserId" | "updatedAt">, meId: string | null) {
  if (m.from)
    return m.from.dm
      ? ({ kind: "saidDm", at: m.from.at } as const)
      : ({ kind: "saidChannel", channel: m.origin?.channel ?? null, at: m.from.at } as const);
  if (m.origin?.by === "person" && meId && m.editedByUserId === meId)
    return { kind: "wrote", at: m.origin.at } as const;
  return { kind: "learned", at: m.origin?.at ?? m.updatedAt } as const;
}

/** "O que sabe sobre você": the active ones, pinned first, then the newest. */
export function knownAboutMe(list: Memory[] | undefined): Memory[] {
  return (list ?? [])
    .filter((m) => !m.archived)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || latestFirst(a.updatedAt, b.updatedAt));
}

/**
 * What matters to people (their preferences, business facts, decisions) apart from the agent's playbook (its own
 * how-tos and lessons, ADR 0120 addendum), listed under "Como ela trabalha".
 */
export const byPlaybook = (list: Memory[]) => ({
  people: list.filter((m) => !m.playbook),
  playbook: list.filter((m) => m.playbook),
});

/** "hoje", "ontem" or the date, for "Você disse hoje". */
export type DayWord = { kind: "today" | "yesterday" } | { kind: "date"; iso: string };
export function dayWord(iso: string, now = new Date()): DayWord {
  const d = daysAgo(iso, now);
  if (d <= 0) return { kind: "today" };
  if (d === 1) return { kind: "yesterday" };
  return { kind: "date", iso };
}

/** One line of "O que fez por você": what to say (an i18n key under `mobile.intentAgents.did` + values), the icon, where it opens. */
export interface DidLine {
  key: string;
  icon: "issue" | "doc" | "code" | "wait" | "check" | "x" | "pen" | "chat" | "clock" | "hash";
  /** i18n key (relative to `mobile.intentAgents.did`) and its values for line 1. */
  title: { key: string; values: Record<string, string> };
  /** Line 2: a literal (a title) or an i18n key (relative to `mobile.intentAgents.did`). */
  sub: { text: string } | { key: string; values?: Record<string, string> } | null;
  href:
    | { kind: "issue"; number: number }
    | { kind: "chat"; channelId: string; threadId: string | null }
    | { kind: "file"; id: string }
    | { kind: "approval"; id: string }
    | null;
  at: string;
  /** Waits on the viewer now ("espera seu ok"). */
  waiting: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

const FILE_KIND: Record<string, string> = {
  document: "document",
  table: "table",
  diff: "diff",
  html: "document",
  diagram: "image",
  file: "file",
  block: "document",
  poll: "document",
};

/** "O que fez por você", in the profile's words (third person: "Abriu a issue #131"). */
export function didLines(items: AgentForYouItem[] | undefined): DidLine[] {
  return (items ?? []).flatMap((i): DidLine[] => {
    if (i.type === "file")
      return [
        {
          key: `f:${i.file.id}`,
          icon: i.file.kind === "diff" ? "code" : "doc",
          title: { key: "file", values: { title: i.file.title } },
          sub: { key: `fileKind.${FILE_KIND[i.file.kind] ?? "file"}` },
          href: { kind: "file", id: i.file.id },
          at: i.at,
          waiting: false,
        },
      ];
    if (i.type === "approval") {
      const a = i.approval;
      const sub = a.waitingOnYou
        ? "waitingOnYou"
        : a.status === "approved"
          ? "youApproved"
          : a.status === "refused"
            ? "youRefused"
            : null;
      return [
        {
          key: `a:${a.id}`,
          icon: a.waitingOnYou ? "wait" : a.status === "refused" ? "x" : "check",
          title: { key: "approval", values: { title: a.title } },
          sub: sub ? { key: sub } : null,
          href: { kind: "approval", id: a.id },
          at: i.at,
          waiting: a.waitingOnYou,
        },
      ];
    }
    const { action: x } = i;
    const t = x.target;
    const p = x.params;
    const title = str(p.title) || t.title || "";
    const chat = { kind: "chat" as const, channelId: i.channelId, threadId: null };
    const line = (
      key: string,
      icon: DidLine["icon"],
      values: Record<string, string>,
      sub: DidLine["sub"],
      href: DidLine["href"],
    ): DidLine[] => [
      { key: `x:${x.id}`, icon, title: { key: `action.${key}`, values }, sub, href, at: i.at, waiting: false },
    ];
    const issue = { number: str(p.number) || str(t.number) };
    const issueHref = typeof t.number === "number" ? { kind: "issue" as const, number: t.number } : chat;
    switch (x.kind) {
      case "issue.created":
        return line("issueCreated", "issue", issue, title ? { text: title } : null, issueHref);
      case "issue.updated":
        return line("issueUpdated", "issue", issue, title ? { text: title } : null, issueHref);
      case "issue.assigned":
        return line("issueAssigned", "issue", issue, title ? { text: title } : null, issueHref);
      case "routine.created":
        return line("routineCreated", "clock", { name: str(p.name) || title }, null, chat);
      case "routine.updated":
        return line("routineUpdated", "clock", { name: str(p.name) || title }, null, chat);
      case "channel.agent_added":
        return line(
          "agentAdded",
          "hash",
          { name: str(p.agentName), channel: t.title ?? "" },
          null,
          t.id ? { kind: "chat", channelId: t.id, threadId: null } : chat,
        );
      case "wiki.page_created":
        return line("pageCreated", "doc", { title }, null, chat);
      case "wiki.page_edited":
        return p.restricted
          ? line("pageEditedRestricted", "pen", {}, null, chat)
          : line("pageEdited", "pen", { title }, null, chat);
      case "thread.renamed":
        return line("threadRenamed", "chat", { to: str(p.to) }, null, {
          kind: "chat",
          channelId: i.channelId,
          threadId: t.id,
        });
      case "thread.closed":
        return line("threadClosed", "chat", { title }, null, { kind: "chat", channelId: i.channelId, threadId: t.id });
      default:
        // Memory receipts are in "O que sabe sobre você"; kinds this app doesn't know yet stay out.
        return [];
    }
  });
}

/** "O que pode usar": each app or built-in area with a level, in plain words; whether any action still asks. */
export interface UseLine {
  key: string;
  /** An app's own name (GitHub), or a built-in area to say in the app's words (drive, issues…). */
  label: { text: string } | { area: string };
  /** The app's connection, for its mark (`ConnectorIcon`); null for built-in areas. */
  connectionId: string | null;
  level: "read" | "write" | "some";
  /** The levels it offers, for the picker that changes it in its row (an area may have no reading of its own). */
  levels: readonly Level[];
  /** The viewer's own personal connection (the agent's tree holds no one else's): it works only when they ask. */
  personal: boolean;
}

/**
 * What the agent uses, the team's first and then the viewer's own personal connections (ADR 0099 addendum), and whether
 * any of it asks at the agent's approvals level (`approvals`, ADR 0173).
 */
export function usesOf(
  access: AgentAccess | null | undefined,
  approvals?: ApprovalsLevel | null,
): { lines: UseLine[]; asks: boolean } {
  if (!access) return { lines: [], asks: false };
  const lines: UseLine[] = [];
  const personal = new Set(access.connectors.filter((c) => c.ownerUserId).map((c) => c.connectionId));
  let asks = false;
  for (const r of resourcesOf(access)) {
    const level = levelOf(r);
    if (level === "none") continue;
    if (asksAt(r, level, approvals).length > 0) asks = true;
    lines.push({
      key: r.id,
      label: r.kind === "connector" || !r.area ? { text: r.label } : { area: r.area },
      connectionId: r.connectionId,
      level: level === "custom" ? "some" : level,
      levels: r.levels,
      personal: r.connectionId !== null && personal.has(r.connectionId),
    });
  }
  return { lines: lines.sort((a, b) => Number(a.personal) - Number(b.personal)), asks };
}

/**
 * A line as it shows while a level picked in its row saves: the level asked for, so the row never shows the old one
 * in between. "No access" keeps the row until the save is done (it leaves the list then).
 */
export function lineAsked(line: UseLine, asked: Record<string, Level> | undefined): UseLine {
  const level = asked?.[line.key];
  return level && level !== "none" ? { ...line, level } : line;
}

/** One of the workspace's apps the agent doesn't use yet, for "Add an app". */
export interface FreeApp {
  key: string;
  name: string;
  /** The app's connection, for its mark. */
  connectionId: string | null;
  /** Where it starts: its first level past "No access", reading where it has one (as the web's overview). */
  first: Level;
}

/** The workspace's apps (the viewer's own personal ones after the team's) the agent has no access to yet. */
export function freeAppsOf(access: AgentAccess | null | undefined): FreeApp[] {
  if (!access) return [];
  const personal = new Set(access.connectors.filter((c) => c.ownerUserId).map((c) => c.connectionId));
  return resourcesOf(access)
    .filter((r) => r.kind === "connector" && levelOf(r) === "none")
    .sort((a, b) => Number(personal.has(a.connectionId ?? "")) - Number(personal.has(b.connectionId ?? "")))
    .map((r) => ({
      key: r.id,
      name: r.label,
      connectionId: r.connectionId,
      first: r.levels.includes("read") ? "read" : "write",
    }));
}

/**
 * Other people's personal connections this agent holds (the tree read with `others`): only who may take them off
 * reads it, and each row offers only that.
 */
export const othersPersonalOf = (access: AgentAccess | null | undefined, me: string | null) =>
  (access?.connectors ?? []).filter((c) => c.ownerUserId && c.ownerUserId !== me);

/**
 * A profile's Modelo row as the web's fact sheet says it: the model it thinks with, and how after it on the value's
 * line ("Pela API", or the plan whose model it is). On Automático through the API, the maker its models come from,
 * then Automático.
 */
export function modelRow(t: TFunction, brain: AgentBrainLine | undefined, apiModel: string) {
  // Only Automático carries a maker. `apiModel` may already be that maker's name (`apiModelName`): the note says
  // Automático itself, never "Claude · Claude".
  const maker = brain?.kind === "model" ? makerName(brain.maker) : null;
  if (maker) return { value: maker, valueNote: t("brain.auto.label") };
  if (!brain || brain.kind === "model") return { value: apiModel, valueNote: t("brain.foot.api") };
  return {
    value: isAuto(brain.model) ? t("brain.auto.label") : (brain.model ?? apiModel),
    valueNote: planLabel(t, planOfAccount({ kind: brain.kind, provider: brain.provider ?? null })),
  };
}

/** How a proposed change stands, as its card and the history of agents' improvements say it (ADR 0219). */
export interface ProposalOutcome {
  /** The agent's review hasn't weighed it yet (a few seconds): only that is said. */
  reviewing: boolean;
  /** Applied and still in effect: the card's check. */
  applied: boolean;
  /** "Reviewing…", or how it ended and who did it ("Applied by Lodi", "Undone by you"). */
  words: string;
  /**
   * The review's line: why it was applied or left out, as people read it (`reviewWords`): never one written for the
   * agent or naming how the app stores a setting.
   */
  why: string | null;
  /** When it ended, or was put back. */
  at: string | null;
}

/**
 * A proposal's state in words (ADR 0219): nobody is asked to decide it any more. The agent's review applies it or
 * leaves it out (a workspace-wide lesson no agent holds is applied automatically), and whoever may make the change
 * can put it back. A row a person decided keeps the words it always had.
 */
export function proposalOutcome(
  t: TFunction,
  p: Pick<
    Proposal,
    | "status"
    | "stale"
    | "askedAt"
    | "decidedBy"
    | "decidedByAgent"
    | "reviewed"
    | "review"
    | "reviewLocale"
    | "target"
    | "undoneBy"
    | "undoneAt"
    | "decidedAt"
  >,
  meId: string | null,
): ProposalOutcome {
  const why = reviewWords(t, p);
  const ended = (words: string, applied = false, at = p.decidedAt): ProposalOutcome => ({
    reviewing: false,
    applied,
    words,
    why,
    at,
  });
  if (p.stale) return { ...ended(t("proposals.stale")), why: null };
  if (p.status === "pending")
    return {
      reviewing: true,
      applied: false,
      words: t(p.askedAt ? "proposals.waitingAdmin" : "mobile.proposals.reviewing"),
      why: null,
      at: null,
    };
  if (p.status === "undone") {
    const by = p.undoneBy;
    const words = !by
      ? t("rightHand.card.undone")
      : by.userId === meId
        ? t("mobile.proposals.undoneByYou")
        : t("mobile.proposals.undoneBy", { name: by.name });
    return ended(words, false, p.undoneAt ?? p.decidedAt);
  }
  const accepted = p.status === "accepted";
  const person = p.decidedBy;
  if (person) {
    const mine = person.userId === meId;
    if (accepted)
      return ended(
        mine ? t("rightHand.card.appliedByYou") : t("rightHand.card.appliedBy", { name: person.name }),
        true,
      );
    return ended(mine ? t("rightHand.card.declinedByYou") : t("rightHand.card.declinedBy", { name: person.name }));
  }
  // Decided with no one named and no review behind it (an older row): the plain word, as the web says.
  if (!p.reviewed) return ended(t(accepted ? "proposals.accepted" : "proposals.refused"), accepted);
  // An agent deleted since (no name) still applied it, as the web says: never "Applied automatically".
  const agent = p.decidedByAgent ? p.decidedByAgent.name || t("channel.unknownAgent") : null;
  if (accepted)
    return ended(
      agent ? t("mobile.proposals.appliedBy", agentGrammar(agent)) : t("mobile.proposals.appliedAuto"),
      true,
    );
  return ended(agent ? t("mobile.proposals.leftOutBy", agentGrammar(agent)) : t("mobile.proposals.leftOut"));
}

/** A change whose words are a text (instructions, the workspace's context, a skill), not a setting's values. */
export const changesText = (p: Pick<Proposal, "target">) =>
  p.target.type === "agent_instructions" || p.target.type === "org_context" || p.target.type === "skill";

/** How a change's bubble in a conversation reads its rows (ADR 0092, amendment of 2026-12-08), as on the web. */
export interface ChangeBubbleWords {
  states: ChangeState[];
  /** The viewer may make every row: the bubble asks, with the request's button. */
  asking: boolean;
  /** Every row was made (or made and undone): the sentence says it as the agent's receipt. */
  made: boolean;
  undone: boolean;
  /** Asking to delete an agent: "Delete" and what goes with it. */
  deleting: boolean;
  /** A line per row: they ended apart, or each changes a setting of its own. */
  each: boolean;
  /** How the whole change stands, in the foot line ("Reviewing…", "Left out: why"), when the rows agree. */
  state: string | null;
  /** Each row's words on its own line; a made row says who made it. */
  rows: (string | null)[];
}

export function changeBubbleWords(
  t: TFunction,
  locale: string,
  rows: Proposal[],
  meId: string | null,
): ChangeBubbleWords {
  const states = rows.map(changeState);
  const asking = states.every((s) => s === "ask");
  const deleting = asking && removalOf(rows) === "delete";
  // How one row stands, or null when the sentence says it all (made, or the viewer's to make).
  const said = rows.map((p, i) => {
    const state = states[i];
    if (state === "made" || state === "ask") return null;
    if (state === "stale") return t(changesText(p) ? "proposals.line.stale" : "proposals.line.staleAgent");
    const why = state === "leftOut" ? reviewWords(t, p) : null;
    return why
      ? t("proposals.line.leftOut", { why: lowerFirst(why, p.reviewLocale ?? locale) })
      : proposalOutcome(t, p, meId).words;
  });
  const settings = rows.some((p) => !changesText(p));
  const each = rows.length > 1 && (said.some((w) => w !== said[0]) || (settings && !deleting));
  return {
    states,
    asking,
    made: states.every((s) => s === "made" || s === "undone"),
    undone: states.every((s) => s === "undone"),
    deleting,
    each,
    state: each ? null : (said[0] ?? null),
    rows: rows.map((p, i) => said[i] ?? (states[i] === "made" ? proposalOutcome(t, p, meId).words : null)),
  };
}
