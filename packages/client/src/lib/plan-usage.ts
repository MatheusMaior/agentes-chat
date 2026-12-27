import { planLine } from "@agenteschat/ui/plan-state";
import type { TFunction } from "i18next";
import type {
  AccountOrderGroup,
  Agent,
  AgentBrainLine,
  AgentUsageSource,
  AiAccounts,
  AiStatus,
  OrgPlanUsage,
  PlanAccountInfo,
  PlanAccountUsage,
  PlanUsage,
  PlanUseKind,
  PlanWindowParts,
} from "../api/types";
import {
  accountSub,
  accountTitle,
  groupPlans,
  orderAccounts,
  ownSignInName,
  ownSignIns,
  ownSignInTitle,
  shownLabel,
} from "./ai-accounts";
import {
  daysBetween,
  firstName,
  formatPercent,
  formatShortDate,
  formatTime,
  formatTokensShort,
  keepWhole,
  relativeTime,
  upperFirst,
} from "./format";
import { brainName } from "./outages";
import { isPlanId, modelLimitOf, ownLimitsModel, planOf } from "./plans";

/**
 * The words of the plan usage views (ADR 0063), shared by the web and the phone: a plan meter's text, an
 * account's windows with whose use they are, and where an agent's tokens went. Pure, no React.
 */

/** A meter window as `PlanMeter` draws it (the web's and the phone's). */
export interface MeterWindow {
  kind: string;
  label?: string;
  usedPercent: number;
  resetsAt?: string;
  at?: string;
  part?: number;
  note?: string;
  segments?: MeterSegment[];
}

/** One agent's estimated piece of a window's bar, in its colours (`light` for the dark theme). */
export interface MeterSegment {
  key: string;
  value: number;
  light: string;
  deep: string;
}

const WINDOW_NAMES = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "monthly"] as const;
/** `other` windows the runner labels in English (apps/server/runner/plan-usage.ts); any other label shows as is. */
const LABEL_NAMES = new Map<string, "extraUsage" | "oauthApps">([
  ["Extra usage", "extraUsage"],
  ["OAuth apps", "oauthApps"],
]);

/** When a window resets, in the viewer's time zone: the time today, the weekday this week, else the date. */
function resetWhen(locale: string, iso: string, now: Date): { day: string | null; time: string } {
  const time = formatTime(locale, iso);
  const ahead = -daysBetween(iso, now);
  if (ahead <= 0) return { day: null, time };
  const day =
    ahead < 7
      ? new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(iso)).replace(/\.$/, "")
      : formatShortDate(locale, iso);
  return { day, time };
}

/**
 * When a waiting agent goes on, in the reader's zone, as a note says it ("às 15:40", "sexta às 10:00",
 * "em 1º de dezembro"): the time today, the weekday this week, else the date.
 */
export function usageWhen(t: TFunction, locale: string | undefined, iso: string, now = new Date()): string {
  const loc = locale ?? "en";
  const ahead = -daysBetween(iso, now);
  const time = formatTime(loc, iso);
  if (ahead <= 0) return t("chat.usageWhen.at", { time });
  if (ahead < 7) {
    const day = new Intl.DateTimeFormat(loc, { weekday: "long" }).format(new Date(iso)).replace(/-feira$/, "");
    return t("chat.usageWhen.on", { day, time });
  }
  const date = new Intl.DateTimeFormat(loc, { day: "numeric", month: "long" }).format(new Date(iso));
  return t("chat.usageWhen.date", { date: loc.startsWith("pt") ? date.replace(/^1 /, "1º ") : date });
}

/** `usageWhen` where room is short: "às 18:00", "sáb às 18:00", "3 de dez. às 18:00". */
export function usageWhenShort(t: TFunction, locale: string | undefined, iso: string, now = new Date()): string {
  const { day, time } = resetWhen(locale ?? "en", iso, now);
  return day ? t("chat.usageWhen.on", { day, time }) : t("chat.usageWhen.at", { time });
}

/**
 * The brain card's line when the agent's model is at a limit of its own on its plan (`PlanUsage.models`), so the
 * account's meters don't read as room for it: when it resets, the region it needs, or that the plan refused it.
 * Null: none now.
 */
export function modelLimitText(
  t: TFunction,
  locale: string | undefined,
  usage: Pick<PlanUsage, "models"> | null | undefined,
  provider: string | null | undefined,
  value: string | null | undefined,
  now = new Date(),
): string | null {
  const model = ownLimitsModel(provider, value);
  const limit = model ? modelLimitOf(usage?.models, model.id, now.getTime()) : null;
  return model && limit ? modelLimitWords(t, locale, limit, model.label, now) : null;
}

/**
 * Where a model's own quota stands, in a few words for its line in an account's models (`modelLimitOf`'s): filled
 * up and when it resets, the region it needs, its key's plan with no subscription, or the plan refusing it. Without
 * the model's name: the line already has it.
 */
export function modelRemainingWords(
  t: TFunction,
  locale: string | undefined,
  limit: { until: number | null; region: boolean; off: boolean; inactive: boolean },
  now = new Date(),
): string {
  if (limit.region) return t("usageViews.models.region");
  if (limit.inactive) return t("usageViews.models.inactive");
  if (limit.off) return t("usageViews.models.off");
  return limit.until === null
    ? t("usageViews.models.exhaustedUnknown")
    : t("usageViews.models.exhausted", { when: usageWhen(t, locale, new Date(limit.until).toISOString(), now) });
}

/** A plan model at a limit of its own, as the usage views list it: one line each, its name and where it stands. */
export interface PlanModelUsageLine {
  /** Its id in the plan (`PlanUsage.models`' key). */
  id: string;
  label: string;
  /** `modelRemainingWords`: no quota left and when it resets, off, the region it needs, or no subscription. */
  text: string;
}

/**
 * The plan's models at a limit of their own that hold now (`PlanUsage.models`, `modelLimitOf`), one line each, in the
 * plan's order: the quota per model that the account's windows can't show (OpenCode Go's caps for each model). Empty
 * for a plan whose models share the account's windows, and until a reading says something about one.
 */
export function planModelUsage(
  t: TFunction,
  locale: string | undefined,
  usage: Pick<PlanUsage, "models"> | null | undefined,
  provider: string | null | undefined,
  now = new Date(),
): PlanModelUsageLine[] {
  const plan = planOf(provider);
  if (!plan?.limitsPerModel) return [];
  const order = new Map(plan.claudeCode.models.map((m, i) => [m.id, i]));
  return Object.keys(usage?.models ?? {})
    .flatMap((id) => {
      const limit = modelLimitOf(usage?.models, id, now.getTime());
      const model = plan.claudeCode.models.find((m) => m.id === id);
      return limit ? [{ id, label: model?.label ?? id, text: modelRemainingWords(t, locale, limit, now) }] : [];
    })
    .sort(
      (a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size) || a.label.localeCompare(b.label),
    );
}

/** The sign-ins whose limits the computer reads (mirror of `USAGE_PROBE_KINDS` in `@agenteschat/adapters`). */
const READ_KINDS: readonly string[] = ["claude_code", "codex", "antigravity"];

/**
 * "MiniMax não mostra o uso por aqui": the plan's maker has no usage endpoint we can read (`plans.ts` `usage`), or a
 * sign-in no probe reads (Grok Build, Cursor, Devin CLI), whose limits only show once it refuses a request. Null for a
 * plan we read, and for a Claude Code, Codex or Gemini sign-in, which its CLI reports.
 */
export function notSharedText(
  t: TFunction,
  account: { kind?: string | null; provider?: string | null },
): string | null {
  const plan = planOf(account.provider);
  if (plan) return plan.usage ? null : t("aiAccounts.usage.notShared", { maker: plan.maker });
  return account.kind && !READ_KINDS.includes(account.kind)
    ? t("aiAccounts.usage.notShared", { maker: brainName(account.kind) })
    : null;
}

/**
 * A model at a limit of its own, in words (`modelLimitOf`'s): the region it needs, its account with no subscription,
 * the plan refusing it, or when it resets. The brain card and a widget's wait say it alike.
 */
export function modelLimitWords(
  t: TFunction,
  locale: string | undefined,
  limit: { until: number | null; region: boolean; off: boolean; inactive: boolean },
  model: string,
  now = new Date(),
): string {
  if (limit.region) return t("brain.modelRegion", { model });
  if (limit.inactive) return t("brain.planInactive");
  if (limit.off) return t("brain.modelOff", { model });
  return limit.until === null
    ? t("brain.modelLimitUnknown", { model })
    : t("brain.modelLimit", { model, when: usageWhen(t, locale, new Date(limit.until).toISOString(), now) });
}

/**
 * The line under a reply "Automático" gave with another model, the plan having refused the one it maps to
 * (`meta.modelStandIn`); null on any other reply.
 */
export function modelStandInText(t: TFunction, meta: Record<string, unknown> | null | undefined): string | null {
  const s = meta?.modelStandIn as { plan?: unknown; from?: unknown; to?: unknown } | undefined;
  if (!s || typeof s.plan !== "string" || typeof s.from !== "string" || typeof s.to !== "string") return null;
  return t("chat.modelStandIn.text", { plan: s.plan, from: s.from, to: s.to });
}

/**
 * The key a stand-in reply ran on and the model that answered (`meta.modelStandIn`), for its "Usar o <modelo> em
 * todos"; null on any other reply, or one too old to say.
 */
export function modelStandInKey(
  meta: Record<string, unknown> | null | undefined,
): { machineId: string; account: string; model: string; to: string } | null {
  const s = meta?.modelStandIn as Record<string, unknown> | undefined;
  if (!s) return null;
  const { machineId, account, model, to } = s;
  return typeof machineId === "string" &&
    typeof account === "string" &&
    typeof model === "string" &&
    typeof to === "string"
    ? { machineId, account, model, to }
    : null;
}

/** When the next month starts (UTC): an agent's monthly budget renews then. */
export function nextMonthIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

/** What `PlanMeter` says, in the viewer's language. */
export function planMeterText(
  t: TFunction,
  locale: string,
  now = new Date(),
): {
  window(w: Pick<MeterWindow, "kind" | "label">): string;
  short(w: Pick<MeterWindow, "kind" | "label">): string;
  used(percent: number): string;
  resets(iso: string): string;
  almost: string;
  limited(until: string | null): string;
  paid(by: "credits" | "extra"): string;
  credits(c: NonNullable<PlanUsage["credits"]>): { name: string; amount: string } | null;
  updated(iso: string): string;
  ago(iso: string): string;
  stale(iso: string): string;
  lastRead(windows: string, iso: string): string;
  group(name: string | null): string;
} {
  const named = (w: Pick<MeterWindow, "kind" | "label">, words: "window" | "short") => {
    const kind = WINDOW_NAMES.find((k) => k === w.kind) ?? LABEL_NAMES.get(w.label ?? "");
    return kind ? t(`aiAccounts.usage.${words}.${kind}`) : (w.label ?? t(`aiAccounts.usage.${words}.other`));
  };
  const ago = (iso: string) => keepWhole(relativeTime(t, locale, iso, now));
  return {
    window: (w) => named(w, "window"),
    short: (w) => named(w, "short"),
    used: (percent) => t("billing.shareUsed", { share: `${percent}%` }),
    resets: (iso) => {
      const { day, time } = resetWhen(locale, iso, now);
      return day ? t("aiAccounts.usage.resetsOn", { day, time }) : t("aiAccounts.usage.resetsAt", { time });
    },
    almost: t("aiAccounts.usage.almost"),
    limited: (until) => {
      if (!until) return t("aiAccounts.usage.limited");
      const { day, time } = resetWhen(locale, until, now);
      return t("aiAccounts.usage.limitedUntil", { when: day ? `${day} ${time}` : time });
    },
    paid: (by) => t(`aiAccounts.usage.paid.${by}`),
    credits: (c) => {
      if (!c.left) return null;
      const amount = c.unlimited
        ? t("aiAccounts.usage.credits.unlimited")
        : c.balance
          ? new Intl.NumberFormat(locale).format(Math.max(1, Math.round(c.balance)))
          : t("aiAccounts.usage.credits.some");
      return { name: t("aiAccounts.usage.credits.name"), amount };
    },
    updated: (iso) => t("aiAccounts.usage.updated", { ago: ago(iso) }),
    ago: (iso) => t("aiAccounts.usage.ago", { ago: ago(iso) }),
    stale: (iso) => t("aiAccounts.usage.stale", { ago: ago(iso) }),
    lastRead: (windows, iso) => t("aiAccounts.usage.lastRead", { windows, ago: ago(iso) }),
    group: (name) => (name === null ? t("aiAccounts.usage.allModels") : t("aiAccounts.usage.onlyModels", { name })),
  };
}

/**
 * The plan's state (the UI kit's `planState`) in a few words, for a line that has no room for the meter; null when it
 * is fine.
 */
export function planWord(
  t: TFunction,
  locale: string,
  plan: { state: "ok" | "almost" | "limited"; until: string | null; paid?: "credits" | "extra" } | null,
  now = new Date(),
) {
  if (!plan || plan.state === "ok") return null;
  const text = planMeterText(t, locale, now);
  return plan.state === "limited" ? text.limited(plan.until) : plan.paid ? text.paid(plan.paid) : text.almost;
}

/** How much of a plan is used, for a row's line ("5 hours 84% used"), or until when it is at its limit; null: unknown. */
export const planRoom = (
  t: TFunction,
  locale: string,
  usage: PlanUsage | null | undefined,
  now = new Date(),
): string | null => (usage ? (planLine(usage, planMeterText(t, locale, now), now.getTime())?.room ?? null) : null);

/** A plan's limits are worth a line once a window is known or the plan refused a request: unknown is nothing. */
const knownLimits = (usage: PlanUsage | null | undefined): usage is PlanUsage =>
  usage != null && (usage.windows.length > 0 || usage.limited === true);

/**
 * What shows of an agent's month where its budget used to (ADR 0063 §5): on a plan, its account's limits while a
 * window is known or the plan refused a request, and its budget only once it spent through the API this month; on
 * the API, its budget.
 */
export function usageShown(
  brain: Pick<AgentBrainLine, "kind" | "account" | "usage"> | undefined,
  budgetUsedPercent: number,
): { plan: { account: string | undefined; usage: PlanUsage } | null; budget: boolean } {
  if (!brain || brain.kind === "model") return { plan: null, budget: true };
  const usage = brain.usage;
  return {
    plan: knownLimits(usage) ? { account: brain.account, usage } : null,
    budget: budgetUsedPercent > 0,
  };
}

/**
 * An agent's share of its budget this month in "API do workspace": from the money when the server sent it (its
 * `budgetPercent` has one decimal, so a tiny spend comes as 0), else the server's percent.
 */
export const apiBudgetShare = (a: Pick<OrgPlanUsage["api"][number], "budgetPercent" | "costUsd" | "budgetUsd">) =>
  a.costUsd !== undefined && a.budgetUsd ? (a.costUsd / a.budgetUsd) * 100 : a.budgetPercent;

/** The gateway warns at 80% of an agent's budget (`BUDGET_WARNING_RATIO`) and stops it at 100%: its share's tone. */
export const budgetLevel = (percent: number): "over" | "almost" | null =>
  percent >= 100 ? "over" : percent >= 80 ? "almost" : null;

/**
 * The workspace's budget is worth a line (the Uso tile, the phone's workspace page) when its agents spent through the
 * API this month or one of them thinks through it: the model brain with a key (`ai-status` ready). On plans alone, no
 * 0% budget (ADR 0063 §5).
 */
export function workspaceUsesApi(
  agents: readonly Pick<Agent, "id" | "brain">[],
  ai: Pick<AiStatus, "agents"> | undefined,
  budgetUsedPercent: number,
) {
  if (budgetUsedPercent > 0) return true;
  const ready = new Set(ai?.agents.filter((a) => a.state === "ready").map((a) => a.agentId));
  return agents.some((a) => (a.brain?.kind ?? "model") === "model" && ready.has(a.id));
}

/** One of the viewer's plans with its limits: its maker's mark (`ProviderLogo`), its name and its usage. */
export interface OwnPlanLine {
  key: string;
  logo: string;
  name: string;
  usage: PlanUsage;
}

/**
 * The viewer's plans that an agent thinks with and whose limits are known (Sua conta, and the profile menu near a
 * limit, ADR 0063 §5): their computers' own sign-ins, then their accounts, as "Seus planos" orders and names them.
 * An account names its agents (`usedBy`) and thinks for nobody once signed out everywhere; a computer's own sign-in
 * thinks for the pairer's agents there that have no account (ADR 0059 §3). Two of one name say which, as "Seus planos"
 * tells them apart: their computers, or on the same computer an account's email (or its key's end).
 */
export function ownPlanLines(
  t: TFunction,
  view: AiAccounts | undefined,
  agents: readonly Pick<Agent, "name" | "ownerUserId" | "brain">[],
  me: string,
): OwnPlanLine[] {
  const groups = groupPlans(view?.accounts ?? []);
  const onAccounts = new Set(groups.flatMap((g) => g.usedBy));
  const own = ownSignIns(view)
    .filter((o) =>
      agents.some(
        ({ name, ownerUserId, brain }) =>
          ownerUserId === me &&
          brain?.kind === o.kind &&
          brain.computer === o.computer &&
          !brain.provider &&
          !onAccounts.has(name),
      ),
    )
    .map((o) => ({
      key: o.key,
      logo: o.kind,
      name: ownSignInTitle(t, o),
      usage: o.usage,
      computer: o.computer,
      detail: null,
    }));
  const accounts = groups.flatMap(({ key, logins, usedBy, usage, signedOut }) => {
    const a = logins[0];
    return a && usedBy.length > 0 && signedOut.length < logins.length
      ? [
          {
            key,
            logo: a.provider ?? a.kind,
            name: accountTitle(t, a),
            usage,
            computer: a.computer,
            detail: accountSub(a) ?? (a.keyHint ? t("aiAccounts.page.keyEnds", { hint: a.keyHint }) : null),
          },
        ]
      : [];
  });
  const lines = [...own, ...accounts].flatMap((p) => (knownLimits(p.usage) ? [{ ...p, usage: p.usage }] : []));
  return lines.map(({ computer, detail, ...p }) => {
    const twins = lines.filter((l) => l.key !== p.key && l.name === p.name);
    if (twins.length === 0) return p;
    const here = twins.some((l) => l.computer === computer);
    return {
      ...p,
      name: here && detail ? `${p.name} · ${detail}` : `${p.name} ${t("aiAccounts.page.on", { computer })}`,
    };
  });
}

/**
 * An account's windows for `PlanMeter` with whose use they are (the usage views): `note` says each
 * window's parts in words; `focus` draws that agent's part in full ink (none where it has no estimate).
 */
export function partedUsage(
  usage: Omit<PlanUsage, "windows"> & { windows: PlanWindowParts[] },
  note: (parts: NonNullable<PlanWindowParts["agents"]>) => string | undefined,
  focus?: string,
): Omit<PlanUsage, "windows"> & { windows: MeterWindow[] } {
  return {
    ...usage,
    windows: usage.windows.map(({ agents, ...w }) => ({
      ...w,
      ...(agents && agents.length > 0 ? { note: note(agents) } : {}),
      ...(agents && focus ? { part: agents.find((a) => a.agentId === focus)?.percent ?? 0 } : {}),
    })),
  };
}

/** How many agents an account's list shows before the rest fold into one row. */
export const SHARES_SHOWN = 5;

/** The rows a list shows before the fold; a single row left over shows as itself, its row costs the same. */
const unfolded = <T>(rows: T[]) => (rows.length > SHARES_SHOWN + 1 ? rows.slice(0, SHARES_SHOWN) : rows);

/**
 * An account's windows with the bar split by agent: the biggest parts (as many as the list shows) each in its
 * agent's colours (`tone`: light, deep), the rest of the use plain, so many small agents never fill more of the bar
 * than they used. A window of unknown length has no parts.
 */
export function splitUsage(
  usage: Omit<PlanUsage, "windows"> & { windows: PlanWindowParts[] },
  tone: (agentId: string) => readonly [string, string],
): Omit<PlanUsage, "windows"> & { windows: MeterWindow[] } {
  return {
    ...usage,
    windows: usage.windows.map(({ agents, ...w }) =>
      agents && agents.length > 0
        ? {
            ...w,
            segments: unfolded([...agents].sort((a, b) => b.percent - a.percent)).map((a) => {
              const [light, deep] = tone(a.agentId);
              return { key: a.agentId, value: a.percent, light, deep };
            }),
          }
        : w,
    ),
  };
}

/**
 * An account's one list of agents: each one's estimated share of the window its bar splits (the week, else the
 * first window with parts; null while none has them or it already renewed) and its tokens this month, biggest share
 * first, then tokens. Past `SHARES_SHOWN` the rest fold into one row with their summed share and tokens; a single
 * agent left over shows as itself, its row costs the same.
 */
export function accountShares(account: Pick<PlanAccountUsage, "usage" | "agents">, now = Date.now()) {
  const windows = account.usage?.windows ?? [];
  const parted = (w: PlanWindowParts) =>
    (w.agents?.length ?? 0) > 0 && !(w.resetsAt !== undefined && Date.parse(w.resetsAt) <= now);
  const window = windows.find((w) => w.kind === "seven_day" && parted(w)) ?? windows.find(parted) ?? null;
  const partOf = new Map((window?.agents ?? []).map((a) => [a.agentId, a.percent]));
  const rows = account.agents.map((a) => ({ ...a, share: partOf.get(a.agentId) ?? 0 }));
  for (const a of window?.agents ?? [])
    if (!rows.some((r) => r.agentId === a.agentId))
      rows.push({ agentId: a.agentId, name: a.name, tokens: 0, now: false, share: a.percent });
  rows.sort((a, b) => b.share - a.share || b.tokens - a.tokens);
  const shown = unfolded(rows);
  const rest = rows.slice(shown.length);
  return {
    window,
    shown,
    rest,
    restShare: rest.reduce((sum, r) => sum + r.share, 0),
    restTokens: rest.reduce((sum, r) => sum + r.tokens, 0),
  };
}

/**
 * An agent's or a kind's two columns under an account's bars, each fact whole so a narrow row never parts a number from
 * its unit: its share of the window ("48%", only while a window has parts, `window` being its short name) and its tokens
 * this month ("4,8 mi tokens"), or, with none yet, "usa agora" for an agent on it right now.
 */
export function shareCells(
  t: TFunction,
  lang: string,
  window: string | null,
  row: { share: number | null; tokens: number; now?: boolean },
) {
  const whole = (s: string) => s.replaceAll(" ", "\u00a0");
  return {
    share: window ? whole(formatPercent(lang, row.share ?? 0)) : null,
    tokens:
      row.tokens > 0
        ? whole(t("usageViews.tokens", { tokens: formatTokensShort(t, lang, row.tokens) }))
        : row.now
          ? t("usageViews.usesNow")
          : null,
  };
}

const KIND_ORDER: readonly PlanUseKind[] = ["handoffs", "people", "routines"];

/**
 * An account's use by kind, in a fixed order (handoffs, people, routines), the kinds with neither tokens this month
 * nor a part of the window left out: early in a month the week still holds last month's use, as the agents' list does.
 */
export const accountKinds = (account: Pick<PlanAccountUsage, "kinds">) =>
  KIND_ORDER.flatMap(
    (kind) => account.kinds?.find((k) => k.kind === kind && (k.tokens > 0 || (k.percent ?? 0) > 0)) ?? [],
  );

/** Where an account lives, under its "Detalhes": its address (unless it is already the name) and the computer, if named. */
export const accountWhere = (
  t: TFunction,
  a: Parameters<typeof accountName>[1] & Pick<PlanAccountInfo, "email">,
  computer: string | null,
) => [a.email !== accountName(t, a) ? a.email : null, computer].filter(Boolean).join(" · ");

/** Whose a plan account is, in words: "de Ana" (the first name); null where the server names no owner. */
export const accountOwner = (t: TFunction, a: Pick<PlanAccountInfo, "ownerName">) =>
  a.ownerName ? t("usageViews.whose", { name: firstName(a.ownerName) }) : null;

/**
 * Whose an account is, under its name (`accountName`): its email where the name is one its owner gave it, nothing
 * where the email is already the name, else its owner.
 */
export const accountWhose = (t: TFunction, a: Pick<PlanAccountInfo, "ownerName" | "email" | "named">) =>
  a.email ? (a.named === true ? a.email : null) : accountOwner(t, a);

/**
 * Who uses a plan (ADR 0059 §3), in a few words for its row: "Todos usam", "Só você usa", "Só Ana usa". Null for the
 * computer's own sign-in, which thinks for its pairer's agents, or an older server that doesn't say.
 */
export function servesText(t: TFunction, a: Pick<PlanAccountInfo, "serves" | "ownerName" | "mine">) {
  if (!a.serves) return null;
  if (a.serves === "everyone") return t("usageViews.serves.everyone");
  return a.mine
    ? t("usageViews.serves.onlyYou")
    : t("usageViews.serves.only", { name: firstName(a.ownerName ?? "") || t("usageViews.serves.someone") });
}

/** "2 logins" where one row stands for several logins of one account (`groupUsageAccounts`); null for one. */
export const loginsText = (t: TFunction, a: Pick<PlanAccountInfo, "logins">) =>
  (a.logins ?? 1) > 1 ? t("usageViews.logins", { count: a.logins }) : null;

type AccountWindows = NonNullable<PlanAccountUsage["usage"]>;

/**
 * Two logins of one account as one: the newest reading of its windows with both logins' agents, their months summed.
 * The viewer's own login leads, so the row keeps their "Quem usa" and actions.
 */
function mergeLogin(x: PlanAccountUsage, y: PlanAccountUsage): PlanAccountUsage {
  const [a, b] = y.mine && !x.mine ? [y, x] : [x, y];
  const newest = (x: AccountWindows | null, y: AccountWindows | null) =>
    x && y ? (Date.parse(y.at) > Date.parse(x.at) ? [y, x] : [x, y]) : [x ?? y, null];
  const [usage, other] = newest(a.usage, b.usage);
  const agents = a.agents.map((x) => ({ ...x }));
  for (const x of b.agents) {
    const same = agents.find((y) => y.agentId === x.agentId);
    if (same) Object.assign(same, { tokens: same.tokens + x.tokens, now: same.now || x.now });
    else agents.push({ ...x });
  }
  return {
    ...a,
    logins: (a.logins ?? 1) + (b.logins ?? 1),
    signedOut: a.signedOut && b.signedOut,
    usage: usage
      ? {
          ...usage,
          windows: usage.windows.map((w) => {
            const theirs = other?.windows.find((o) => o.kind === w.kind && o.label === w.label)?.agents ?? [];
            const mine = w.agents ?? [];
            const more = theirs.filter((t) => !mine.some((m) => m.agentId === t.agentId));
            return more.length > 0 ? { ...w, agents: [...mine, ...more] } : w;
          }),
        }
      : null,
    agents,
    monthTokens: a.monthTokens + b.monthTokens,
    ...(typeof a.equivalentUsd === "number" || typeof b.equivalentUsd === "number"
      ? { equivalentUsd: (a.equivalentUsd ?? 0) + (b.equivalentUsd ?? 0) }
      : {}),
  };
}

/**
 * The usage views' accounts with the logins of one account as one row (`logins` counts them): one seat, whoever
 * connected it (`seat`, opaque, from the server), and the viewer's own logins as their plans group them (`groupPlans`,
 * from `GET …/ai-accounts`: a key's logins have no seat). The row stands where its first login was and goes by it.
 */
export function groupUsageAccounts(
  accounts: readonly PlanAccountUsage[],
  mine: Pick<AiAccounts, "accounts"> | undefined,
): PlanAccountUsage[] {
  const groupOf = new Map<string, string>();
  for (const g of groupPlans(mine?.accounts ?? []))
    for (const l of g.logins) groupOf.set(`${l.machineId}:${l.id}`, g.key);
  const out: PlanAccountUsage[] = [];
  const rowOf = new Map<string, number>();
  for (const a of accounts) {
    const group = a.seat ? `seat:${a.seat}` : a.accountId ? groupOf.get(`${a.machineId}:${a.accountId}`) : undefined;
    const row = group === undefined ? undefined : rowOf.get(group);
    const first = row === undefined ? undefined : out[row];
    if (row !== undefined && first) out[row] = mergeLogin(first, a);
    else {
      if (group !== undefined) rowOf.set(group, out.length);
      out.push(a);
    }
  }
  return out;
}

/** Rows of the usage list, an order of use's together (`group`) or the rest in the order they came (null). */
export interface UsageOrderSection<R> {
  group: AccountOrderGroup | null;
  rows: R[];
}

/**
 * The usage list's rows by order of use (ADR 0041 §6): the accounts of one order with two or more rows shown come
 * together, first to last, where the first of them was. An order of one shows as any other row.
 */
export function usageOrderSections<R extends Pick<PlanAccountInfo, "machineId" | "kind" | "accountId">>(
  rows: readonly R[],
  groups: readonly AccountOrderGroup[] | undefined,
): UsageOrderSection<R>[] {
  const place = new Map<string, { group: AccountOrderGroup; index: number }>();
  for (const group of groups ?? [])
    orderAccounts(group.accounts).forEach((logins, index) => {
      for (const a of logins) place.set(`${group.machineId}:${group.kind}:${a.id}`, { group, index });
    });
  const at = (r: R) => (r.accountId ? place.get(`${r.machineId}:${r.kind}:${r.accountId}`) : undefined);
  const count = new Map<AccountOrderGroup, number>();
  for (const r of rows) {
    const p = at(r);
    if (p) count.set(p.group, (count.get(p.group) ?? 0) + 1);
  }
  const out: UsageOrderSection<R>[] = [];
  for (const r of rows) {
    const p = at(r);
    const group = p && (count.get(p.group) ?? 0) > 1 ? p.group : null;
    const section = group ? out.find((s) => s.group === group) : out[out.length - 1];
    if (section && section.group === group) section.rows.push(r);
    else out.push({ group, rows: [r] });
  }
  for (const s of out) if (s.group) s.rows.sort((a, b) => (at(a)?.index ?? 0) - (at(b)?.index ?? 0));
  return out;
}

/**
 * What people call a plan account: as every app titles it (`accountTitle`: a name its owner gave it, else its email),
 * or the computer's own sign-in's name (`ownSignInName`).
 */
export const accountName = (
  t: TFunction,
  a: Pick<PlanAccountInfo, "label" | "named" | "email" | "plan" | "provider" | "machineName" | "mine" | "kind">,
) =>
  a.label === null
    ? ownSignInName(t, a.mine, a.machineName, a.kind)
    : // Someone else's and a key account (an OpenCode one is too: the usage views carry no key's end) by their name
      // alone, as before: the row's chip says the plan.
      a.mine && a.kind !== "opencode" && !isPlanId(a.provider)
      ? accountTitle(t, { ...a, label: a.label, keyHint: null })
      : shownLabel({ ...a, label: a.label });

/** Who makes what an account thinks with: a coding plan's maker, else Claude Code or Codex. */
export const brandOf = (a: Pick<PlanAccountInfo, "kind" | "provider">) =>
  planOf(a.provider)?.maker ?? brainName(a.kind);

/** Who put an account on hold (`MachineAccount.hold`): a coding plan's name, Google for Gemini, else Claude. */
export const holderOf = (a: { kind: string; provider?: string | null }) =>
  planOf(a.provider)?.label ?? (a.kind === "antigravity" ? "Google" : "Claude");

/** Why an account shows no windows: its maker doesn't tell them here, nobody used it yet, or nobody uses it. */
export function noWindowsText(t: TFunction, account: Pick<PlanAccountUsage, "kind" | "provider" | "agents">) {
  return notSharedText(t, account) ?? (account.agents.length ? t("usageViews.noWindows") : t("usageViews.unused"));
}

/** Where an agent's tokens went, by name: the account, "API", a removed account or the plan before accounts were recorded. */
export function usageSourceName(t: TFunction, s: AgentUsageSource) {
  if (s.type === "api") return t("usageViews.agent.api");
  if (s.account) return accountName(t, s.account);
  if (s.removed) return t("usageViews.agent.removed");
  return t("usageViews.agent.old", { brand: brandOf({ kind: s.kind ?? "claude_code", provider: null }) });
}

/** A source's share of the agent's month in a sentence: "97% na conta que os seus agentes dividem", "3% pela API". */
export function usageSourcePart(t: TFunction, locale: string, s: AgentUsageSource) {
  const percent = formatPercent(locale, s.share);
  if (s.type === "api") return t("usageViews.agent.apiPart", { percent });
  if (s.account?.accountId === null && s.account.kind !== "opencode") {
    return s.account.mine
      ? t("usageViews.agent.sharedPart", { percent })
      : t("usageViews.agent.computerPart", { percent, computer: s.account.machineName });
  }
  if (s.account) return t("usageViews.agent.accountPart", { percent, account: accountName(t, s.account) });
  if (s.removed) return t("usageViews.agent.removedPart", { percent });
  return t("usageViews.agent.oldPart", { percent, brand: brandOf({ kind: s.kind ?? "claude_code", provider: null }) });
}

/**
 * Under a plan almost at its limit (`plan_near_limit`): when that limit resets, after the model it is of when it is one
 * model's ("Opus · Resets Fri at 10:00"). Null once it has reset.
 */
export function planNearLimitLine(
  t: TFunction,
  locale: string,
  latest: { window?: string; resetsAt?: string },
  now = new Date(),
): string | null {
  const { window: kind = "", resetsAt } = latest;
  if (!resetsAt || Date.parse(resetsAt) <= now.getTime()) return null;
  const text = planMeterText(t, locale, now);
  const model = kind.startsWith("seven_day_") ? text.short({ kind }) : "";
  return [model, upperFirst(text.resets(resetsAt), locale)].filter(Boolean).join(" · ");
}
