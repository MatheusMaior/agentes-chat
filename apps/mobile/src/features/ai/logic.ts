import type {
  Agent,
  AgentBrain,
  AgentBrainInput,
  AiAccounts,
  BrainKind,
  ConnectIntent,
  Credential,
  Edition,
  MachineAccount,
  MachineAccountKind,
  PlanUsage,
} from "@agenteschat/client";
import { autonomyWords, type NewAgentStart } from "@agenteschat/client/lib/agent-setup";
import {
  type AccountChoice,
  accountAbout,
  accountInLine,
  accountTitle,
  type ExistingAi,
  existingAi,
  groupPlans,
  haveAbout,
  haveGroup,
  lendable,
  lockedByOwner,
  lockedText,
  nextAccounts,
  orderStep,
  ownSignInGoesFirst,
  ownSignInLower,
  pickable,
  signInOf,
  unnamedAccount,
} from "@agenteschat/client/lib/ai-accounts";
import { type AiChoice, aiChoiceBrainInput } from "@agenteschat/client/lib/ai-choice";
import { thinksWith } from "@agenteschat/client/lib/brain";
import { type Advanced, advancedDefaults, advancedParts } from "@agenteschat/client/lib/brain-advanced";
import {
  type BrainPick,
  brainPickInput,
  type ModelRow,
  modelInput,
  modelRows,
  needsOwnSignIn,
} from "@agenteschat/client/lib/brain-picker";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  aiChoiceOf,
  type ConnectWay,
  choiceOfIntent,
  gateRechecks,
  PLAN_CHOICES,
  type PlanChoice,
  type PlanGate,
  planOfAccount,
  planOfKind,
} from "@agenteschat/client/lib/no-ai";
import { planWord } from "@agenteschat/client/lib/plan-usage";
import { brainPlan } from "@agenteschat/client/lib/plans";
import { AUTO, isAuto, keyLine, keyName, keyThinks } from "@agenteschat/client/lib/providers";
import { isRightHand, keyResult, type SavedKey, sceneTeam } from "@agenteschat/client/lib/right-hand";
import { planState, sortHave } from "@agenteschat/ui/plan-state";
import type { TFunction } from "i18next";

/*
 * What only the phone's "Conectar uma IA" decides. Pure, so it is unit-tested.
 */

/** An address with its query, the empty and missing values left out. */
export function withQuery(path: string, query: Record<string, string | undefined>): string {
  const q = Object.entries(query)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
    .join("&");
  return q ? `${path}?${q}` : path;
}

/**
 * Who stands on the sky over an AI's step (`ConnectScene`): the agents it is for, the team's right hand second, as many
 * as fit beside the AI's mark on the narrowest phone (`tight`: the account's computer stands between them too, so two
 * and no count), how many more there are, and the one drawn big: the right hand, or an agent alone.
 */
export function sceneCast<A extends Pick<Agent, "id" | "builtin">>(agents: readonly A[], tight: boolean) {
  const lead = agents.find((a) => isRightHand(a));
  const team = sceneTeam(agents, lead);
  const shown = team.slice(0, tight ? 2 : agents.length > team.length ? 3 : 4);
  const big = lead?.id ?? (agents.length === 1 ? agents[0]?.id : undefined);
  return { shown, big, more: tight ? 0 : agents.length - shown.length };
}

/**
 * "Usar uma chave de API agora" under a plan that can't sign in on the agent's computer yet. On the phone the key's
 * row is a page away, so every wait for the workspace's computer offers it, as do an offline computer, none and one
 * that can't take the plan, all but on a hold, when nothing runs and a key is no way around it.
 */
export const offersKeyNow = (gate: PlanGate, held: boolean) =>
  gate.state === "preparing"
    ? gate.view !== null && !held
    : !held && (gate.state === "offline" || gate.state === "missing" || gate.state === "unsupported");

/**
 * A page of the flow, each its own pushed screen: which AI (the first page), every account already connected ("Todas as
 * contas"), one plan's sign-in, or the API key.
 */
export type FlowView = { page: "home" } | { page: "have" } | { page: "plan"; choice: PlanChoice } | { page: "key" };

/**
 * The page a flow opens on: the key for someone else's agent (`key`, the only AI this person may give it) or for a
 * message that asked for one, where the person adds the workspace's keys; the plan it names, or the one a message
 * asked for; else which AI.
 */
export function firstView(
  way: ConnectWay,
  ask: { plan?: string | undefined; intent?: string | undefined },
  mayAddKey: boolean,
): FlowView {
  if (way === "key" || ask.intent === "api_key") return { page: mayAddKey ? "key" : "home" };
  const plan = PLAN_CHOICES.find((c) => c === ask.plan) ?? choiceOfIntent(ask.intent as ConnectIntent | undefined);
  return plan && plan !== "key" ? { page: "plan", choice: plan } : { page: "home" };
}

/**
 * What saving a key came to, under its sky (ADR 0160, addendum of 2026-12-13): one that thinks (or that its provider
 * didn't answer about) says who thinks with it now (`keyResult`), with the day; an endpoint none of whose models passed
 * a test, or a key nobody could be moved onto (`outcome` null), is saved and no more, still by night.
 */
export function keyEnding(t: TFunction, key: Credential, outcome: SavedKey | null) {
  if (!keyThinks(key))
    return {
      title: t("connectAi.result.saved", { label: key.label }),
      line: t("connectAi.key.untested", { name: keyName(key) }),
      day: false,
    };
  const { title, lines } = keyResult(t, outcome, key);
  return { title, line: lines.join(" "), day: outcome !== null };
}

/** How often a plan's page asks again while it waits (the web's first run asks as often). */
export const PLAN_POLL_MS = 5000;

/**
 * Whether the plan shown waits on something no event may bring (the first run opens no socket): the workspace's
 * computer on its way, the views not in yet, or what passes by itself (`gateRechecks`: a computer offline, the Cloud's
 * installing or updating a program). Ready, missing, locked and the rest of unsupported stay put until the person does
 * something.
 */
export const pollsPlan = (gate: PlanGate, edition: Edition | null) =>
  gate.state === "preparing" || gate.state === "loading" || gateRechecks(gate, edition);

/* The agent's AI on the phone (the web's "Quem pensa", ADR 0059): what its page lists and reads. */

/** The kind of account a plan brain thinks with; null on the API. */
export const accountKindOf = (brain: BrainKind | undefined): MachineAccountKind | null =>
  brain === "claude_code" || brain === "codex" ? brain : null;

/**
 * The accounts the agent's page lists, as the web's picker: its owner's of that kind (a plan thinks only for its
 * owner's agents, ADR 0059 §3), which its owner or an admin picks, and someone else's only while it is this agent's,
 * or every one of that kind for whoever may use other people's plans (`canUseOthersPlans`) where it is `lendable`.
 */
export const agentAccounts = (
  view: Pick<AgentBrain, "accounts" | "account" | "canUsePlans" | "canUseOthersPlans">,
  kind: MachineAccountKind,
  ownerUserId: string | null | undefined,
  agentName = "",
) =>
  view.accounts.filter(
    (a) =>
      a.kind === kind &&
      ((view.canUsePlans ? a.mine : a.ownerId === ownerUserId) ||
        a.id === view.account ||
        (view.canUseOthersPlans === true && a.ownerId !== ownerUserId && lendable(a, agentName))),
  );

/**
 * What a tap on an account's row of an agent's "Thinks with" does, as the web's rows: `current`, the one it thinks with;
 * `use` it; `move`, a login another agent thinks with, taken from it; `also`, one more login of that account for this
 * agent (one login per agent); `again`, a signed-out login signed in again; `locked`, listed but not for this person
 * (someone else's, or a sign-in only its owner makes). Null: a signed-out login another agent thinks with, not listed
 * (it thinks for nobody until its owner signs it in again). `signs`: the person adds sign-ins on the agent's computer.
 */
export type AccountRowAct = "current" | "use" | "move" | "also" | "again" | "locked";

export function accountRowAct(o: {
  /** The agent thinks with one of its logins. */
  now: boolean;
  /** The server says it may think for the agent (`usable`), else why not. */
  usable: boolean;
  reason?: string | undefined;
  /** No login of it free for this agent: it takes one more (`accountChoices`). */
  also: boolean;
  login: Pick<MachineAccount, "mine" | "status" | "usedBy" | "shared">;
  agentName: string;
  signs: boolean;
}): AccountRowAct | null {
  if (o.now) return "current";
  if (!o.usable && o.reason !== "signed_out") return "locked";
  const signsIt = o.signs && o.login.mine;
  if (o.also) return signsIt ? "also" : "locked";
  // One made for all of its owner's agents there is never taken from the others.
  const taken = o.login.usedBy.some((n) => n !== o.agentName) && o.login.shared !== true;
  if (o.login.status === "signed_out") return taken ? null : signsIt ? "again" : "locked";
  return taken ? "move" : "use";
}

/** The computer's own login is an account with a null id. It is never checked alongside an API key. */
export type AccountSelection = { account: string | null } | { key: string | null };

export function selectedAgentAccount(
  view: Pick<AgentBrain, "brain" | "account"> | undefined,
  selectedKey: string | null,
  pending: Pick<AgentBrainInput, "account">,
  tapped: AccountSelection | null,
): AccountSelection {
  if (tapped) return tapped;
  if (pending.account !== undefined) return { account: pending.account };
  return view && view.brain !== "model" ? { account: view.account } : { key: selectedKey };
}

export type PreviousBrain = Pick<AgentBrain, "brain" | "account" | "model" | "effort">;

/** Switch only the other agents still on the original account. Keep exactly the successful moves for Undo. */
export async function switchOtherAgents(
  team: { id: string; name: string }[],
  from: string | null,
  read: (id: string) => Promise<PreviousBrain>,
  move: (id: string) => Promise<unknown>,
) {
  const others: { id: string; name: string; before: PreviousBrain }[] = [];
  const missed: string[] = [];
  for (const agent of team) {
    try {
      const { brain, account, model, effort } = await read(agent.id);
      if (account === from && brain !== "model") {
        await move(agent.id);
        others.push({ ...agent, before: { brain, account, model, effort } });
        continue;
      }
    } catch {
      // One refusal shouldn't prevent the next agent from switching.
    }
    missed.push(agent.name);
  }
  return { others, missed };
}

/** A plan can be shared by many agents. Keep a couple of names and the remaining count, but always
 * spell out whose login would be taken and why an account cannot be used. */
export function agentAccountSub(
  t: TFunction,
  pick: AccountChoice<MachineAccount>,
  name: string,
  act: AccountRowAct,
  fallback?: string,
) {
  if (act === "locked") return fallback;
  const sub =
    (act === "use" || act === "current") && pick.login.shared && signInOf(pick.login) === "active"
      ? haveAbout(t, { kind: "account", choice: pick, act: "use" }, name)
      : accountAbout(t, pick, name);
  return sub ?? fallback;
}

/** A row of the account list as drawn: its mark (or a key's tile), its words, and what a tap does. */
export interface AgentAccountOption {
  key: string;
  label: string;
  sub?: string | undefined;
  /** Just the plan or key, without the sharing or move explanation shown in the sheet. */
  summary?: string | undefined;
  mark?: string | null | undefined;
  icon?: "key" | undefined;
  /** Listed but not pickable: its mark dimmed. */
  off: boolean;
  /** Its line says what waits on a sign-in (signed out, a refused key), in amber. */
  amber?: boolean | undefined;
  /** How full its plan is, or its state, under the account; `full`: at its limit, in amber. */
  value?: string | undefined;
  full?: boolean | undefined;
  checked: boolean;
  act: AccountRowAct;
  onPress?: (() => void) | undefined;
}

/** Only a choice still present and available at confirmation may change the account. */
export function accountPickerState(rows: readonly AgentAccountOption[], draft: string | null) {
  const active = rows.find((row) => row.checked);
  const next = rows.find(
    (row) => row.key === draft && !row.checked && !row.off && (row.act === "use" || row.act === "move") && row.onPress,
  );
  return { active, selected: next ?? active, confirm: next?.onPress };
}

/** The address gets the whole line. Usage and reset times stay with the plan underneath. */
export function accountCaption(row: AgentAccountOption, compact = false) {
  const detail = compact && row.summary ? row.summary : row.sub;
  const sub = [row.value, detail].filter(Boolean).join(" · ");
  return {
    ...(sub ? { sub, subLines: 0 } : {}),
    ...(row.amber || row.full ? { subTone: "amber" as const } : {}),
  };
}

/** The API reports the key in use, even for agents following the workspace default. Restore that distinction.
 * Older servers that omit an assigned key's id cannot safely undo a key change. */
export function beforeKeyChange(current: AiChoice | null, hasCredential: boolean | undefined): AiChoice | null {
  if (current?.brain !== "model" || current.key !== undefined) return current;
  const { usesKey, ...before } = current;
  if (hasCredential === false) return { ...before, key: null };
  return hasCredential && usesKey ? { ...before, key: usesKey } : null;
}

/** A plan's owner being notified takes precedence over repeating the choice in the short confirmation. */
export function accountToast(
  t: TFunction,
  change: { line: string; said: string; told?: string; undoable?: boolean },
  undo: () => void,
) {
  return {
    title: change.told && change.said ? change.said : t("common.saved"),
    subtitle: change.told ?? change.line,
    ...(change.undoable === false ? {} : { action: { label: t("agentPage.work.brain.v2.undo"), onPress: undo } }),
  };
}

/**
 * Where its runs go at a limit (ADR 0041 §6, as the web's "Quem pensa"): `next`, the accounts after its own in the order
 * (`nextAccounts`: null where none ever takes its runs), its computer's own sign-in's included; `moves`, one follows its
 * own; `goesOnWith`, the first with room while its own is at its limit; `waits`, its own is at its limit and none of the
 * others has room, so it is the agent that waits; `ownFirst`, alone on an added account, its computer's own sign-in
 * would go first instead with this one after it (`ownSignInGoesFirst`), as that sign-in thinks for it and, with this one
 * at its limit, has room.
 */
export function agentChain(
  view: Pick<AgentBrain, "accounts" | "account" | "accountPinned" | "scope" | "brain" | "ownSignIn" | "ownUsage">,
  ownerUserId: string | null | undefined,
) {
  const kind = accountKindOf(view.brain);
  const order = {
    ownerId: ownerUserId ?? null,
    account: view.account,
    kind,
    pinned: view.accountPinned === true,
    ...(view.scope ? { scope: view.scope } : {}),
  };
  // The computer's own sign-in only while it can think for it.
  const next = view.account === null && !view.ownSignIn ? null : nextAccounts(view.accounts, order);
  const full = (usage: PlanUsage | null | undefined, ownerId: string | null | undefined) =>
    usage ? planState(usage, Date.now(), ownerId === ownerUserId).state === "limited" : false;
  const own = kind ? thinkingUsage(view, kind) : undefined;
  const goesOnWith = full(own, ownerUserId) ? next?.find((a) => !full(a.usage, a.ownerId)) : undefined;
  const signInFull = full(own, ownerUserId) && kind !== null && full(view.ownUsage[kind], ownerUserId);
  return {
    next,
    moves: (next?.length ?? 0) > 0,
    goesOnWith,
    waits: full(own, ownerUserId) && !goesOnWith,
    ownFirst: view.ownSignIn && ownSignInGoesFirst(view.accounts, order) && !signInFull,
  };
}

/** The plan usage of what it thinks with: its account's, or the computer's own sign-in's where that thinks for it. */
export function thinkingUsage(
  view: Pick<AgentBrain, "accounts" | "account" | "ownSignIn" | "ownUsage">,
  kind: MachineAccountKind,
): PlanUsage | undefined {
  if (view.account === null) return view.ownSignIn ? view.ownUsage[kind] : undefined;
  return view.accounts.find((a) => a.id === view.account)?.usage ?? undefined;
}

/**
 * The other agents an account thinks for now: picking it takes it from them ("Mover para cá"). One made for all of
 * its owner's agents there (`shared`) takes it from nobody: they think with it too ("Também usada por").
 */
export const takenFrom = (account: Pick<MachineAccount, "usedBy" | "shared">, agentName: string) =>
  account.shared === true ? [] : account.usedBy.filter((n) => n !== agentName);

export { type ModelRow, modelInput, modelRows };

/** The model page's lists: one, or on a plan of several makers' models Automático's and one per maker. */
export function modelSections(rows: ModelRow[]): { maker?: string; rows: ModelRow[] }[] {
  const sections: { maker?: string; rows: ModelRow[] }[] = [];
  for (const r of rows) {
    const last = sections.at(-1);
    if (last && last.maker === r.maker) last.rows.push(r);
    else sections.push({ ...(r.maker ? { maker: r.maker } : {}), rows: [r] });
  }
  return sections;
}

/**
 * What picking an account saves on the agent's page (null: the computer's own sign-in), where the account list is the
 * plan choice: the account, and on another plan that plan's default model (its models aren't this one's), Automático
 * staying Automático, as the web's cards do.
 */
export function accountInput(
  view: Pick<AgentBrain, "brain" | "account" | "accounts" | "effectiveModel">,
  a: Pick<MachineAccount, "id" | "kind" | "provider"> | null,
): Pick<AgentBrainInput, "account" | "model"> {
  const kind = accountKindOf(view.brain);
  const next = a ? planOfAccount(a) : kind ? planOfAccount({ kind, provider: null }) : null;
  if (next === aiChoiceOf(view)) return { account: a?.id ?? null };
  return { account: a?.id ?? null, model: isAuto(view.effectiveModel) ? AUTO : null };
}

type ThinkingView = Pick<AgentBrain, "brain" | "effectiveModel" | "options" | "accounts" | "account">;

/** What thinks, in the one sentence every place says it: the model by the plan that pays for it, or the API's model. */
function thinksNow(t: TFunction, view: ThinkingView): string | undefined {
  const model = modelRows(t, view, brainPlan(view)).find((r) => r.checked)?.label;
  const ai = aiChoiceOf(view);
  return ai === "key" || !model ? model : thinksWith(t, ai, model);
}

/**
 * Short second line of the saved toast. A different plan can also change the model, so use the model the save
 * returned. On the same plan identify the account that changed.
 */
export function accountSaved(
  t: TFunction,
  agentName: string,
  a: Pick<MachineAccount, "kind" | "label" | "plan" | "email" | "mine" | "named" | "keyHint" | "provider"> | null,
  input: Pick<AgentBrainInput, "model">,
  saved: ThinkingView,
): string {
  const model = "model" in input ? thinksNow(t, saved) : undefined;
  const account = a ? accountInLine(t, a) : ownSignInLower(t, saved.brain);
  return [agentName, model || account].filter(Boolean).join(" · ");
}

/**
 * An account as the agent's AI lists it (its page and Connect an AI): its name and plan, the line under it, how full
 * its plan is on a line of its own (as the web's rows), its mark.
 */
export const accountRow = (t: TFunction, choice: AccountChoice<MachineAccount>, agentName: string, locale: string) => {
  const usage = choice.login.usage;
  const word = planWord(t, locale, usage ? planState(usage, Date.now(), choice.login.mine) : null);
  return {
    label: accountTitle(t, choice.login),
    unnamed: unnamedAccount(choice.login),
    sub: accountAbout(t, choice, agentName),
    ...(word ? { below: word } : {}),
    mark: choice.login.provider ?? choice.login.kind,
    off: signInOf(choice.login) === "signed_out",
  };
};

/**
 * Connect an AI's first rows: what the person already has for the agent and may pick (`existingAi`, `pickable`), each
 * row as it reads, with its group by owner (`haveGroup`). An account's line tells it apart (`haveAbout`), someone
 * else's says how much room its plan has, a workspace key the budget line under it.
 */
export function existingRows(
  t: TFunction,
  view: Pick<AgentBrain, "accounts" | "account" | "canUseOthersPlans">,
  keys: readonly Credential[],
  agentName: string,
  locale: string,
) {
  return pickable(existingAi(view, keys)).map((row: ExistingAi) => {
    const group = haveGroup(t, row);
    if (row.kind === "key") {
      return {
        key: row.key.id,
        row,
        group,
        label: row.key.label,
        sub: keyLine(t, row.key),
        below: t("agentPage.work.brain.modelText", agentGrammar(agentName)),
        mark: row.key.provider,
        off: false,
        usage: null,
        isKey: true,
        signIn: false,
      };
    }
    const a = row.choice.login;
    const state = a.usage ? planState(a.usage, Date.now(), a.mine) : null;
    const word = a.mine || state?.state !== "ok" ? planWord(t, locale, state) : t("connectAi.have.plenty");
    return {
      key: a.id,
      row,
      group,
      label: accountTitle(t, a),
      unnamed: unnamedAccount(a),
      sub: haveAbout(t, row, agentName),
      ...(word ? { below: word } : {}),
      mark: a.provider ?? a.kind,
      off: signInOf(a) === "signed_out",
      usage: a.usage,
      isKey: false,
      signIn: row.act !== "use" && row.act !== "move",
    };
  });
}

/** Someone else's accounts the person can't pick, one line per owner ("Mais 2 contas de Walter…"), by group key. */
export const existingNotes = (
  t: TFunction,
  view: Pick<AgentBrain, "accounts" | "account" | "canUseOthersPlans">,
  keys: readonly Credential[],
) => lockedByOwner(existingAi(view, keys)).map((o) => ({ key: o.key, text: lockedText(t, o) }));

/** Up to this many rows the first page groups them all; past it, this many with most room and a row to the rest. */
export const HAVE_SHOWN = 3;

/**
 * How the first page lays out what the person has, as the web's list: few rows by owner (theirs, the workspace's
 * keys, each other person's), each person's line of accounts they can't give under their group; many rows the three
 * with most room (`sortHave`), the rest a row away ("Ver as N contas"), the lines under them. `all`: every row by
 * owner, whatever their number ("Todas as contas").
 */
export function haveLayout<R extends { group: { key: string; label: string }; usage: PlanUsage | null }>(
  rows: readonly R[],
  notes: readonly { key: string; text: string }[],
  all = false,
): { best: R[] | null; groups: { key: string; label: string | null; rows: R[]; note: string | null }[] } {
  if (!all && rows.length > HAVE_SHOWN) {
    return {
      best: sortHave(rows).slice(0, HAVE_SHOWN),
      groups: notes.map((n) => ({ key: n.key, label: null, rows: [], note: n.text })),
    };
  }
  const groups: { key: string; label: string | null; rows: R[]; note: string | null }[] = [];
  const order = (k: string) => (k === "mine" ? 0 : k === "keys" ? 1 : 2);
  for (const r of [...rows].sort((x, y) => order(x.group.key) - order(y.group.key))) {
    const g = groups.find((x) => x.key === r.group.key);
    if (g) g.rows.push(r);
    else groups.push({ key: r.group.key, label: r.group.label, rows: [r], note: null });
  }
  for (const n of notes) {
    const g = groups.find((x) => x.key === n.key);
    if (g) g.note = n.text;
    else groups.push({ key: n.key, label: null, rows: [], note: n.text });
  }
  return { best: null, groups };
}

/**
 * Contas de IA's own rows: the viewer's logins of one account (`groupPlans`) as one row, by its login for all agents
 * (else a signed-in one), with every agent on any of them and the newest usage; `logins`, all of them, and those
 * signed out or not checked (`signInNote`).
 */
export function ownAccountRows<A extends MachineAccount & { machineId: string }>(accounts: readonly A[]) {
  return groupPlans(accounts).flatMap(({ logins, usedBy, usage, signedOut, unknown }) => {
    const first = logins.find((l) => l.shared === true) ?? logins.find((l) => l.status === "active") ?? logins[0];
    return first
      ? [
          {
            account: { ...first, usedBy: [...new Set(usedBy)], usage: usage ?? first.usage },
            logins,
            signedOut,
            unknown,
          },
        ]
      : [];
  });
}

/**
 * "Usar em outros agentes" on the phone (ADR 0094): the agent's saved setup in words, as the web's dialog says it
 * ("Opus pelo plano do Claude · Esforço alto · Autonomia: Não pergunta"): the model by the plan that pays for it (the
 * API's model alone), what differs in its advanced settings and its Autonomia.
 */
export function setupWords(
  t: TFunction,
  language: string,
  view: Pick<AgentBrain, "brain" | "effectiveModel" | "options" | "accounts" | "account" | "autonomy">,
  o: { now: Advanced },
): string {
  const parts = advancedParts(t, language, {
    kind: view.brain,
    autoModel: isAuto(view.effectiveModel),
    // The workspace's setup for a key carries no effort yet (ADR 0041, amended 2026-11-12): its words name none.
    now: view.brain === "model" ? { ...o.now, effort: null } : o.now,
  });
  const autonomy = view.autonomy ? autonomyWords(t, view.autonomy) : null;
  return [thinksNow(t, view), ...parts, autonomy].filter(Boolean).join(" · ");
}

/** Advanced always offers the switch. During setup, a person on their own only sees it if already enabled. */
export function showPlanReplies({ solo, on, advanced = false }: { solo: boolean; on: boolean; advanced?: boolean }) {
  return advanced || !solo || on;
}

/**
 * What "Voltar ao padrão" saves (`advancedDefaults`). On a key a chosen effort goes back to none (`auto`, the
 * provider's default), "Automático" too; on a computer "Automático" keeps picking its own.
 */
export function advancedResetInput(
  view: Pick<AgentBrain, "brain" | "onlyOwner">,
  now: Advanced,
  autoModel: boolean,
): AgentBrainInput {
  const to = advancedDefaults(view.brain, now);
  return {
    contextTokens: to.contextTokens,
    ...(view.brain === "model"
      ? now.effort === null
        ? {}
        : { effort: AUTO }
      : {
          ...(autoModel ? {} : { effort: to.effort }),
          ...(to.speed !== now.speed ? { speed: to.speed } : {}),
          ...(to.onlyOwner !== view.onlyOwner ? { onlyOwner: to.onlyOwner } : {}),
          ...(now.accountPinned ? { accountPinned: false } : {}),
        }),
  };
}

/**
 * What the phone's Criar agente sends for who thinks (ADR 0094): the last setup's API model and key at creation, and
 * its context window right after; or Automático there and the last setup's plan saved on it right after; with no
 * setup, Automático on the API. The setup's Autonomia goes at creation either way.
 */
export function newAgentAi(thinks: NewAgentStart | null): {
  model: string;
  credentialId: string | null;
  contextTokens: number | null;
  /** Saved right after (on `machineId` first, when there is one). */
  plan: { machineId: string | null; input: AgentBrainInput } | null;
  autonomy: NewAgentStart["autonomy"] | undefined;
  /** A plan to connect once the agent exists (`pickedAi`). */
  connect: PlanChoice | null;
} {
  const autonomy = thinks?.autonomy;
  if (thinks?.brain === "model") {
    return {
      model: thinks.model,
      credentialId: thinks.key,
      contextTokens: thinks.contextTokens,
      plan: null,
      autonomy,
      connect: null,
    };
  }
  return {
    model: AUTO,
    credentialId: null,
    contextTokens: null,
    plan: thinks ? { machineId: thinks.machineId, input: thinks.input } : null,
    autonomy,
    connect: null,
  };
}

/**
 * What a pick in the phone's "Quem pensa" sends, as the web's step: an API model at creation; or Automático there and
 * the plan saved right after; or, for a plan with nothing to think with yet, Connect on it once the agent exists (also
 * a computer's own sign-in that can't think for the person's agent yet: `computers`, `useAiAccounts`).
 */
export function pickedAi(
  pick: BrainPick,
  computers: AiAccounts["computers"] | undefined,
): ReturnType<typeof newAgentAi> {
  const none = { credentialId: null, contextTokens: null, plan: null, autonomy: undefined, connect: null };
  if (pick.kind === "model") return { ...none, model: pick.model };
  if (pick.kind === "connect") return { ...none, model: AUTO, connect: pick.choice };
  return {
    ...none,
    model: AUTO,
    plan: { machineId: pick.machineId, input: brainPickInput(pick) },
    connect: needsOwnSignIn(computers, pick) ? planOfKind(pick.kind) : null,
  };
}

/**
 * What Criar agente's "Quem pensa" shows before anything is picked there, as the web's: a plan account it starts on
 * (`plan`), else the last setup, else Automático on the API when something runs it (`anyModel`); null: nothing thinks.
 */
export function newAgentChoice(
  plan: BrainPick | undefined,
  start: NewAgentStart | null,
  anyModel: boolean,
): AiChoice | null {
  if (plan && "machineId" in plan)
    return { brain: plan.kind, machineId: plan.machineId, account: plan.accountId ?? null, model: null };
  if (start?.brain === "model") return { brain: "model", model: start.model, key: start.key };
  if (start)
    return {
      brain: start.brain,
      machineId: start.machineId,
      account: start.account?.id ?? null,
      model: start.input.model ?? null,
      ...(start.input.effort !== undefined ? { effort: start.input.effort } : {}),
    };
  return anyModel ? { brain: "model", model: AUTO, key: null } : null;
}

/**
 * What a choice made in Criar agente's "Quem pensa" sends, as the web's: the API's model and key at creation (its
 * effort right after); or Automático there and the plan saved right after, on its computer.
 */
export function chosenAi(
  choice: AiChoice,
  autonomy: NewAgentStart["autonomy"] | undefined,
): ReturnType<typeof newAgentAi> {
  const none = { contextTokens: null, autonomy, connect: null };
  if (choice.brain === "model")
    return {
      ...none,
      model: choice.model ?? AUTO,
      credentialId: choice.key ?? null,
      plan: choice.effort != null ? { machineId: null, input: { effort: choice.effort } } : null,
    };
  return {
    ...none,
    model: AUTO,
    credentialId: null,
    plan: { machineId: choice.machineId ?? null, input: aiChoiceBrainInput(choice) },
  };
}

/**
 * Move up and Move down for `account` in its order of use (`orderStep`): only for whoever may move it, none at an end
 * nor for an account with no place.
 */
export function orderMoves(
  accounts: readonly { id: string; sameAs?: string; movable?: boolean }[],
  account: { id: string; canMove: boolean },
) {
  if (!account.canMove) return [];
  return ([-1, 1] as const).flatMap((step) => {
    const index = orderStep(accounts, account.id, step);
    return index === null ? [] : [{ step, index }];
  });
}

/**
 * Which step of a name on a package's card shows, as the web's `useFitStep`: the first whose whole width on one line
 * (`widths`, measured off screen, the largest step first) fits `room`, else the last, where its words wrap. A step not
 * measured yet is tried as if it fit, and nothing is measured before the card has a width.
 */
export function fitStep(room: number, widths: readonly (number | undefined)[], steps: number): number {
  if (room <= 0) return 0;
  for (let step = 0; step < steps - 1; step++) {
    const width = widths[step];
    if (width === undefined || width <= room) return step;
  }
  return steps - 1;
}
