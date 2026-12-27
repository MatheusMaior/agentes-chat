import { listParts } from "@agenteschat/i18n/format";
import type { TFunction } from "i18next";
import type { Memory, MemoryUpdate, OrgSummary, Proposal, ProposalAccessLine, ProposalSettingLine } from "../api/types";
import { levelWord } from "./access-levels";
import { effortLevel } from "./brain-advanced";
import { formatTime, formatUsd, joinNames, upperFirst } from "./format";
import { agentGrammar } from "./grammar";
import { isAuto } from "./providers";
import { scopeText } from "./scopes";
import { partsOf, toolName } from "./tool-review";
import { modeKey } from "./workspace-mode";

/**
 * The workspace a proposal is in, for its context's words: its name, or the workspace itself, whose mode says them. A
 * personal workspace's context is what its person's agents know about them (ADR 0159), never "Personal context".
 */
export type ProposalWorkspace = string | Pick<OrgSummary, "name" | "mode">;

/** The key of the context's words and the name they carry, for `ws`. */
function contextWords<K extends string>(ws: ProposalWorkspace, key: K) {
  return typeof ws === "string" ? { key, org: ws } : { key: modeKey(ws, key), org: ws.name };
}

/*
 * A card of proposed changes in the chat (`memory.updated`, `proposed`, ADR 0092): an agent asked to change its own
 * or its teammates' instructions, roles or apps, or the org context. One proposal per agent and kind of change, each
 * applied or left out by the agent's review as someone who may make that change (ADR 0219); the apps say how it ended.
 */

/** The proposals on a card: every row, or the one an older server named (`proposalId`). */
export const cardProposalIds = (u: Pick<MemoryUpdate, "proposalId" | "proposalIds">): string[] =>
  u.proposalIds?.length ? u.proposalIds : u.proposalId ? [u.proposalId] : [];

/** The proposal cards a message carries: one per proposal in `meta.memoryUpdates`, else its older `meta.proposalId`. */
export function messageProposalCards(meta: Record<string, unknown> | null | undefined): string[][] {
  const updates = Array.isArray(meta?.memoryUpdates) ? (meta.memoryUpdates as Partial<MemoryUpdate>[]) : [];
  const cards = updates.flatMap((u) => (u?.action === "proposed" ? [cardProposalIds(u)] : [])).filter((c) => c.length);
  return cards.length || typeof meta?.proposalId !== "string" ? cards : [[meta.proposalId]];
}

/** What the agent's review still weighs on an agent's page (ADR 0219): its instructions and the skills it changes. */
export const pendingOnAgent = <P extends Pick<Proposal, "agentId" | "status" | "target">>(list: P[], agentId: string) =>
  list.filter(
    (p) =>
      p.agentId === agentId &&
      p.status === "pending" &&
      (p.target.type === "agent_instructions" || p.target.type === "skill"),
  );

/** The agent that proposed it (older servers: the agent it changes). */
export const proposerOf = (p: Pick<Proposal, "agentId" | "proposedByAgentId">) => p.proposedByAgentId || p.agentId;

export interface ChangedLine {
  kind: "add" | "del";
  text: string;
}

/** What a text proposal changes: the lines it takes out, then the ones it puts in (blank ones aside). */
export function changedLines(p: Pick<Proposal, "before" | "after">): ChangedLine[] {
  const before = p.before.split("\n");
  const after = p.after.split("\n");
  const only = (lines: string[], other: string[]) => {
    const seen = new Set(other);
    return lines.filter((l) => l.trim() && !seen.has(l));
  };
  return [
    ...only(before, after).map((text) => ({ kind: "del" as const, text })),
    ...only(after, before).map((text) => ({ kind: "add" as const, text })),
  ];
}

/**
 * The line that says what a text proposal changes, for a card's short form: the first it adds, past any heading,
 * without its list mark.
 */
export function firstChange(lines: ChangedLine[] | undefined): ChangedLine | undefined {
  const added = (lines ?? []).filter((l) => l.kind === "add");
  const line = added.find((l) => !l.text.trim().startsWith("#")) ?? added[0] ?? lines?.[0];
  return line && { ...line, text: line.text.replace(/^\s*[-*+]\s+/, "") };
}

export type ProposalSection =
  | { kind: "text"; lines: ChangedLine[]; rows: Proposal[] }
  | { kind: "role" | "access" | "settings"; rows: Proposal[] };

/**
 * A card's rows by what they change, so each change shows once: text rows (instructions, the org context) that
 * change the same lines together under those lines, then the new roles, then the apps.
 */
export function proposalSections(rows: Proposal[]): ProposalSection[] {
  const text = new Map<string, { kind: "text"; lines: ChangedLine[]; rows: Proposal[] }>();
  const role: Proposal[] = [];
  const access: Proposal[] = [];
  const settings: Proposal[] = [];
  for (const p of rows) {
    if (p.target.type === "agent_role") role.push(p);
    else if (p.target.type === "agent_access") access.push(p);
    else if (p.target.type === "agent_settings") settings.push(p);
    else {
      const lines = changedLines(p);
      const key = JSON.stringify(lines);
      const section = text.get(key) ?? { kind: "text", lines, rows: [] };
      section.rows.push(p);
      text.set(key, section);
    }
  }
  return [
    ...text.values(),
    ...(role.length ? [{ kind: "role" as const, rows: role }] : []),
    ...(access.length ? [{ kind: "access" as const, rows: access }] : []),
    ...(settings.length ? [{ kind: "settings" as const, rows: settings }] : []),
  ];
}

const AREA_LINE = "area:";

/** An access row's lines as the card shows them: a connection's tools turned on or off one by one, a line each. */
export const accessLines = (access: readonly ProposalAccessLine[] | null | undefined): ProposalAccessLine[] =>
  (access ?? []).flatMap((l) =>
    l.tools?.length ? l.tools.map((tool) => ({ ...l, id: `${l.id}:${tool.name}`, on: tool.on, tools: [tool] })) : [l],
  );

/**
 * An app on an access line (`accessLines`) in the person's language: a built-in scope translated, a connection by its
 * name with the tool ("Stripe · Create refund") or, turned on at a level, that level ("Stripe · Ler").
 */
export const appLabel = (t: TFunction, line: ProposalAccessLine) => {
  const level = line.tools?.length
    ? ` · ${line.tools.map((tool) => toolName(t, partsOf(tool.name), tool.name)).join(", ")}`
    : line.on && line.level
      ? ` · ${t(`access.level.${levelWord(line.id.slice(AREA_LINE.length), line.level)}`)}`
      : "";
  if (line.id.startsWith("connector:")) return `${line.label}${level}`;
  // A built-in area at a level ("Drive · Ler"), named as its Access tab names it.
  if (line.id.startsWith(AREA_LINE)) {
    const area = line.id.slice(AREA_LINE.length);
    return `${(t as unknown as (k: string, o: { defaultValue: string }) => string)(`access.area.${area}`, { defaultValue: line.label })}${level}`;
  }
  return scopeText(t, { id: line.id, label: line.label, description: "", sensitive: false }).label;
};

/** What one proposal changes, after "propõe ·": "instruções da Ada", "função do Theo", "contexto da Acme". */
export function proposalTarget(
  t: TFunction,
  p: Proposal,
  agentName: (id: string) => string,
  orgName: ProposalWorkspace,
) {
  if (p.target.type === "org_context") {
    const { key, org } = contextWords(orgName, "proposals.targetContext");
    return t(key, { org });
  }
  const g = agentGrammar(agentName(p.target.agentId));
  if (p.target.type === "agent_role") return t("proposals.targetRole", g);
  if (p.target.type === "agent_access") return t("proposals.targetAccess", g);
  if (p.target.type === "agent_settings") return t("proposals.targetSettings", g);
  if (p.target.type === "skill") return t("proposals.targetSkill", { skill: p.target.name });
  return t("proposals.targetInstructions", g);
}

/**
 * The card's head as a key and its values (`<b>` marks the proposer): one row says what it changes; several say how
 * many agents ("instruções de 3 agentes", "mudanças em 2 agentes"), or "mudanças para a Ada" when they are one's.
 */
export function cardHead(
  t: TFunction,
  rows: Proposal[],
  proposer: string,
  agentName: (id: string) => string,
  orgName: ProposalWorkspace,
): {
  key: "proposals.proposes" | "proposals.proposesMany" | "proposals.proposesManyChanges";
  values: Record<string, string | number>;
} {
  const agents = [...new Set(rows.flatMap((p) => (p.target.type === "org_context" ? [] : [p.target.agentId])))];
  const [first] = rows;
  if (rows.length === 1 && first)
    return {
      key: "proposals.proposes",
      values: { agent: proposer, target: proposalTarget(t, first, agentName, orgName) },
    };
  if (agents.length > 1) {
    const key = rows.every((p) => p.target.type === "agent_instructions")
      ? "proposals.proposesMany"
      : "proposals.proposesManyChanges";
    return { key, values: { agent: proposer, count: agents.length } };
  }
  const target = t("proposals.targetChanges", agentGrammar(agentName(agents[0] ?? "")));
  return { key: "proposals.proposes", values: { agent: proposer, target } };
}

/** Why it is proposed, in the person's language: the server's own reasons are codes, an agent's are its words. */
export function proposalWhy(t: TFunction, p: Pick<Proposal, "why" | "whyCode">): string {
  // As text: a server newer than this build may send a code its type does not list yet.
  switch (p.whyCode as string | null | undefined) {
    case "refused":
      return t("proposals.whyCode.refused", { text: p.why });
    case "corrected":
      return t("proposals.whyCode.corrected", { text: p.why });
    case "seen":
      return t("proposals.whyCode.seen");
    case "skill":
      return t("proposals.whyCode.skill");
    case "asked":
      return t("proposals.whyCode.asked");
    case "budget":
      return t("proposals.whyCode.budget");
    case "no_channel":
      return t("proposals.whyCode.noChannel");
    case "idle":
      return t("teamWeek.why.idle");
    case "light_work":
      return t("teamWeek.why.lightWork");
    default:
      return p.why;
  }
}

/**
 * How the app stores things, as opposed to words: a tool's or a setting's id (`channel_add`, an `ENV_NAME`), a field's
 * name (`channelId`), an id, JSON or code. A review's line from before the review wrote for people could carry one.
 */
const INTERNAL: readonly RegExp[] = [
  /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/i,
  /\b[a-z]{2,}[A-Z][A-Za-z0-9]*\b/,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  /[{}[\]`]|":|=>/,
];

/** Whether `text` names something by how the app stores it (`INTERNAL`), which people never read. */
export const namesInternals = (text: string) => INTERNAL.some((re) => re.test(text));

/**
 * The review's lines the server wrote in English before it wrote them in each person's language
 * (packages/engine/src/context/proposal-review.ts, `reviewLine` now): said in the reader's language instead.
 */
const OLD_SERVER_LINES: Record<string, string> = {
  "It couldn't be reviewed now, so it wasn't applied.": "proposals.reviewLine.noReviewLegacy",
  "The review gave no answer.": "proposals.reviewLine.noAnswer",
  "Left out after review.": "proposals.reviewLine.leftOut",
  "The rule it made was refused by the content checks.": "proposals.reviewLine.ruleRefused",
  "The lesson didn't make a rule that fits the current text.": "proposals.reviewLine.noRule",
  "Nobody in the workspace may make this change.": "proposals.reviewLine.nobodyMay",
};

/**
 * A line kept on rows from before plans could check a change, in each language: it told people to add an API key in
 * "Settings › …" to have it made.
 */
const ASKS_FOR_A_KEY = /API.*›|›.*API/s;

/**
 * The review's line as people read it under how a change ended (ADR 0219), or null. Shown: a line the review wrote for
 * people (`reviewLocale`), or one from before on a text change (instructions, the workspace's context), which took that
 * text's language; one of the server's own lines from before, in the reader's language. Never one naming how the app
 * stores things (`namesInternals`): the rest from before were written in English for the agent, a setting's line could
 * name the setting by its id, and the row says only how it ended ("Left out by Lodi").
 */
export function reviewWords(t: TFunction, p: Pick<Proposal, "review" | "reviewLocale" | "target">): string | null {
  const text = p.review?.trim();
  if (!text) return null;
  const old = p.reviewLocale ? undefined : OLD_SERVER_LINES[text];
  if (old) return (t as unknown as (key: string) => string)(old);
  if (namesInternals(text) || ASKS_FOR_A_KEY.test(text)) return null;
  const ofText = p.target.type === "agent_instructions" || p.target.type === "org_context";
  return p.reviewLocale || ofText ? text : null;
}

/** A memory's line: a lesson from a refusal or a correction says so, in the person's language. */
export function memoryLine(t: TFunction, m: Pick<Memory, "text" | "how">): string {
  if (m.how === "refused") return t("memory.fromRefusal", { text: m.text });
  if (m.how === "corrected") return t("memory.fromCorrection", { text: m.text });
  return m.text;
}

/**
 * How a change shows in a conversation: `ask`, one question with one button, while it isn't made and the viewer may
 * make it; `line`, the quiet line with Undo, once every row was made; `card` for the rest (a review still weighing it,
 * left out with nothing the viewer can do, out of date).
 */
export function changeView(
  rows: readonly Pick<Proposal, "status" | "stale" | "applicable">[],
): "ask" | "line" | "card" {
  if (rows.some((p) => p.applicable)) return "ask";
  const made = rows.every((p) => !p.stale && (p.status === "accepted" || p.status === "undone"));
  return rows.length > 0 && made ? "line" : "card";
}

const CHANGED_KEY = {
  agent_instructions: "agentActions.agent.settings_changed_instructions",
  agent_role: "agentActions.agent.settings_changed_role",
  agent_access: "agentActions.agent.settings_changed_apps",
  agent_settings: "agentActions.agent.settings_changed",
  org_context: "agentActions.agent.settings_changed_context",
  skill: "agentActions.skill.updated",
} as const;

/**
 * Where one change in a conversation stands (ADR 0219): made or put back; still weighed by the agent's review, or
 * waiting for an admin; left out; waiting for the viewer's click (`applicable`); or overtaken by a newer text.
 */
export type ChangeState = "made" | "undone" | "waiting" | "leftOut" | "ask" | "stale";

export function changeState(p: Pick<Proposal, "status" | "stale" | "applicable">): ChangeState {
  if (p.applicable) return "ask";
  if (p.stale) return "stale";
  if (p.status === "undone") return "undone";
  if (p.status === "accepted") return "made";
  if (p.status === "refused") return "leftOut";
  return "waiting";
}

/** How a change's sentence reads: made, as the agent's receipt says it; proposed; or asked of the viewer. */
export type ChangeMode = "made" | "proposed" | "ask";

const KIND_WORD = {
  agent_instructions: "Instructions",
  agent_role: "Role",
  agent_access: "Apps",
  agent_settings: "Settings",
  org_context: "Context",
  skill: "Skill",
} as const;

/**
 * Names in a sentence whose key bolds one (`<b>{{agentName}}</b>`), each bold on its own: the words between them close
 * and open the key's `<b>` ("<b>Ada</b> and <b>Atlas</b>").
 */
const boldList = (locale: string, names: readonly string[]) =>
  listParts(locale, names)
    .map((part) => (part.type === "element" ? part.value : `</b>${part.value}<b>`))
    .join("");

/**
 * A change's sentence in a conversation, in the agent's words (ADR 0092 §5), `<b>` marking each name: made, as its
 * receipt says it ("Changed the instructions of <b>Ada</b> and <b>Atlas</b>"); not made, "Proposed changing the role of
 * <b>Ada</b>"; for the viewer to make, "Should I fix the skill <b>reports</b>?" (deleting agents: "Should I delete
 * <b>Ada</b> for good?"). Rows of different kinds say "changes for <b>Ada</b>".
 */
export function changeSentence(
  t: TFunction,
  locale: string,
  rows: readonly Pick<Proposal, "target" | "settings">[],
  agentName: (id: string) => string,
  mode: ChangeMode,
): string {
  const tt = t as unknown as (key: string, values: Record<string, string>) => string;
  const kinds = new Set(rows.map((p) => p.target.type));
  const [first] = rows;
  if (!first) return "";
  const agents = [...new Set(rows.flatMap((p) => (p.target.type === "org_context" ? [] : [p.target.agentId])))];
  const skills = [...new Set(rows.flatMap((p) => (p.target.type === "skill" ? [p.target.name] : [])))];
  const values = { agentName: boldList(locale, agents.map(agentName)), name: boldList(locale, skills) };
  if (kinds.size > 1) return tt(`proposals.line.${mode}Changes`, values);
  if (mode === "ask" && removalOf([...rows]) === "delete") return tt("proposals.line.askDelete", values);
  if (mode === "made") return tt(CHANGED_KEY[first.target.type], values);
  return tt(`proposals.line.${mode}${KIND_WORD[first.target.type]}`, values);
}

/**
 * What a change waiting for the viewer is about, as the line over the composer and a docked request's stub say it: what
 * it changes ("Role of Ada", "Skill reports"), or, deleting agents, its whole question.
 */
export function changeAskWhat(
  t: TFunction,
  locale: string,
  rows: Proposal[],
  agentName: (id: string) => string,
  orgName: ProposalWorkspace,
): string {
  if (removalOf(rows) === "delete") return changeSentence(t, locale, rows, agentName, "ask").replace(/<\/?b>/g, "");
  const targets = [...new Set(rows.map((p) => proposalTarget(t, p, agentName, orgName)))];
  return upperFirst(joinNames(targets, t), locale);
}

/**
 * What a text change says now, for its sentence's short form: the lines it adds, past any heading and without their
 * list marks, as one paragraph; when it only takes lines out, those (`gone`). Null when nothing changed.
 */
export function addedWords(lines: readonly ChangedLine[] | undefined): { text: string; gone: boolean } | null {
  const words = (kind: ChangedLine["kind"]) =>
    (lines ?? [])
      .filter((l) => l.kind === kind && !l.text.trim().startsWith("#"))
      .map((l) => l.text.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, ""))
      .join(" ");
  const added = words("add");
  if (added) return { text: added, gone: false };
  const removed = words("del");
  return removed ? { text: removed, gone: true } : null;
}

const TITLE_KEY = {
  agent_instructions: "proposals.titleInstructions",
  agent_role: "proposals.titleRole",
  agent_access: "proposals.titleAccess",
  agent_settings: "proposals.titleSettings",
  skill: "proposals.titleSkill",
} as const;

/** Its title in the person's language (the server's is English). */
export function proposalTitle(
  t: TFunction,
  p: Proposal,
  orgName: ProposalWorkspace,
  agentName: (id: string) => string,
) {
  const tt = t as unknown as (key: string, options: Record<string, string | undefined>) => string;
  if (p.target.type === "org_context") {
    const { key, org } = contextWords(orgName, "proposals.titleContext");
    return tt(key, { org, defaultValue: p.title });
  }
  return tt(TITLE_KEY[p.target.type], {
    ...agentGrammar(agentName(p.target.agentId)),
    skill: p.target.type === "skill" ? p.target.name : "",
    defaultValue: p.title,
  });
}

const NANO_PER_USD = 1_000_000_000;

/** What a settings card's names come from: the viewer's directory and model list. */
export interface SettingNames {
  model: (id: string) => string;
  person: (userId: string) => string | undefined;
  channel: (channelId: string) => string | undefined;
  role: (roleId: string) => string | undefined;
}

/** A look in words, in the person's language; a custom color reads as its code. */
function lookWords(t: TFunction, value: unknown) {
  const v = (value ?? {}) as { color?: string; eyes?: string; accessory?: string };
  if (!v.color) return t("rightHand.value.lookDefault");
  const tt = t as unknown as (key: string) => string;
  const color = v.color.startsWith("#") ? v.color : tt(`look.colors.${v.color}`);
  const accessory = v.accessory && v.accessory !== "none" ? tt(`look.accessories.${v.accessory}`) : null;
  return [color, tt(`look.eyesNames.${v.eyes}`), accessory].filter(Boolean).join(" · ");
}

/**
 * One line of the right hand's settings card (ADR 0137) in the person's language: what it changes ("Modelo",
 * "#suporte", "Skill excel") and the value then and proposed ("Haiku 4.5" → "Sonnet 4.5"). A seat in a channel reads
 * as how the agent answers there, or that it isn't in it.
 */
export function settingLineText(
  t: TFunction,
  locale: string,
  line: ProposalSettingLine,
  names: SettingNames,
): { field: string; from: string; to: string } {
  const value = (v: unknown, side: "from" | "to"): string => {
    const label = line.label?.[side];
    switch (line.field) {
      case "model":
        return typeof v === "string" && v ? names.model(v) : t("rightHand.value.none");
      case "effort":
        return t(
          `agentPage.work.brain.efforts.${isAuto(v as string) ? "auto" : typeof v === "string" && v ? effortLevel(v) : "none"}`,
        );
      case "budget":
        return typeof v === "number" ? formatUsd(locale, v / NANO_PER_USD) : t("rightHand.value.budgetDefault");
      case "owner":
        return (typeof v === "string" ? names.person(v) : undefined) ?? label ?? t("rightHand.value.none");
      case "ai_account":
        return label ?? (v ? t("rightHand.value.anAccount") : t("rightHand.value.none"));
      case "audience": {
        const a = (v ?? {}) as { mode?: string; userIds?: string[]; roleIds?: string[] };
        if (!a.mode || a.mode === "everyone") return t("rightHand.value.everyone");
        if (a.mode === "owner") return t("rightHand.value.ownerOnly");
        const roles = (a.roleIds ?? []).map((id) => names.role(id)).filter((r): r is string => Boolean(r));
        return roles.length ? roles.join(", ") : (label ?? t("rightHand.value.somePeople"));
      }
      case "name":
        return typeof v === "string" ? v : t("rightHand.value.none");
      case "look":
        return lookWords(t, v);
      case "reports_to":
        return typeof v === "string" ? (label ?? t("rightHand.value.anAgent")) : t("rightHand.value.none");
      // The server stores its department's name: the card shows it as it is.
      case "group":
        return typeof v === "string" ? v : t("rightHand.value.none");
      case "handle":
        return typeof v === "string" && v ? `@${v}` : t("rightHand.value.none");
      case "owner_role": {
        const o = (v ?? {}) as { userId?: string | null; roleId?: string | null };
        if (o.roleId) return names.role(o.roleId) ?? label ?? t("rightHand.value.none");
        return (o.userId ? names.person(o.userId) : undefined) ?? t("rightHand.value.none");
      }
      case "editors": {
        const e = (v ?? {}) as { userIds?: string[]; roleIds?: string[] };
        const roles = (e.roleIds ?? []).map((id) => names.role(id)).filter((r): r is string => Boolean(r));
        const people = (e.userIds ?? []).map((id) => names.person(id)).filter((p): p is string => Boolean(p));
        return [...roles, ...people].join(", ") || t("rightHand.value.ownerOnly");
      }
      case "media_replies":
      case "learns_skills":
        return v === true ? t("rightHand.value.skillOn") : t("rightHand.value.skillOff");
      case "archive":
        return v === true ? t("rightHand.value.archived") : t("rightHand.value.active");
      case "delete":
        return v === true ? t("rightHand.value.deleted") : t("rightHand.value.active");
      case "skill":
        return v === true ? t("rightHand.value.skillOn") : t("rightHand.value.skillOff");
      default:
        return v === null || v === undefined
          ? t("rightHand.value.notIn")
          : t(v === true ? "rightHand.value.withoutMention" : "rightHand.value.mentionOnly");
    }
  };
  const channel = line.channelId ? names.channel(line.channelId) : undefined;
  const field =
    line.field === "channel_add" || line.field === "channel_remove" || line.field === "reply_mode"
      ? channel
        ? `#${channel}`
        : (line.label?.to ?? t("rightHand.field.channel"))
      : line.field === "skill"
        ? t("rightHand.field.skill", { name: line.label?.to ?? "" })
        : (t as unknown as (key: string) => string)(
            `rightHand.field.${line.field === "delete" ? "archive" : line.field}`,
          );
  const to = value(line.to, "to");
  // A budget at or below the month's spend stops the agent the moment it is applied: the card says so.
  return {
    field,
    from: value(line.from, "from"),
    to: line.pausesNow ? `${to} · ${t("rightHand.value.pausesNow")}` : to,
  };
}

/**
 * A removal card (`propose_remove_agents`): every row archives, or every row deletes, one agent. Null for any other
 * settings card.
 */
export function removalOf(rows: Pick<Proposal, "settings">[]): "archive" | "delete" | null {
  const fields = new Set(rows.map((p) => (p.settings?.length === 1 ? p.settings[0]?.field : undefined)));
  const [field] = fields;
  return fields.size === 1 && (field === "archive" || field === "delete") ? field : null;
}

/** "Enviado para Ana e Bruno · 14:02" under a card someone sent on with "Pedir a um admin" (ADR 0137). */
export function sentToText(t: TFunction, locale: string, names: readonly string[], askedAt: string): string {
  const when = formatTime(locale, askedAt);
  return names.length
    ? t("rightHand.card.sentTo", { names: joinNames(names, t), when })
    : t("rightHand.card.sentToAny", { when });
}
