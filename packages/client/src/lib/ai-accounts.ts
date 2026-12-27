import { accountOnlyBrain, compareInOrder, nextAccountKinds, OWN_SIGN_IN } from "@agenteschat/providers/plans";
import type { TFunction } from "i18next";
import type {
  AccountOrderGroup,
  AgentBrain,
  AiAccounts,
  AiComputer,
  BrainScope,
  Credential,
  Machine,
  MachineAccount,
  MachineAccountKind,
  PlanUsage,
} from "../api/types";
import { firstName, joinNames, NAMES_SHOWN, namesText, whenAt } from "./format";
import { isPlanId, loginPerAgent, planName, withPlan } from "./plans";
import { shownKeys } from "./providers";

/** One account as a row shows it: its logins, one per agent where its plan allows it (`LOGIN_PER_AGENT`). */
export interface PlanAccount<A extends MachineAccount> {
  /** The first login's id. */
  key: string;
  /** Oldest first. They share the account's label, kind, plan and owner. */
  logins: A[];
  /** The agents that think with any of them. */
  usedBy: string[];
  /** The newest usage any of them reported: they share the plan's limits. */
  usage: PlanUsage | null;
  /** Signed out for sure (`signInOf`). */
  signedOut: A[];
  /** The computer's last look at them said nothing for sure, and the last it knew was signed out (`signInOf`). */
  unknown: A[];
}

/**
 * Where a login's sign-in stands: signed out only when the computer said so for sure. `unknown`: its last look
 * said nothing for sure (`statusKnown` false) and the last it knew was signed out, which never reads as signed out
 * nor asks for a new sign-in: the computer looks again by itself.
 */
export const signInOf = (a: Pick<MachineAccount, "status" | "statusKnown">): "active" | "signed_out" | "unknown" =>
  a.status === "active" ? "active" : a.statusKnown === false ? "unknown" : "signed_out";

/**
 * Whether a login offers signing in to it again: whenever the server keeps it signed out, also while its last look
 * was unclear (`signInOf` unknown only changes the words), since its turns are refused until then.
 */
export const offersSignInAgain = (a: Pick<MachineAccount, "status">) => a.status === "signed_out";

const newest = (usages: (PlanUsage | null)[]) =>
  usages.reduce<PlanUsage | null>(
    (best, u) => (u && (!best || Date.parse(u.at) > Date.parse(best.at)) ? u : best),
    null,
  );

/** The newest usage read of an account's logins (an order's block, `orderAccounts`): one login's may be old. */
export const newestUsage = (logins: readonly { usage?: PlanUsage | null }[]) =>
  newest(logins.map((l) => l.usage ?? null));

/**
 * Where an account's agents go when it is removed, as the server picks it (`releaseAgents`): another account of its
 * owner's on that computer, of its kind and plan, signed in and made for all agents, first in the order of use. Null:
 * none, they go back to the computer's own sign-in or the API.
 */
export function nextAccountOf<A extends MachineAccount & { machineId: string }>(
  gone: readonly (MachineAccount & { machineId: string })[],
  all: readonly A[],
): A | null {
  const [a] = gone;
  if (!a?.ownerId) return null;
  const ids = new Set(gone.map((g) => g.id));
  const next = all.filter(
    (x) =>
      !ids.has(x.id) &&
      x.machineId === a.machineId &&
      x.kind === a.kind &&
      x.ownerId === a.ownerId &&
      x.provider === a.provider &&
      x.status === "active" &&
      x.shared === true,
  );
  return next.sort(compareInOrder(null))[0] ?? null;
}

/**
 * The logins of one account together, as the server tells them apart: the same computer, owner, CLI and plan, and
 * the same email (any case) and Claude organization (one not said is any), or key's last 4. Never the label, which any rename can repeat.
 * A login whose email or key the viewer can't see (another person's) goes by the server's `sameAs`, or is a row of
 * its own where an older server doesn't say it.
 */
export function groupPlans<A extends MachineAccount & { machineId?: string }>(
  accounts: readonly A[],
): PlanAccount<A>[] {
  const groups: { key: string; org: string | null; logins: A[] }[] = [];
  for (const a of accounts) {
    const identity = a.provider ? a.keyHint : a.email?.toLowerCase();
    const key = identity
      ? JSON.stringify([a.machineId ?? null, a.ownerId, a.kind, a.provider, identity])
      : a.sameAs
        ? JSON.stringify(["sameAs", a.sameAs])
        : a.id;
    const org = a.providerOrgId ?? null;
    // Like the server's, an organization not said matches any: only two known ones tell logins apart.
    const same = groups.filter((g) => g.key === key);
    const group = org === null ? same[0] : (same.find((g) => g.org === org) ?? same.find((g) => g.org === null));
    if (!group) groups.push({ key, org, logins: [a] });
    else {
      group.logins.push(a);
      group.org ??= org;
    }
  }
  return groups.map(({ logins }) => ({
    key: logins[0]?.id ?? "",
    logins,
    usedBy: logins.flatMap((l) => l.usedBy),
    usage: newest(logins.map((l) => l.usage)),
    signedOut: logins.filter((l) => signInOf(l) === "signed_out"),
    unknown: logins.filter((l) => signInOf(l) === "unknown"),
  }));
}

/**
 * What an account's row says of its sign-ins (Contas de IA, web and phone), read from every login of it
 * (`groupPlans`): the agents whose login ended while others still think with it ("Ada ficou sem login."), else that
 * it is signed out (a key account: its key was refused); while none is out, that one couldn't be checked. Null while
 * all are signed in.
 */
export function signInNote(
  t: TFunction,
  g: Pick<PlanAccount<MachineAccount>, "logins" | "signedOut" | "unknown">,
  key: boolean,
  locale = "en",
): { state: "out" | "unknown"; text: string } | null {
  if (g.signedOut.length > 0) {
    const outFor = g.signedOut.length === g.logins.length ? [] : g.signedOut.flatMap((l) => l.usedBy);
    const why = key || !g.signedOut[0] ? null : signedOutWhy(t, locale, g.signedOut[0]);
    return {
      state: "out",
      text:
        outFor.length > 0
          ? t("aiAccounts.page.signedOutFor", { count: outFor.length, agents: joinNames(outFor, t) })
          : (why ?? t(key ? "aiAccounts.page.keyRefused" : "aiAccounts.page.signedOut")),
    };
  }
  return g.unknown.length > 0 ? { state: "unknown", text: t("aiAccounts.page.statusUnknown") } : null;
}

/**
 * When and why the computer marked a login signed out ("Signed out today 10:44: the sign-in was refused (HTTP 401).
 * Sign in again…"), the CLI's own words as the reason where its owner may read them. Null where the computer or the
 * server didn't say.
 */
export function signedOutWhy(
  t: TFunction,
  locale: string,
  a: Pick<MachineAccount, "signedOut">,
  now = new Date(),
): string | null {
  const out = a.signedOut;
  if (!out) return null;
  const said = out.said?.trim().replace(/[.\s]+$/, "");
  const reason =
    said ||
    (out.httpStatus
      ? t("aiAccounts.page.refusedReasonHttp", { status: out.httpStatus })
      : t("aiAccounts.page.refusedReason"));
  return t("aiAccounts.page.signedOutWhy", { when: whenAt(t, locale, out.at, now), reason });
}

/** The login "Entrar de novo" signs in again (`signInNote`): a signed-out one, else one couldn't be checked, else the first. */
export const againLogin = <A extends MachineAccount>(g: Pick<PlanAccount<A>, "logins" | "signedOut" | "unknown">) =>
  g.signedOut[0] ?? g.unknown[0] ?? g.logins[0];

/** One account in an agent's account choice: the login it offers, and the agents on any of its logins. */
export interface AccountChoice<A extends MachineAccount> {
  login: A;
  usedBy: string[];
  /**
   * Every login of it thinks for another agent, none for all of them (`shared`), and the account may have one per
   * agent (`LOGIN_PER_AGENT`): choosing it signs this agent in to it again ("Also used by Ada") instead of taking a
   * login from another agent.
   */
  also: boolean;
}

/**
 * An agent's account choice, one entry per account (`groupPlans`): the first of `ids` it has a login of (the one
 * chosen, then the one the agent thinks with), else a login free to take that thinks for all of its owner's agents
 * there or for nobody (a signed-in one first: a new sign-in of Claude can sign the account's other logins out), else
 * its first. Of someone else's account, free to take is `lendable`: one login of it may be usable while the others
 * think for their agents or are signed out.
 */
export function accountChoices<A extends MachineAccount & { machineId?: string }>(
  accounts: readonly A[],
  ids: readonly (string | null | undefined)[],
): AccountChoice<A>[] {
  return groupPlans(accounts).flatMap(({ logins, usedBy }) => {
    const free = logins.filter((l) => (l.mine ? l.shared === true || l.usedBy.length === 0 : lendable(l, "")));
    const own =
      ids.map((id) => logins.find((l) => l.id === id)).find(Boolean) ??
      free.find((l) => l.status === "active") ??
      free[0];
    const login = own ?? logins[0];
    if (!login) return [];
    return [{ login, usedBy, also: !own && login.mine && loginPerAgent(login.kind, login.provider) }];
  });
}

/**
 * The person's own account of this plan on that computer, before a new sign-in there: one signed out first, else one
 * signed in. Signing in to it again keeps its id, its folder and its agents, where each new sign-in leaves one more
 * account on the computer (a retry after a failed check made several). Only a login free to take (`freeDuplicate`'s
 * rule): one for all of their agents there, or one no agent thinks with. Another agent's own login can't think for a
 * second one, and signing in to it again starts its folder over. `provider`: a coding plan's (or a CLI's key); none
 * for the CLI's own sign-in.
 */
export function reusableAccount<A extends MachineAccount & { machineId: string }>(
  accounts: readonly A[] | undefined,
  { machineId, kind, provider }: { machineId: string; kind: MachineAccountKind; provider?: string },
): A | undefined {
  const theirs = (accounts ?? []).filter(
    (a) =>
      a.mine &&
      a.machineId === machineId &&
      a.kind === kind &&
      (a.provider ?? undefined) === provider &&
      (a.shared === true || a.usedBy.length === 0),
  );
  return theirs.find((a) => a.status === "signed_out") ?? theirs[0];
}

/**
 * The logins of one account (`groupPlans`) that think for no agent: what signing in again and again left behind,
 * removed in one click. One stays when none thinks for an agent (a signed-in one first), so the account is still
 * there.
 */
export function unusedCopies<A extends MachineAccount>({ logins }: Pick<PlanAccount<A>, "logins">): A[] {
  const unused = logins.filter((l) => l.mine && l.usedBy.length === 0);
  if (unused.length < logins.length) return unused;
  const keep = logins.find((l) => l.status === "active") ?? logins[0];
  return unused.filter((l) => l !== keep);
}

/**
 * The logins a batch removal takes: the viewer's own of one kind, on every computer ("Disconnect all Grok logins", where
 * connecting one for every agent left one per agent). Never another person's — the server refuses those anyway — and
 * never another program's or another kind's. Whoever it thinks for keeps nothing: removing a login is what disconnects
 * it from its agent too.
 */
export function removableLogins<A extends MachineAccount>(accounts: readonly A[], kind: MachineAccountKind): A[] {
  return accounts.filter((a) => a.mine && a.kind === kind);
}

/**
 * "Use for…" an account that thinks for all of its owner's agents there (`shared`): the viewer's agents on its
 * computer that don't think with it yet. Never one on the workspace's API key: a plan makes an agent answer only
 * its owner, so that one moves on its own page.
 */
export function agentsToGive<A extends { id: string; ownerUserId: string | null }>({
  account,
  agents,
  machine,
  viewerId,
  onKey,
}: {
  account: Pick<MachineAccount, "shared" | "mine" | "usedByIds">;
  agents: readonly A[];
  /** The account's computer (`useMachines`): the agents on it. */
  machine: Pick<Machine, "agents"> | undefined;
  viewerId: string;
  /** The agent thinks with the workspace's API key now. */
  onKey: (agentId: string) => boolean;
}): A[] {
  if (account.shared !== true || !account.mine || !machine) return [];
  const here = new Set(machine.agents.map((a) => a.id));
  const using = new Set(account.usedByIds ?? []);
  return agents.filter((a) => here.has(a.id) && a.ownerUserId === viewerId && !using.has(a.id) && !onKey(a.id));
}

/**
 * Disconnecting ends the account's sign-in on the computer only: a Claude account made for all agents where each is
 * its own OS user is a token, which only Claude's settings revoke.
 */
export const endsOnClaude = (
  account: Pick<MachineAccount, "shared" | "kind" | "provider">,
  machine: Pick<Machine, "mode"> | undefined,
) => account.shared === true && account.kind === "claude_code" && !account.provider && machine?.mode === "system";

/**
 * The viewer's own account that can't say which Claude account it is: a token made for all agents (`endsOnClaude`)
 * comes with no email, so where its email would show, the apps say it isn't known.
 */
export const identityUnknown = (
  account: Pick<MachineAccount, "shared" | "kind" | "provider" | "mine" | "email">,
  machine: Pick<Machine, "mode"> | undefined,
) => account.mine && !account.email && endsOnClaude(account, machine);

/**
 * An account by its name with its plan once ("Claude · Max", "Trabalho · Ultra"); a key account by its name. A name
 * that already says the plan stays as it is: servers before ADR 0059's 2026-10-30 amendment name accounts after it
 * ("Claude Max 2"), and the phone talks to those too. How a computer's own sign-in, someone else's account and a key
 * account read; the viewer's own accounts read by `accountTitle`.
 */
export const labelTitle = (a: Pick<MachineAccount, "label" | "plan"> & Partial<Pick<MachineAccount, "named">>) =>
  withPlan(shownLabel(a), a.plan);

/**
 * An account's name as people read it: an automatic one ("Claude 2", `named` false) without its number, which tells
 * nobody which account it is; the line beside it says whose it is or its key's end. The server names it so too
 * (`accountDisplayName`).
 */
export const shownLabel = (a: Pick<MachineAccount, "label"> & Partial<Pick<MachineAccount, "named">>) =>
  a.named === false ? a.label.replace(/\s+\d+$/, "") : a.label;

type TitledAccount = Pick<MachineAccount, "label" | "plan" | "email" | "mine" | "named" | "keyHint" | "provider">;

/** Read by its name (`labelTitle`), not its email: someone else's (whose email the viewer never gets), or a key account (its key's end tells it apart). */
const byLabel = (a: Pick<TitledAccount, "mine" | "keyHint" | "provider">) =>
  !a.mine || a.keyHint != null || isPlanId(a.provider);

/**
 * An account as every app titles it (web, desktop, phone): the name its owner gave it, else its email, else "Unnamed
 * account" where its sign-in says no email (Claude's token for all agents, ADR 0059 §2), never the automatic
 * "Claude 2". Someone else's account and a key account keep their name with the plan (`labelTitle`).
 */
export function accountTitle(t: TFunction, a: TitledAccount): string {
  if (byLabel(a)) return labelTitle(a);
  if (a.named === true) return a.label;
  return a.email ?? t("aiAccounts.unnamed");
}

/** Whether the title is "Unnamed account": the viewer's own account with no name of theirs and no email. */
export const unnamedAccount = (a: TitledAccount) => !byLabel(a) && a.named !== true && !a.email;

/**
 * An account inside a sentence ("Ada agora pensa com …", "Você já tem … aqui"): its title, or for an unnamed one its
 * maker ("Claude"), never "Unnamed account" mid-sentence.
 */
export const accountInLine = (t: TFunction, a: TitledAccount & Pick<MachineAccount, "kind">) =>
  unnamedAccount(a) ? t(`aiAccounts.connect.${a.kind}`) : accountTitle(t, a);

/**
 * What an account's line starts with, where its title doesn't say it: the email under a name its owner gave it, then
 * its plan ("ana@acme.com · Max"). Nothing for an account read by its name (`labelTitle` says the plan).
 */
export function accountSub(a: TitledAccount): string | undefined {
  if (byLabel(a)) return undefined;
  return [a.named === true ? a.email : null, a.plan ? planName(a.plan) : null].filter(Boolean).join(" · ") || undefined;
}

/** `accountSub` before the rest of an account's line ("Max · Também usada por Infra"). */
export const withSub = (a: TitledAccount, rest?: string | null) =>
  [accountSub(a), rest].filter(Boolean).join(" · ") || undefined;

/** Whether the accounts sit on more than one computer: only then does a row say on which ("no MacBook"). */
export const onSeveralComputers = (accounts: readonly { machineId: string }[]) =>
  new Set(accounts.map((a) => a.machineId)).size > 1;

/**
 * The line under an account in an agent's account choice (Quem pensa and Connect an AI, web and phone): whose it is
 * when it isn't the viewer's, the agents on it where choosing it signs this agent in to it too, signed out, the
 * agents it would be taken from (or those it thinks for too, made for all of its owner's agents), else its key's end.
 * One the computer couldn't check says so, never signed out. After what the title leaves out of the viewer's own
 * (`accountSub`: the email under a name they gave it, the plan).
 */
export function accountAbout(
  t: TFunction,
  choice: AccountChoice<MachineAccount>,
  agentName: string,
): string | undefined {
  return withSub(choice.login, aboutRest(t, choice, agentName));
}

function aboutRest(
  t: TFunction,
  { login: a, usedBy, also }: AccountChoice<MachineAccount>,
  agentName: string,
): string | undefined {
  if (!a.mine) return t("agentPage.work.brain.accountOf", { name: a.ownerName?.split(" ")[0] ?? "" });
  if (also) return t("agentPage.work.brain.accountAlso", { agents: namesText(t, usedBy, NAMES_SHOWN) });
  if (signInOf(a) === "unknown") return t("agentPage.work.brain.accountUnknown");
  // A coding plan's key never signs out: it reads signed out once its endpoint refused it.
  if (a.status === "signed_out") {
    return t(isPlanId(a.provider) ? "aiAccounts.page.keyRefused" : "agentPage.work.brain.accountSignedOut");
  }
  const others = a.usedBy.filter((n) => n !== agentName);
  // One made for all of its owner's agents there thinks for this one too: nothing moves.
  if (others.length && a.shared === true) {
    return t("agentPage.work.brain.accountAlso", { agents: namesText(t, others, NAMES_SHOWN) });
  }
  if (others.length) return t("agentPage.work.brain.accountMove", { agents: others.join(", ") });
  return a.keyHint ? t("aiAccounts.page.keyEnds", { hint: a.keyHint }) : undefined;
}

/**
 * Someone else's plan that a person who may use other people's plans (`canUseOthersPlans`, ADR 0059 §3) can give the
 * agent named `agentName`: signed in, and thinking for nobody else or for all of its owner's agents there. It is
 * never taken from an agent that has it.
 */
export const lendable = (a: Pick<MachineAccount, "status" | "shared" | "usedBy">, agentName: string) =>
  a.status !== "signed_out" && (a.shared === true || a.usedBy.every((n) => n === agentName));

/**
 * What a row of what the person already has does for the agent: `use` it at once; `also` signs the agent in to that
 * account once more (one login per agent); `again` signs a free login of it back in; `move` takes it from the agent
 * on it; `locked`: someone else's, which only its owner picks (ADR 0041 §4, ADR 0059), unless the viewer may use
 * other people's plans and it is `lendable`.
 */
export type ExistingAct = "use" | "also" | "again" | "move" | "locked";

export type ExistingAi<A extends MachineAccount = MachineAccount> =
  | { kind: "account"; choice: AccountChoice<A>; act: ExistingAct }
  | { kind: "key"; key: Credential };

const EXISTING_RANK: Record<ExistingAct | "key", number> = { use: 0, also: 1, again: 1, move: 1, key: 2, locked: 3 };

/**
 * What an account's row does (`ExistingAct`); null for a signed-out login another agent thinks with. Someone else's is
 * `use` where the viewer may use other people's plans (`others`) and it is `lendable`. `own`: the agent's own login.
 */
function existingAct(
  { login: a, also }: AccountChoice<MachineAccount>,
  others: boolean,
  own: string | null,
): ExistingAct | null {
  if (!a.mine) return others && lendable(a, "") ? "use" : "locked";
  if (also) return "also";
  // One made for all of its owner's agents there is never taken from the others.
  const used = a.id !== own && a.usedBy.length > 0 && a.shared !== true;
  if (a.status === "signed_out") return used ? null : "again";
  return used ? "move" : "use";
}

/**
 * What a person already has for an agent with no AI (Connect an AI, before its new sign-ins): the accounts on the
 * agent's computer, one row per account (`accountChoices`), its own only while signed out, to sign in to again (signed
 * in, picking it changes nothing), the workspace's API keys the person may use (`keys`: none for someone who may not),
 * then someone else's accounts. The free ones first. A signed-out login another agent thinks with stays out: it thinks
 * for nobody until its owner signs it in again.
 */
export function existingAi<A extends MachineAccount>(
  view: { accounts: readonly A[]; account: string | null; canUseOthersPlans?: boolean },
  keys: readonly Credential[],
): ExistingAi<A>[] {
  const accounts = accountChoices(
    view.accounts.filter((a) => a.id !== view.account || a.status !== "active"),
    [view.account],
  ).flatMap((choice): ExistingAi<A>[] => {
    const act = existingAct(choice, view.canUseOthersPlans === true, view.account);
    return act ? [{ kind: "account", choice, act }] : [];
  });
  const live = shownKeys(keys).map((key): ExistingAi<A> => ({ kind: "key", key }));
  const rank = (r: ExistingAi<A>) => EXISTING_RANK[r.kind === "key" ? "key" : r.act];
  return [...accounts, ...live].sort((x, y) => rank(x) - rank(y));
}

/**
 * Rows of what the person has that give the agent someone else's plan (`use`): not the viewer's, nor the agent's owner's
 * (`ownerId`). Its owner hears it and may take it back, which the rows say under them.
 */
export const lendsOthersPlan = (rows: readonly ExistingAi[], ownerId: string | null | undefined) =>
  rows.some(
    (r) => r.kind === "account" && !r.choice.login.mine && r.choice.login.ownerId !== ownerId && r.act === "use",
  );

/** A row of what the person has that is an account. */
export type ExistingAccount<A extends MachineAccount = MachineAccount> = Extract<ExistingAi<A>, { kind: "account" }>;

/** Where a row of what the person has goes in a list by owner: theirs ("Suas"), the workspace's keys, each other person's ("De Walter"). */
export function haveGroup(t: TFunction, r: ExistingAi): { key: string; label: string } {
  if (r.kind === "key") return { key: "keys", label: t("connectAi.chat.keys") };
  const a = r.choice.login;
  return a.mine
    ? { key: "mine", label: t("connectAi.chat.mine") }
    : { key: `owner:${a.ownerId}`, label: t("agentPage.work.brain.accountOf", { name: firstName(a.ownerName ?? "") }) };
}

/**
 * The line under an account in a list of what the person has, what tells two accounts apart: one's own says what its
 * title leaves out (`accountSub`: the email under a name they gave it, the plan) or its key's end, then the other
 * agents that think with it where it thinks for all of them (two names, then how many more); one that would move,
 * sign in again or is signed out says so (`accountAbout`). Someone else's says whose it is and nothing else: never its
 * email, and not its plan, which its title already says (`accountTitle`).
 */
export function haveAbout(t: TFunction, r: ExistingAccount, agentName: string): string | undefined {
  const a = r.choice.login;
  if (!a.mine) return t("agentPage.work.brain.accountOf", { name: firstName(a.ownerName ?? "") });
  if (r.act !== "use") return accountAbout(t, r.choice, agentName);
  const others = [...new Set(r.choice.usedBy)].filter((n) => n !== agentName);
  const who = withSub(a, a.keyHint ? t("aiAccounts.page.keyEnds", { hint: a.keyHint }) : null);
  if (!others.length || a.shared !== true) return who ?? accountAbout(t, r.choice, agentName);
  return [who, t("agentPage.work.brain.accountAlso", { agents: namesText(t, others, 2) })].filter(Boolean).join(" · ");
}

/**
 * Someone else's accounts the viewer can't pick (`locked`: not lent to them, or signed out), which leave the list:
 * how many each person has, one per account (`accountChoices`), for one quiet line under that person's group.
 */
export function lockedByOwner(rows: readonly ExistingAi[]): { key: string; name: string; count: number }[] {
  const out: { key: string; name: string; count: number }[] = [];
  for (const r of rows) {
    if (r.kind !== "account" || r.act !== "locked") continue;
    const key = `owner:${r.choice.login.ownerId}`;
    const found = out.find((o) => o.key === key);
    if (found) found.count++;
    else out.push({ key, name: firstName(r.choice.login.ownerName ?? ""), count: 1 });
  }
  return out;
}

/** "Mais 2 contas de Walter que só Walter pode dar." (`lockedByOwner`). */
export const lockedText = (t: TFunction, o: { name: string; count: number }) =>
  t("connectAi.have.onlyOwner", { count: o.count, name: o.name });

/** What the person may pick of what they have (`existingAi`): someone else's they can't (`locked`) leave the list. */
export const pickable = <A extends MachineAccount>(rows: readonly ExistingAi<A>[]) =>
  rows.filter((r) => r.kind === "key" || r.act !== "locked");

export const ACCOUNT_KINDS = ["claude_code", "codex", "cursor", "opencode", "grok", "antigravity", "devin"] as const;

/** A computer's own sign-in as "Seus planos" lists it ("Conta deste computador"). */
export interface OwnSignInRow {
  key: string;
  machineId: string;
  computer: string;
  kind: MachineAccountKind;
  /** The plan the CLI reported (`max`, `pro`…), as it said it. */
  plan: string | null;
  usage: PlanUsage | null;
}

/** The viewer's computers' own sign-ins, Claude Code first on each computer (the computers' order kept). */
export function ownSignIns(view: Pick<AiAccounts, "computers"> | null | undefined): OwnSignInRow[] {
  const out: OwnSignInRow[] = [];
  for (const c of view?.computers ?? []) {
    for (const kind of ["claude_code", "codex", "cursor"] as const) {
      const own = c.own?.[kind];
      if (!own) continue;
      out.push({
        key: `${c.machineId}:${kind}`,
        machineId: c.machineId,
        computer: c.name,
        kind,
        plan: own.plan ?? null,
        usage: own.usage ?? null,
      });
    }
  }
  return out;
}

/** The plan's name as people know it ("Max", "Ultra", "Pro"): the runner's word with a capital, or nothing. */
export const planWordOf = (plan: string | null) =>
  plan ? plan.charAt(0).toUpperCase() + plan.slice(1).toLowerCase() : null;

/** A computer's own sign-in as "Seus planos" titles it: its CLI's maker and its plan ("Claude · Max"). */
export const ownSignInTitle = (t: TFunction, o: Pick<OwnSignInRow, "kind" | "plan">) =>
  labelTitle({ label: t(`aiAccounts.connect.${o.kind}`), plan: o.plan });

/**
 * A computer's own sign-in by name: on a computer the viewer connected, the account their agents there share; on
 * someone else's, that computer's ("MacBook's account"). OpenCode with no account is nobody's: its free models.
 */
export const ownSignInName = (t: TFunction, mine: boolean, computer: string, kind?: MachineAccountKind) =>
  kind === "opencode"
    ? t("connectAi.own.free")
    : mine
      ? t("connectAi.own.shared")
      : t("agentPage.work.brain.thisComputer", { computer });

/** `ownSignInName` inside a sentence ("Ada pensa com a conta que os seus agentes dividem"). */
export const ownSignInLower = (t: TFunction, kind: string | null) =>
  t(kind === "opencode" ? "connectAi.own.freeLower" : "connectAi.own.sharedLower");

/**
 * The computer's own sign-in of `kind` can think for the agent (ADR 0041, ADR 0059 §3): whoever connected that
 * computer owns the agent, and its runner reported that CLI signed in there (`own`, the computer's `/ai-accounts`
 * row). On a computer nobody connected (the workspace's own) it never can. OpenCode signs in nowhere: its free tier
 * is a choice wherever its CLI runs, for the agents of whoever connected that computer and, on a computer nobody
 * connected (`canAdd` without `mine`), for anyone's (ADR 0132 §6). It is never listed as the person's AI.
 */
export const ownSignInReady = (
  brain: Pick<AgentBrain, "ownSignIn"> | undefined,
  row: (Pick<AiComputer, "own"> & Partial<Pick<AiComputer, "mine" | "brains" | "canAdd">>) | undefined,
  kind: MachineAccountKind,
) =>
  accountOnlyBrain(kind)
    ? false
    : kind === "opencode"
      ? runsFreeModels(row) && (brain?.ownSignIn === true || (brain !== undefined && row?.mine === false))
      : brain?.ownSignIn === true && row?.own?.[kind] !== undefined;

/** OpenCode's free models can think there for some of the viewer's agents, with no sign-in (`ownSignInReady`). */
export const runsFreeModels = (row: Partial<Pick<AiComputer, "brains" | "canAdd">> | undefined): boolean =>
  row?.brains?.opencode === true && row.canAdd === true;

/**
 * An agent's account choice lists the computer's own sign-in where it is ready (`ownSignInReady`), and while the
 * agent thinks with it: on a computer its owner connected, whatever that computer reported, and to an admin who
 * doesn't own the agent wherever it is (what it thinks with). To that admin also wherever its owner connected the
 * computer: only the person who connected it sees whether that CLI is signed in there. Never for account-only brains
 * (`antigravity`, `grok`, `devin`), which cannot run without a connected account.
 */
export const ownSignInListed = (
  brain: Pick<AgentBrain, "ownSignIn" | "brain" | "account" | "canUsePlans">,
  row: Parameters<typeof ownSignInReady>[1],
  kind: MachineAccountKind,
) =>
  !accountOnlyBrain(kind) &&
  (ownSignInReady(brain, row, kind) ||
    (brain.ownSignIn && !brain.canUsePlans) ||
    (brain.brain === kind && brain.account === null && (brain.ownSignIn || !brain.canUsePlans)));

/**
 * The plan an agent's sign-in is on, as the CLI said it (`team`, `max`…): its account's, or with none (`account`
 * null) its computer's own sign-in's, from that computer's row of `GET …/ai-accounts`. A seat has its own words
 * under "Atende outras pessoas".
 */
export function signInPlan(
  view: { account: string | null; accounts: readonly Pick<MachineAccount, "id" | "plan">[] },
  row: Pick<AiComputer, "own"> | undefined,
  kind: MachineAccountKind,
): string | null {
  if (view.account === null) return row?.own?.[kind]?.plan ?? null;
  return view.accounts.find((a) => a.id === view.account)?.plan ?? null;
}

/**
 * What removing a key changes, said before the person goes on (web and phone): the agents that think with it move to
 * another key, or stop answering where nothing else is left.
 */
export function keyRemovalText(
  t: TFunction,
  key: Pick<Credential, "id" | "usedBy">,
  live: readonly Pick<Credential, "id">[],
  platform: boolean,
) {
  const used = key.usedBy ?? [];
  if (used.length === 0) return t("settings.removeUnused");
  const others = platform || live.some((k) => k.id !== key.id);
  return t(others ? "settings.removeUsedOther" : "settings.removeUsedNone", {
    count: used.length,
    agents: joinNames(
      used.map((a) => a.name),
      t,
    ),
  });
}

/**
 * The accounts an agent's runs go on with at its plan's limit, after its own, in order (ADR 0041 §6, the server's
 * `nextAccountPlan`): the others of its computer, whatever their maker (one Gemini account at most), with
 * the CLI's own sign-in (never a key, `movable`) that are signed in and shared between agents (a login made for one
 * agent is lent to that agent only) and serve its owner, in the one order of use (`compareInOrder`: its owner's first, then by `useOrder`, the unplaced after in the order given: oldest first).
 * `account` null: its computer's own sign-in of `kind`, which goes on with them too, never the right hand's. Pinned
 * ("Só esta conta"): none, it waits for its own. Null where nothing ever takes its runs: a key's plan, a kind that never
 * moves (Grok, Cursor, OpenCode), its account not listed, or the right hand's `scope` on a plan someone else
 * gave its person, the workspace's included (its person's own AI goes on only with that person's accounts, `mine`).
 */
export function nextAccounts<A extends MachineAccount>(
  accounts: readonly A[],
  agent: {
    ownerId: string | null;
    account: string | null;
    /** What it thinks with: the kind of its computer's own sign-in when `account` is null. */
    kind: string | null;
    pinned?: boolean;
    scope?: BrainScope;
  },
): A[] | null {
  const own = agent.account === null ? null : accounts.find((a) => a.id === agent.account);
  const kind = own ? own.kind : agent.kind;
  if (own === undefined || !kind || own?.provider) return null;
  const kinds = nextAccountKinds(kind);
  if (kinds.length === 0) return null;
  const lent = agent.scope === "workspace" || (agent.scope === "mine" && !own?.mine);
  if (lent) return null;
  if (agent.pinned) return [];
  const mine = (a: A) => (agent.scope === "mine" ? a.mine : agent.ownerId !== null && a.ownerId === agent.ownerId);
  // The server says whether each serves the agent's owner (`usable`); an older one only says `serves`.
  const serves = (a: A) => mine(a) || (agent.scope !== "mine" && (a.usable ?? (a.serves ?? "everyone") === "everyone"));
  const person = agent.scope === "mine" ? (accounts.find((a) => a.mine)?.ownerId ?? null) : agent.ownerId;
  return (
    accounts
      .filter(
        (a) =>
          a.id !== own?.id &&
          kinds.includes(a.kind) &&
          a.provider === null &&
          a.status === "active" &&
          a.shared === true &&
          runMayMoveTo(a) &&
          serves(a),
      )
      .sort(compareInOrder(person))
      // A run never goes from one Gemini account to another (Google forbids rotating them): the first one only.
      .filter((a, i, all) => a.kind !== "antigravity" || all.findIndex((b) => b.kind === "antigravity") === i)
  );
}

/**
 * On an added account that nothing follows at its limit (`nextAccounts` empty, not pinned): whether its computer's own
 * sign-in, chosen instead, would go first with accounts after it, this one among them. A run never moves onto that
 * sign-in from an account (ADR 0041 §6), so the apps offer it as the way out where it can think for the agent.
 */
export function ownSignInGoesFirst(accounts: readonly MachineAccount[], agent: Parameters<typeof nextAccounts>[1]) {
  if (agent.account === null || agent.pinned || nextAccounts(accounts, agent)?.length !== 0) return false;
  const kind = accounts.find((a) => a.id === agent.account)?.kind ?? agent.kind;
  return (nextAccounts(accounts, { ...agent, account: null, kind })?.length ?? 0) > 0;
}

/**
 * An account of an agent's order in a line (`accountInLine`), its maker said too when it isn't `kind`'s, the agent's
 * own maker: "ana@example.com (ChatGPT)".
 */
export function accountInChain(
  t: TFunction,
  a: TitledAccount & Pick<MachineAccount, "kind">,
  kind: string | null | undefined,
): string {
  const line = accountInLine(t, a);
  return !kind || a.kind === kind || unnamedAccount(a)
    ? line
    : t("agentPage.work.brain.limit.otherMaker", { account: line, maker: t(`aiAccounts.connect.${a.kind}`) });
}

/**
 * What an agent's runs do at their plan's limit, under the account in use (web and phone): the accounts of `next`
 * (`nextAccounts`) they go on with, in order, else that it waits for its own. `kind`: the agent's own maker, so another
 * maker's account says whose it is.
 */
export function limitOrderText(
  t: TFunction,
  next: readonly (TitledAccount & Pick<MachineAccount, "kind">)[],
  kind?: string | null,
): string {
  const [first, second] = next.map((a) => accountInChain(t, a, kind));
  if (!first) return t("agentPage.work.brain.limit.waits");
  if (!second) return t("agentPage.work.brain.limit.next", { first });
  if (next.length === 2) return t("agentPage.work.brain.limit.two", { first, second });
  return t("agentPage.work.brain.limit.more", { first, second, count: next.length - 2 });
}

/** A run at another account's limit may go on with it (the server's `movable`; absent: an older server, which says yes). */
export const runMayMoveTo = (a: { movable?: boolean }) => a.movable !== false;

/**
 * The accounts of an order of use, each once: the logins of one account signed in once per agent (`sameAs`) together,
 * at the place of the first of them. A row, a number and a move are the account's, never one login's.
 */
export function orderAccounts<A extends { id: string; sameAs?: string }>(logins: readonly A[]): A[][] {
  const out: A[][] = [];
  for (const a of logins) {
    const block = out.find((b) => (b[0]?.sameAs ?? b[0]?.id) === (a.sameAs ?? a.id));
    if (block) block.push(a);
    else out.push([a]);
  }
  return out;
}

/** The accounts of an order of use (`orderAccounts`) that have a place in it: one of their logins a run may move to. */
const placedAccounts = <A extends { id: string; sameAs?: string; movable?: boolean }>(logins: readonly A[]) =>
  orderAccounts(logins).filter((b) => b.some(runMayMoveTo));

/** Why an account of an order of use has no place in it (`orderPlaces` null). */
export const orderSkipText = (t: TFunction, a: Pick<MachineAccount, "status"> & { hold?: unknown }): string =>
  t(`aiHub.order.${a.status !== "active" ? "signedOut" : a.hold ? "held" : "oneAgents"}`);

/** Whether there is anything to order: two accounts on one computer. */
export const hasOrder = (groups: readonly AccountOrderGroup[]): boolean =>
  groups.some((g) => orderAccounts(g.accounts).length > 1);

/** Whether an order goes across makers: its heading is every provider's then, and each row says its own. */
export const orderAcrossMakers = (group: Pick<AccountOrderGroup, "accounts">): boolean =>
  new Set(group.accounts.map((a) => a.kind)).size > 1;

/** The login the server moves an account by (`moveAccountInOrder`): one of the account's logins that has a place. */
export const orderMover = (logins: readonly { id: string; sameAs?: string; movable?: boolean }[], id: string) =>
  orderAccounts(logins)
    .find((b) => b.some((a) => a.id === id))
    ?.find(runMayMoveTo)?.id ?? id;

/**
 * Each account's place in its order of use (`orderAccounts`, one entry per account), 1 first: only those a run may
 * move to (`runMayMoveTo`), null the rest.
 */
export function orderPlaces(logins: readonly { id: string; sameAs?: string; movable?: boolean }[]): (number | null)[] {
  let n = 0;
  return orderAccounts(logins).map((b) => (b.some(runMayMoveTo) ? ++n : null));
}

/**
 * "Subir" and "Descer" in an order of use: the account's place to move it to among those that have one
 * (`moveAccountInOrder`, which counts accounts and moves their logins together), null at that end or for an account
 * with no place.
 */
export function orderStep(
  logins: readonly { id: string; sameAs?: string; movable?: boolean }[],
  id: string,
  step: -1 | 1,
): number | null {
  const placed = placedAccounts(logins);
  const from = placed.findIndex((b) => b.some((a) => a.id === id));
  const to = from + step;
  return from < 0 || to < 0 || to >= placed.length ? null : to;
}

/**
 * A dragged account dropped before or after another's row: its place among the other accounts that have one, null
 * onto itself or onto an account with no place.
 */
export function orderDrop(
  logins: readonly { id: string; sameAs?: string; movable?: boolean }[],
  id: string,
  onto: string,
  where: "before" | "after",
): number | null {
  const others = placedAccounts(logins).filter((b) => !b.some((a) => a.id === id));
  const at = others.findIndex((b) => b.some((a) => a.id === onto));
  return at < 0 ? null : at + (where === "after" ? 1 : 0);
}

/**
 * An account a run thought with (`RunAccount`), as the order of use (any member reads it) has it now: the account and
 * its computer, for its pill's card. Null once it left the workspace: the pill keeps the name it went by.
 */
export function accountInOrder(groups: readonly AccountOrderGroup[] | undefined, id: string) {
  for (const g of groups ?? []) {
    const account = g.accounts.find((a) => a.id === id);
    if (account) return { account, computer: g.computer };
  }
  return null;
}

/**
 * A run's account that is its computer's own sign-in (`OWN_SIGN_IN`): stored by its computer's name ("the MacBook
 * account"), with no account's card to show.
 */
export const ownSignInRun = (account: { id: string }) => account.id === OWN_SIGN_IN;

/**
 * The name a run's account pill and its card both show. The run stored the name it went by then, with its owner's for
 * someone else's; the viewer's own reads as every app titles it now (its email, never the automatic "Claude 2").
 */
export function runAccountName(
  t: TFunction,
  account: { name: string },
  found: { account: TitledAccount } | null,
): string {
  return found?.account.mine ? accountTitle(t, found.account) : account.name;
}

/**
 * An account's card under its title (`name`): its plan when the title doesn't say it, whose it is ("Sua conta",
 * "Conta de Ada") and on which computer.
 */
export function accountCardFacts(
  t: TFunction,
  a: Pick<MachineAccount, "mine" | "ownerName" | "plan">,
  computer: string,
  name: string,
): string[] {
  const plan = a.plan && withPlan(name, a.plan) !== name ? planName(a.plan) : null;
  const whose = a.mine ? t("accountRef.mine") : a.ownerName ? t("accountRef.of", { name: a.ownerName }) : null;
  return [plan, whose, t("accountRef.on", { computer })].filter((x): x is string => Boolean(x));
}

/** An account's mark: a key account's coding plan, else its CLI's maker. */
export const accountMark = (a: Pick<MachineAccount, "kind" | "provider">) => a.provider ?? a.kind;

/**
 * The account a reply's run went on with at its plan's limit (`meta.wentOn`, ADR 0041 §6), for the quiet chip under
 * it. Null on any other reply.
 */
export function wentOnOf(meta: Record<string, unknown> | null | undefined): { id: string; name: string } | null {
  const w = meta?.wentOn as { id?: unknown; name?: unknown } | undefined;
  return w && typeof w.id === "string" && typeof w.name === "string" ? { id: w.id, name: w.name } : null;
}
