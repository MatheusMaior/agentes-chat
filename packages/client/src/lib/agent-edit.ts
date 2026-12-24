import type { AgentAudience, BrainKind, Run } from "../api/types";
import type { EditorsValue } from "./audience";
import { readBudget } from "./new-agent";
import { sameSet } from "./sets";

/*
 * The agent page: one draft over
 * everything that can be edited, one save bar. These are the rules that
 * don't need the agent's look; the draft itself (`Saved`, `Edits`) lives with
 * each platform, which knows the look's types.
 */

export const AGENT_TABS = [
  "overview",
  "instructions",
  "access",
  "skills",
  "memory",
  "files",
  "usage",
  "activity",
  "settings",
  "advanced",
] as const;
export type AgentTab = (typeof AGENT_TABS)[number];
export const isAgentTab = (v: unknown): v is AgentTab => AGENT_TABS.includes(v as AgentTab);

/** Configurações' sections, in order: "Quem pode editar" after "Quem pode falar" (ADR 0085 addendum of 2026-11-17). */
export const AGENT_SECTIONS = [
  "identity",
  "brain",
  "budget",
  "owner",
  "audience",
  "editors",
  "channels",
  "computer",
  "danger",
] as const;
export type AgentSection = (typeof AGENT_SECTIONS)[number];
export const isAgentSection = (v: unknown): v is AgentSection => AGENT_SECTIONS.includes(v as AgentSection);

/**
 * What a link to "Quem pensa" can ask for (ADR 0032 §5, addenda 2026-11-10 and 2026-12-21): `model` its first screen,
 * `switch` that screen with the account list open, `more` "Mais opções". `add` and `key` ask for an AI that isn't here
 * yet: the apps open "Adicionar IA" for the agent, on its choices or on the API key.
 */
export const BRAIN_SCREENS = ["model", "more", "switch", "add", "key"] as const;
export type BrainScreen = (typeof BRAIN_SCREENS)[number];
export const isBrainScreen = (v: unknown): v is BrainScreen => BRAIN_SCREENS.includes(v as BrainScreen);

/**
 * A `BrainScreen` with what a notice asked for on it: `key:<provider>` picks that provider for the key, `add:<plan>`
 * opens on that plan's sign-in (Back leads to every other choice). A plain screen otherwise.
 */
export type BrainLink = BrainScreen | `key:${string}` | `add:${string}`;
export const brainLink = (screen: BrainScreen, ai?: string): BrainLink =>
  ai && (screen === "key" || screen === "add") ? `${screen}:${ai}` : screen;
export function brainLinkParts(link: BrainLink): { screen: BrainScreen; ai?: string } {
  const [screen, ai] = link.split(":", 2) as [BrainScreen, string | undefined];
  return ai ? { screen, ai } : { screen };
}
export const isBrainLink = (v: unknown): v is BrainLink => {
  if (typeof v !== "string") return false;
  const [screen, ai, rest] = v.split(":");
  if (rest !== undefined) return false;
  return ai === undefined
    ? isBrainScreen(screen)
    : (screen === "key" || screen === "add") && /^[a-z0-9_-]{1,40}$/.test(ai);
};

/*
 * A personal workspace's agent page (ADR 0159 §3): the same page, simpler. Its bar keeps what one person uses
 * (Overview, Instructions, Skills, Memory, the apps it can use, its name and look) and an Advanced tab holds the rest:
 * who owns it and talks to it, its conversations, computer, brakes and danger zone, its built-in areas, databases and
 * rules, with Activity, Files and Usage a click away. Every tab and section keeps its address. Skills is a tab as in a
 * team's page: what the agent knows is something one person looks for, not a setting to dig for in Advanced.
 */

/** The bar in a personal workspace; Activity, Files or Usage join it while open. */
export const PERSONAL_AGENT_TABS = [
  "overview",
  "instructions",
  "skills",
  "memory",
  "access",
  "settings",
  "advanced",
] as const;

/** Configurações' sections that a personal workspace shows in Advanced. */
export const ADVANCED_SECTIONS: readonly AgentSection[] = [
  "owner",
  "audience",
  "editors",
  "channels",
  "computer",
  "danger",
];

/** The tab that shows for an address: a personal workspace's advanced sections in Advanced; a team's has no Advanced. */
export function shownAgentTab(tab: AgentTab, sec: AgentSection | undefined, personal: boolean): AgentTab {
  if (!personal) return tab === "advanced" ? "settings" : tab;
  return tab === "settings" && sec && ADVANCED_SECTIONS.includes(sec) ? "advanced" : tab;
}

/**
 * `?tab=settings&sec=brain` (unknown values are dropped; the old `sec=model` lands on "Quem pensa"), with `&brain=model`
 * (or `more`, `switch`, `add`, `key`, `key:<provider>`, `add:<plan>`: a `BrainLink`) opening "Who thinks" on that screen.
 * `?computer=1` opens the agent's computer; `?browser=1`, `?desktop=1` and `?terminal=1` are older links to it
 * (notifications, the Mac app's tray).
 */
export function agentSearch(search: Record<string, unknown>): {
  tab?: AgentTab;
  sec?: AgentSection;
  brain?: BrainLink;
  computer?: 1;
} {
  const sec = search.sec === "model" ? "brain" : search.sec;
  const on = (v: unknown) => v === 1 || v === "1" || v === true;
  return {
    tab: isAgentTab(search.tab) ? search.tab : undefined,
    sec: isAgentSection(sec) ? sec : undefined,
    ...(sec === "brain" && isBrainLink(search.brain) ? { brain: search.brain } : {}),
    ...([search.computer, search.browser, search.desktop, search.terminal].some(on) ? { computer: 1 as const } : {}),
  };
}

/** "Quem pensa": the brain and its model (null = the brain's default). */
export interface BrainChoice {
  brain: BrainKind;
  model: string | null;
}
export const sameBrain = (a: BrainChoice, b: BrainChoice) =>
  a.brain === b.brain && (a.brain === "model" || a.model === b.model);

const sorted = (list: readonly string[]) => [...list].sort();
export const sameList = (a: readonly string[], b: readonly string[]) => sorted(a).join("\n") === sorted(b).join("\n");
export const sameAudience = (a: AgentAudience, b: AgentAudience) =>
  (a.consultable ?? true) === (b.consultable ?? true) &&
  a.mode === b.mode &&
  (a.mode !== "people" || (sameList(a.userIds, b.userIds) && sameList(a.roleIds ?? [], b.roleIds ?? [])));

/** The people and roles a "Quem pode editar" choice names: none under "owner". */
const editorIds = (e: EditorsValue) => (e.mode === "people" ? e : { userIds: [], roleIds: [] });
/**
 * Whether two "Quem pode editar" choices name the same people and roles, as sets: "Também algumas pessoas ou cargos"
 * with nobody picked names nobody, as "owner" does.
 */
export const sameEditors = (a: EditorsValue, b: EditorsValue) => {
  const x = editorIds(a);
  const y = editorIds(b);
  return sameSet(x.userIds, y.userIds) && sameSet(x.roleIds, y.roleIds);
};

/** The budget typed, as the API takes it (null = the default); undefined when it isn't a valid amount. */
export const budgetValue = (text: string): number | null | undefined => {
  const b = readBudget(text);
  return b.invalid ? undefined : b.amount;
};

/**
 * Lines changed, added and removed between two texts (the instructions' "1 line changed, 2 new lines"). A removed line
 * and an added one pair up as one changed line, since a person who edits a line thinks of it as changed.
 */
export function lineChanges(before: string, after: string) {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  // Longest common subsequence of lines, in one flat table.
  const w = m + 1;
  const lcs = new Int32Array((n + 1) * w);
  const at = (i: number, j: number) => lcs[i * w + j] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i * w + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const same = at(0, 0);
  const changed = Math.min(m - same, n - same);
  return { changed, added: m - same - changed, removed: n - same - changed };
}

/** The new channel list (PUT replaces it): keeps DMs, private channels and auto-reply; adds and removes. */
export function channelsAfter(
  current: { id: string; autoReply: boolean }[],
  saved: string[],
  wanted: string[],
): { channelId: string; autoReply?: boolean }[] {
  const removed = new Set(saved.filter((id) => !wanted.includes(id)));
  const kept = current.filter((c) => !removed.has(c.id)).map((c) => ({ channelId: c.id, autoReply: c.autoReply }));
  const have = new Set(kept.map((c) => c.channelId));
  return [...kept, ...wanted.filter((id) => !have.has(id)).map((channelId) => ({ channelId }))];
}

/* ---------- Atividade ---------- */

export type RunFilter = "all" | "failed" | "waiting" | "routines";

/**
 * A run started by one of the agent's routines: the server says so (`routine`); older servers only by its text,
 * which starts with the routine's prompt (after `@handle` in a channel).
 */
export function isRoutineRun(run: Pick<Run, "what" | "routine">, prompts: string[], handle: string) {
  if (run.routine) return true;
  const text = run.what.trim().replace(new RegExp(`^@${handle}\\s+`, "i"), "");
  return prompts.some((p) => {
    const head = p.trim().slice(0, 80);
    return head.length > 0 && text.startsWith(head);
  });
}

export function runMatches(
  run: Run,
  filter: RunFilter,
  query: string,
  extra: { where: string; routine: boolean },
): boolean {
  if (filter === "failed" && run.status !== "failed") return false;
  if (filter === "waiting" && run.status !== "waiting_approval" && run.status !== "waiting_input") return false;
  if (filter === "routines" && !extra.routine) return false;
  const q = query.trim().toLowerCase();
  return !q || `${run.what} ${extra.where}`.toLowerCase().includes(q);
}

/** Runs grouped by calendar day (newest first, as the API sends them). */
export function groupByDay<T extends { createdAt: string }>(runs: T[]): { day: string; runs: T[] }[] {
  const out: { day: string; runs: T[] }[] = [];
  for (const r of runs) {
    const d = new Date(r.createdAt);
    const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const last = out[out.length - 1];
    if (last && last.day === day) last.runs.push(r);
    else out.push({ day, runs: [r] });
  }
  return out;
}

/** Runs since the first day of this month (local time). */
export const thisMonth = (iso: string, now = new Date()) => {
  const d = new Date(iso);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
};
