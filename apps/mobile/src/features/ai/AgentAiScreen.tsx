import type { AgentBrain, BrainScope, MachineAccount } from "@agenteschat/client";
import { keys, useAgentBrain, useAiAccounts, useAiChoice, useApi, useMachines, useModels } from "@agenteschat/client";
import { CLI_OF_BRAIN } from "@agenteschat/client/lib/activity";
import {
  accountChoices,
  accountInChain,
  accountInLine,
  accountSub,
  limitOrderText,
  offersSignInAgain,
  ownSignInListed,
  ownSignInName,
  signInOf,
} from "@agenteschat/client/lib/ai-accounts";
import { type AiChoice, type AiChoiceRow, giveBackLogin, loginHolders } from "@agenteschat/client/lib/ai-choice";
import { brainLine, thinksWith } from "@agenteschat/client/lib/brain";
import { advancedContents, effortLevelsFor, viewSpeedFits } from "@agenteschat/client/lib/brain-advanced";
import { computerNameOf } from "@agenteschat/client/lib/computer";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName, namesText } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { aiChoiceOf, planOfAccount, planOfKind } from "@agenteschat/client/lib/no-ai";
import { modelLimitText } from "@agenteschat/client/lib/plan-usage";
import { brainMissingHint, brainPlan, geminiPersonal, isPlanId, planFreeHint } from "@agenteschat/client/lib/plans";
import { apiModelName, apiProviderOf, isAuto, providerLabel } from "@agenteschat/client/lib/providers";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { limitOffers, planState } from "@agenteschat/ui/plan-state";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import {
  Glass,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  insetPastFold,
  motion,
  ProviderLogo,
  padPastFold,
  RefreshControl,
  SCREEN_X,
  SkeletonList,
  Text,
  useFoldRoom,
  useReducedMotion,
  useTheme,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { Gap } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, usePullRefresh } from "../shared/hooks";
import { changesAgentAi } from "../shared/owner";
import { PushedHeader } from "../shared/parts";
import { AgentAccountPicker } from "./AgentAccountPicker";
import { openAgentAdvanced } from "./AgentAdvancedScreen";
import { AiChoiceFields } from "./AiChoice";
import { CliFetchNote } from "./CliFetchNote";
import { EffortRow, useEffortChoice } from "./EffortRow";
import { choiceText } from "./hub";
import {
  type AccountSelection,
  type AgentAccountOption,
  accountInput,
  accountKindOf,
  accountRowAct,
  accountSaved,
  accountToast,
  agentAccountSub,
  agentAccounts,
  agentChain,
  beforeKeyChange,
  modelInput,
  modelRows,
  modelSections,
  type PreviousBrain,
  selectedAgentAccount,
  switchOtherAgents,
  takenFrom,
  thinkingUsage,
} from "./logic";
import { openConnectAi } from "./NoAiCard";
import { Note, PlanHoldNote, usePlanHold } from "./parts";
import { useSaveBrain } from "./useSaveBrain";

/*
 * An agent's AI on the phone (the web's "Quem pensa", ADR 0059; ADR 0032, addendum of 2026-12-10), from "Pensa com"
 * on its profile: the agent with the AI it thinks with on its corner, over what thinks in one sentence ("Opus 5.5 pelo
 * Claude"). The active account opens a sheet with the plan logins and workspace keys. Choosing a row previews the
 * selection. A single confirmation applies it, with Undo in a toast. Signing in and adding an AI are the one flow's
 * (`openConnectAi`), over this screen. Then the model and the effort, and “Mais opções” (ADR 0086: context, who it
 * answers, using the same AI in other agents). Whoever may change its AI opens it (its owner, by name or by role, and
 * who manages it: `changesAgentAi`); only its owner picks an account or lets other people talk to it on the plan
 * (`canUsePlans`).
 */

/** The computer's own sign-in's row (no account of its own). */
const OWN = "own";

/** A saved switch and everything its toast needs to undo it, including a later "Switch them too". */
interface Switched {
  line: string;
  told?: string;
  /** The account it thinks with now, in a sentence ("Conta da Ana"). */
  said: string;
  before: PreviousBrain;
  /** A key picked here: the whole choice it had, which "Undo" saves back (its key included). */
  undoTo?: AiChoice;
  /** Keep the team action tied to the account that was actually picked. */
  target?: Pick<AgentBrain, "brain" | "account">;
  /** The others "Switch them too" offers: its owner's agents still on the account it left (one that thinks for all). */
  team: { id: string; name: string }[];
  /** The account it left, in a sentence. */
  from: string;
  /** The ones "Switch them too" moved, with what each had. */
  others: { id: string; name: string; before: PreviousBrain }[];
  /** The ones the server kept on the old account. */
  missed: string[];
  /** A login taken from other agents: "Undo" gives it back to them once this one lets go of it. */
  giveBack?: () => Promise<void>;
  /** The previous choice must be known to offer Undo. */
  undoable?: boolean;
}

/** Opens an agent's AI. */
export const openAgentAi = (agentId: string) => router.push(`/agent-ai/${agentId}` as never);

/** Opens an agent's model, from its AI. `scope`: which of the right hand's two AIs (its own by default). */
export const openAgentModel = (agentId: string, scope?: BrainScope) =>
  router.push(`/agent-model/${agentId}${scope ? `?scope=${scope}` : ""}` as never);

export function AgentAiScreen({ agentId }: { agentId: string }) {
  const dir = useDirectory();
  const meId = useMeId();
  // Whoever may not change its AI loads none of it (its accounts, its keys): what it thinks with, and the lock.
  if (!changesAgentAi(dir.memberById, meId, dir.agentById.get(agentId))) return <AgentAiLocked agentId={agentId} />;
  return <AgentAiPage agentId={agentId} />;
}

/** The agent, the AI it thinks with on its corner, then what thinks in one sentence. */
function AgentAiHero({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const dir = useDirectory();
  const agent = dir.agentById.get(agentId);
  const models = useModels().data?.models;
  const apiModel =
    agent && models
      ? apiModelName(t, agent.model, models.find((m) => m.id === agent.model)?.label, agent.brain?.maker ?? undefined)
      : t("brain.model");
  const thinks = brainLine(t, agent?.brain, apiModel, { agents: dir.agents });
  const mark = thinks.mark ?? apiProviderOf(agent?.model, models ?? []);
  return (
    <View style={styles.hero}>
      <View>
        <AgentFace agentId={agentId} size={HERO_FACE} />
        {mark ? (
          <View style={[styles.badge, { backgroundColor: c.grouped }]}>
            <ProviderLogo id={mark} size="sm" />
          </View>
        ) : null}
      </View>
      <Text variant="title2" tone="ink" style={styles.center}>
        {thinks.text}
      </Text>
    </View>
  );
}

function AgentAiLocked({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader title={t("mobile.intentAgents.thinks")} solid={false} grouped />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.in, { paddingBottom: insets.bottom + 24 }]}
      >
        <AgentAiHero agentId={agentId} />
        <Note icon="lock" inset>
          {t("agentPage.lock.admins")}
        </Note>
      </ScrollView>
    </View>
  );
}

function AgentAiPage({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const hold = usePlanHold(orgId, org);
  const api = useApi();
  const c = useColors();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const dir = useDirectory();
  const meId = useMeId();
  const agent = dir.agentById.get(agentId);
  const name = agent?.name ?? "";
  const g = agentGrammar(name);
  const ownerFirst = agent?.ownerUserId ? dir.memberById.get(agent.ownerUserId)?.name.split(" ")[0] : undefined;
  // As on the web: whoever may change its AI loads it (its owner, by name or by role, and who manages it); members
  // don't.
  const allowed = changesAgentAi(dir.memberById, meId, agent);
  const brain = useAgentBrain(orgId, agentId, allowed);
  // The list's rows, as every "Quem pensa" lists them (`aiChoiceRows`): accounts by maker, then the keys.
  const choice = useAiChoice(orgId, { kind: "agent", agentId });
  const { pending, save } = useSaveBrain(agentId);
  const qc = useQueryClient();
  const [switched, setSwitched] = useState<Switched | null>(null);
  // The toast can outlive the render that made it. Only the last saved switch can be undone.
  const latest = useRef<Switched | null>(null);
  const changing = useRef(false);
  const [switching, setSwitching] = useState(false);
  // Preview the confirmed choice while it saves, including the read of a login’s current holders.
  const [tapped, setTapped] = useState<AccountSelection | null>(null);
  // Looking at the plan: its usage is looked up again (it comes back as `machine.updated`).
  useEffect(() => {
    void api.machines.refreshAccountUsage(orgId).catch(() => undefined);
  }, [api, orgId]);

  // A pull asks the plans for their usage again and reads the agent's AI again.
  const pull = usePullRefresh(() => {
    void api.machines.refreshAccountUsage(orgId).catch(() => undefined);
    return brain.refetch();
  });
  const view = brain.data;
  const kind = accountKindOf(view?.brain);
  // Its computer's row, where that computer's own sign-in shows once its CLI is signed in.
  const row = useAiAccounts(orgId, view?.canUsePlans === true && kind !== null).data?.computers.find(
    (c) => c.machineId === view?.computer?.machineId,
  );
  const model = view && kind ? modelRows(t, view, brainPlan(view)).find((r) => r.checked) : undefined;
  const accounts = view && kind ? agentAccounts(view, kind, agent?.ownerUserId, name) : [];
  const current = view ? accounts.find((a) => a.id === view.account) : undefined;
  const computer = computerNameOf(t, org?.name ?? "", view?.computer?.name ?? "", isPersonal(org));
  // The others of its owner's agents on `left` when it thinks for all of them, for "Switch them too" (as the web's).
  const teamOn = (left: MachineAccount | undefined, next: MachineAccount | null | undefined) =>
    left?.shared === true && (next == null || next.shared === true)
      ? (left.usedByIds ?? []).flatMap((id) => {
          const other = id === agentId ? undefined : dir.agentById.get(id);
          return other && other.ownerUserId === agent?.ownerUserId ? [{ id: other.id, name: other.name }] : [];
        })
      : [];
  const hadNow = (): PreviousBrain | null =>
    view ? { brain: view.brain, account: view.account, model: view.model, effort: view.effort } : null;
  // Someone else's plan: its owner hears it (said with the switch).
  const lentTo = (a: MachineAccount) => !a.mine && a.ownerId !== agent?.ownerUserId;
  // At its limit: the agent waits there until the plan renews (the row says until when, in amber).
  const full = (a: MachineAccount) => a.usage != null && planState(a.usage, Date.now(), !lentTo(a)).state === "limited";
  // Guard the first await as well: taking a login reads the agents losing it before the save begins.
  const runSwitch = async (work: () => Promise<void>) => {
    if (changing.current) return;
    changing.current = true;
    setSwitching(true);
    try {
      await work();
    } catch (error) {
      toast({ title: errorText(t, error), icon: "x" });
    } finally {
      changing.current = false;
      setTapped(null);
      setSwitching(false);
    }
  };
  const announce = (change: Switched) => {
    latest.current = change;
    setSwitched(change.team.length || change.missed.length ? change : null);
    toast(
      accountToast(t, change, () => {
        if (latest.current === change) void runSwitch(() => undo(change));
      }),
    );
  };
  // A login made for one agent thinks for one. Undo gives it back after releasing it here.
  const choose = (a: MachineAccount | null) =>
    runSwitch(async () => {
      const before = hadNow();
      if (!view || !before || !view.canEdit) return;
      if (view.brain !== "model" && (a?.id ?? null) === view.account) return;
      setTapped({ account: a?.id ?? null });
      const others = a ? takenFrom(a, name) : [];
      const input = { ...(a ? { brain: a.kind } : kind ? { brain: kind } : {}), ...accountInput(view, a) };
      const left = current;
      const giveBack =
        a && others.length > 0 ? await giveBackLogin(api.agents, orgId, loginHolders(a, agentId)) : undefined;
      const saved = await save(others.length > 0 ? { ...input, moveAccount: true } : input, null);
      if (!saved) return;
      const told = a && lentTo(a) ? t("connectAi.chat.told", { name: firstName(a.ownerName ?? "") }) : null;
      announce({
        line: accountSaved(t, name, a, input, saved),
        ...(told ? { told } : {}),
        said: a
          ? accountInLine(t, a)
          : kind
            ? ownSignInName(t, view.ownSignIn && view.canUsePlans, computer, kind)
            : "",
        before,
        ...(giveBack ? { giveBack } : {}),
        target: { brain: saved.brain, account: saved.account },
        team: teamOn(left, a),
        from: left ? accountInLine(t, left) : "",
        others: [],
        missed: [],
      });
    });
  const pickKey = (r: AiChoiceRow) =>
    runSwitch(async () => {
      const before = hadNow();
      if (!before || r.selected || !view?.canEdit) return;
      const had = beforeKeyChange(choice.current, agent?.hasCredential);
      setTapped({ key: r.key });
      await choice.save(choice.choose(r));
      await brain.refetch({ cancelRefetch: false });
      const label = r.apiKey?.label ?? "";
      announce({
        line: [name, label].filter(Boolean).join(" · "),
        said: label,
        before,
        ...(had ? { undoTo: had } : { undoable: false }),
        team: [],
        from: "",
        others: [],
        missed: [],
      });
    });
  /** One more AI, starting with this agent; `spare`, for nobody yet: next in the order at the limit. */
  const addOne = (spare = false) =>
    openConnectAi({
      add: "1",
      agentId,
      ...(kind ? { plan: current ? planOfAccount(current) : planOfKind(kind) } : {}),
      ...(spare ? { spare: "1" } : {}),
    });
  /** A row's sign-in, for this agent: that login signed in again, or one more login of its account. */
  const signIn = (a: MachineAccount, how: "again" | "also") =>
    openConnectAi(
      how === "again" ? { again: a.id } : { agentId, plan: planOfAccount(a), ...(a.email ? { email: a.email } : {}) },
    );
  const refreshAgents = () => {
    for (const key of [keys.agents(orgId), keys.aiAccounts(orgId), keys.credentials(orgId)])
      void qc.invalidateQueries({ queryKey: key });
  };
  // The optional team action stays available after the toast leaves, as long as this account is still selected.
  const followUp =
    switched?.target && switched.target.brain === view?.brain && switched.target.account === view.account
      ? switched
      : null;
  const switchTeam = (shown: Switched) =>
    runSwitch(async () => {
      const { target } = shown;
      if (!target || latest.current !== shown || !shown.team.length) return;
      const { others, missed } = await switchOtherAgents(
        shown.team,
        shown.before.account,
        (id) => api.agents.brain(orgId, id),
        (id) => api.agents.setBrain(orgId, id, target),
      );
      refreshAgents();
      const names = [name, ...others.map((o) => o.name)];
      announce({
        ...shown,
        others,
        missed,
        team: [],
        line: others.length ? t("connectAi.doneAll", { names: namesText(t, names, 2), label: shown.said }) : shown.line,
      });
    });
  const undo = async ({ before, others, giveBack, undoTo }: Switched) => {
    latest.current = null;
    setSwitched(null);
    if (undoTo) {
      await choice.save(undoTo);
      await brain.refetch({ cancelRefetch: false });
    } else {
      const restored = await save(
        before.brain === "model" ? { brain: "model", effort: before.effort } : before,
        null,
        giveBack,
      );
      if (!restored) return;
    }
    if (others.length) {
      const results = await Promise.allSettled(others.map((o) => api.agents.setBrain(orgId, o.id, o.before)));
      refreshAgents();
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    }
    toast({ title: t("agentPage.work.brain.v2.undone"), icon: "check" });
  };

  const usage = view && kind ? thinkingUsage(view, kind) : undefined;
  const limited = usage ? planState(usage, Date.now(), view?.extraUsage !== false).state === "limited" : false;
  const modelLimit = modelLimitText(t, i18n.language, usage, current?.provider, model?.value);
  const chain = view
    ? agentChain(view, agent?.ownerUserId)
    : { next: null, moves: false, goesOnWith: undefined, waits: false, ownFirst: false };
  // At its limit, another account in the order may already cover the agent’s runs.
  const waits = limited && (chain.waits || !chain.moves);
  const signedOut = current != null && signInOf(current) === "signed_out" && current.mine;
  const signInAgain = current != null && offersSignInAgain(current) && current.mine;
  // A coding plan's key that its endpoint refused: a new key, on that plan's sign-in.
  const refused = signInAgain && current && isPlanId(current.provider) ? current.provider : null;
  // Someone else's plans listed for whoever may use them: whose they are, and that their owner hears it.
  const lends = view?.canUseOthersPlans === true && accounts.some((a) => !a.mine && a.ownerId !== agent?.ownerUserId);
  const accountNote = signedOut
    ? t(refused ? "aiAccounts.page.keyRefused" : "agentPage.work.brain.accountSignedOut")
    : current != null && signInOf(current) === "unknown"
      ? t("aiAccounts.page.statusUnknown")
      : waits
        ? t("agentPage.work.brain.v2.fullWait", g)
        : lends
          ? t("agentPage.work.brain.accountOthers")
          : view && !view.canUsePlans && ownerFirst
            ? t("agentPage.work.brain.accountWho", { ...g, owner: ownerFirst })
            : null;
  // What its runs do at its plan's limit (the web's line under the account in use): the accounts they go on with, or
  // that it waits. At its limit with none to go on with, the note above says it.
  const limitLine =
    chain.next === null || signedOut || waits
      ? null
      : chain.goesOnWith
        ? t("agentPage.work.brain.limit.now", { account: accountInChain(t, chain.goesOnWith, kind) })
        : limitOrderText(t, chain.next, kind);
  const ownRow = view !== undefined && kind !== null && ownSignInListed(view, row, kind);
  const choices = view ? accountChoices(accounts, [view.account]) : [];
  const adds = allowed && view?.canManageAccounts === true;
  // The way out where nothing else takes its runs: its computer's own sign-in first, where that thinks for it, else one
  // more account of its AI (at its limit for this agent now; before it, next in its order, its own first). At its
  // limit with one of its owner's free accounts of that AI with room (`limitOffers`), its row in the list is the way.
  const offers = waits && kind && view ? limitOffers(accounts, kind, view.account) : [];
  const alone = waits ? offers.length === 0 : !limited && chain.next?.length === 0 && view?.accountPinned !== true;
  const ownFirst = allowed && alone && ownRow && chain.ownFirst;
  // "Add account" closes the list, as on the web: for whoever may change its AI (its screen says what each may add).
  // Its account signed out, the row signs that one in again instead (a refused key: a new key).
  const mayAdd = view !== undefined && allowed && !hold;
  // Not twice: the list's own "Add account" right above already adds one, unless it signs one in again instead.
  const addsOne = adds && alone && !ownFirst && (!mayAdd || signInAgain);
  // On someone else's computer only whoever connected it adds a sign-in: with nothing of the owner's there, why, under
  // the list.
  const lockedHere = view !== undefined && kind !== null && !ownRow && choices.length === 0 && !adds;
  const pairer = useMachines(orgId, lockedHere).data?.find((m) => m.id === view?.computer?.machineId)?.pairedBy;
  // Who signs an account in here, as the web's: who adds accounts on its computer, off a billing hold.
  const signs = view?.canManageAccounts === true && !hold;
  // Only a confirmed choice can replace the active account while its save is in flight.
  const selection = selectedAgentAccount(view, choice.selected?.key ?? null, pending, tapped);
  const ownChecked = "account" in selection && selection.account === null;

  /** The logins of the account a row stands for (`sameAs`), on the agent's computer. */
  const loginsOf = (r: AiChoiceRow) => {
    const id = r.account?.sameAs ?? r.account?.id;
    return view ? view.accounts.filter((a) => (a.sameAs ?? a.id) === id) : [];
  };
  /** A row of the list: what it says, whether it is the one in use, and what a tap does (`accountRowAct`). */
  const accountRow = (r: AiChoiceRow): AgentAccountOption | null => {
    if (!view) return null;
    const text = choiceText(t, r, i18n.language);
    const lead = text.mark ? { mark: text.mark } : { icon: "key" as const };
    if (r.type === "key") {
      const checked = "key" in selection && selection.key === r.key;
      return {
        key: r.key,
        label: text.label,
        sub: text.sub,
        ...lead,
        off: !r.usable,
        checked,
        act: r.selected ? "current" : r.usable ? "use" : "locked",
        ...(r.selected || !r.usable ? {} : { onPress: () => void pickKey(r) }),
      };
    }
    if (r.type !== "plan") {
      // The computer's own sign-in in use, where its row isn't listed on its own (`OWN`).
      if (ownRow) return null;
      return { key: r.key, label: text.label, ...lead, off: false, checked: ownChecked, act: "current" };
    }
    const logins = loginsOf(r);
    const pick = accountChoices(logins, [view.account])[0];
    if (!pick) return null;
    const a = pick.login;
    const now = view.brain !== "model" && logins.some((l) => l.id === view.account);
    const act = accountRowAct({
      now,
      usable: r.usable,
      reason: r.reason,
      also: pick.also,
      login: a,
      agentName: name,
      signs,
    });
    if (act === null) return null;
    const checked = "account" in selection && logins.some((l) => l.id === selection.account);
    const out = now ? signInAgain : act === "again";
    return {
      key: r.key,
      label: text.label,
      sub: agentAccountSub(t, pick, name, act, text.sub),
      summary: !out && a.mine ? accountSub(a) : undefined,
      ...lead,
      off: act === "locked",
      amber: out,
      ...(r.usable && !out && text.value ? { value: text.value, full: full(a) } : {}),
      checked,
      act,
      // The one in use does something only when it waits on a sign-in; a locked one, nothing.
      ...(act === "locked" || (act === "current" && !(signInAgain && mayAdd))
        ? {}
        : {
            onPress: () => {
              if (act === "use" || act === "move") void choose(a);
              else signIn(a, act === "also" ? "also" : "again");
            },
          }),
    };
  };
  const rows = choice.rows.flatMap((r) => {
    const out = accountRow(r);
    return out ? [out] : [];
  });
  if (ownRow && kind && view) {
    rows.unshift({
      key: OWN,
      mark: kind,
      label: ownSignInName(t, view.ownSignIn && view.canUsePlans, computer, kind),
      checked: ownChecked,
      off: false,
      act: ownChecked ? "current" : "use",
      onPress: ownChecked ? undefined : () => void choose(null),
    });
  }
  const activeRow = rows.find((r) => r.checked);
  const addAccount = mayAdd
    ? {
        label: refused
          ? t("aiAccounts.page.newKey")
          : signInAgain
            ? t("agentPage.work.brain.signInAgain")
            : t("aiFlow.title"),
        onPress: () => (signInAgain && current ? signIn(current, "again") : openConnectAi({ add: "1", agentId })),
      }
    : null;

  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader title={t("mobile.intentAgents.thinks")} solid={false} grouped />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        {...(allowed
          ? { refreshControl: <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} /> }
          : {})}
        contentContainerStyle={[styles.in, { paddingBottom: insets.bottom + 24 }]}
      >
        <AgentAiHero agentId={agentId} />
        {hold ? <PlanHoldNote org={org} inset /> : null}
        {view?.computer?.machineId && view.brain !== "model" ? (
          <CliFetchNote machineId={view.computer.machineId} cli={CLI_OF_BRAIN[view.brain]} />
        ) : null}
        {!allowed ? (
          <Note icon="lock" inset>
            {t("agentPage.lock.admins")}
          </Note>
        ) : brain.isPending ? (
          <SkeletonList rows={3} />
        ) : !view ? (
          <LoadFailed onRetry={() => void brain.refetch()} />
        ) : (
          <>
            {/* Where it goes at its limit is read on a tap: the rows say what it thinks with now. */}
            <GroupedHeader
              {...(limitLine
                ? { hint: { name: t("common.about", { label: t("agentPage.work.brain.account") }), text: limitLine } }
                : {})}
            >
              {t("agentPage.work.brain.account")}
            </GroupedHeader>
            {choice.loading && !activeRow ? (
              <SkeletonList rows={1} />
            ) : (
              <AgentAccountPicker
                rows={rows}
                canEdit={view.canEdit}
                busy={switching}
                add={addAccount}
                ownFirst={ownFirst ? OWN : null}
              />
            )}
            {kind === "antigravity" && geminiPersonal(current) ? (
              <Note icon="info" inset>
                {t("connectAi.plan.gemini.warning")}
              </Note>
            ) : null}
            {lockedHere ? (
              <Note icon="lock" inset>
                {t("connectAi.accountsLocked", { name: pairer?.name.split(" ")[0] ?? "", computer })}
              </Note>
            ) : null}
            {/* A signed-out row already says how to reconnect in its caption. */}
            {accountNote && !(signedOut && activeRow?.amber) ? <GroupedFooter>{accountNote}</GroupedFooter> : null}
            {kind && addsOne ? (
              <>
                <Gap />
                <GroupedList>
                  <GroupedRow icon="plus" label={t("usageCard.addAccount")} onPress={() => addOne(!waits)} />
                </GroupedList>
              </>
            ) : null}
            {/* Modelo and Esforço: the one choice every picker shares (`AiChoiceFields`), with something to think. */}
            {choice.selected ? (
              <>
                <Gap />
                <AiChoiceFields target={{ kind: "agent", agentId }} parts={["model", "effort"]} disabled={switching} />
                {modelLimit || model?.needs ? (
                  <GroupedFooter>
                    {[modelLimit, model?.needs ? t(`brain.modelHow.${model.needs}`) : null].filter(Boolean).join("\n")}
                  </GroupedFooter>
                ) : null}
              </>
            ) : null}
            <Gap />
            <GroupedList>
              <GroupedRow
                label={t("agentPage.work.brain.v2.more")}
                labelLines={0}
                subLines={0}
                sub={advancedContents(t, {
                  kind: view.brain,
                  autoModel: isAuto(view.brain === "model" ? agent?.model : view.effectiveModel),
                  speed: viewSpeedFits(view),
                })}
                chevron
                onPress={() => openAgentAdvanced(agentId)}
              />
              {followUp && followUp.team.length > 0 ? (
                <GroupedRow
                  accent
                  label={t("agentPage.work.brain.v2.alsoSwitch")}
                  sub={t("agentPage.work.brain.v2.alsoUses", {
                    count: followUp.team.length,
                    names: namesText(
                      t,
                      followUp.team.map((a) => a.name),
                      2,
                    ),
                    account: followUp.from,
                  })}
                  labelLines={0}
                  subLines={0}
                  disabled={switching}
                  onPress={() => void switchTeam(followUp)}
                />
              ) : null}
            </GroupedList>
            {followUp && followUp.missed.length > 0 ? (
              <GroupedFooter>
                {t("agentPage.work.brain.v2.missed", {
                  count: followUp.missed.length,
                  names: namesText(t, followUp.missed, 2),
                })}
              </GroupedFooter>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

/** The agent's face over what it thinks with, the AI's mark on its corner. */
const HERO_FACE = 76;

/** How far the dock travels to leave the screen, past its own height. */
const DOCK_OUT = 28;
/**
 * Android docks the effort in Material 3's bottom bar (16 at its sides, 12 over it and under it, the bars' tone, across
 * the screen's foot) instead of a capsule floating over the list.
 */
const DOCKED = Platform.OS === "android";
/** Between the list's last row and the effort's bar over it. */
const DOCK_CLEAR = 16;

/**
 * The effort, floating over the model list in the thumb's reach, whatever is scrolled under it (on Android docked in
 * the bottom bar across the screen's foot, `DOCKED`). It slides away with "Automático", which picks the effort too.
 * Folded like a book, it keeps to the half past the fold, so it never sits across the curve (ADR 0212).
 */
function EffortDock({
  agentId,
  scope,
  shown,
  onHeight,
}: {
  agentId: string;
  scope?: BrainScope;
  shown: boolean;
  onHeight: (h: number) => void;
}) {
  const { colors, shadows } = useTheme();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const foldSide = useFoldRoom();
  const dir = useDirectory();
  const { orgId } = useOrg();
  const view = useAgentBrain(orgId, agentId, true, false, scope).data;
  const effort = useEffortChoice(agentId, view?.effort, scope);
  const catalog = useModels().data?.models;
  const out = useSharedValue(shown ? 0 : 1);
  const height = useSharedValue(0);
  // A drawer's slide (`motion.sheet`); with reduced motion it is simply there or gone.
  useEffect(() => {
    out.set(reduced ? (shown ? 0 : 1) : withSpring(shown ? 0 : 1, motion.sheet));
  }, [shown, reduced, out]);
  const slid = useAnimatedStyle(() => ({
    transform: [{ translateY: out.get() * (height.get() + insets.bottom + DOCK_OUT) }],
  }));
  const row = (
    <EffortRow
      value={effort.value}
      onChange={effort.change}
      levels={
        view
          ? effortLevelsFor(
              view.brain,
              view.brain === "model" ? dir.agentById.get(agentId)?.model : view.effectiveModel,
              view.options,
              { catalog, provider: view.accounts.find((a) => a.id === view.account)?.provider },
            )
          : []
      }
      kind={view?.brain}
      disabled={view?.canEdit !== true}
    />
  );
  return (
    <Animated.View
      pointerEvents={shown ? "auto" : "none"}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
      onLayout={(e) => {
        height.set(e.nativeEvent.layout.height);
        onHeight(e.nativeEvent.layout.height);
      }}
      style={[
        ...(DOCKED
          ? [
              styles.docked,
              // A card's surface in both themes: the bars' tone was a band in dark and the page's own gray in light.
              { paddingBottom: insets.bottom + 12, backgroundColor: colors.raised },
              foldSide && padPastFold(foldSide, SCREEN_X),
            ]
          : [
              styles.dock,
              { bottom: insets.bottom + 8, boxShadow: shadows.e2 },
              foldSide && insetPastFold(foldSide, SCREEN_X),
            ]),
        slid,
      ]}
    >
      {DOCKED ? (
        row
      ) : (
        <Glass liquid intensity={70} style={[styles.dockGlass, { borderColor: colors.line2 }]}>
          {row}
        </Glass>
      )}
    </Animated.View>
  );
}

/**
 * The agent's model, pushed from its AI ("Modelo"): Automático, or one of its brain's models (every model of its
 * coding plan, with what each is sold as), and with a fixed model how hard it thinks. A tap saves at once.
 */
export function AgentModelScreen({ agentId, scope }: { agentId: string; scope?: BrainScope }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const dir = useDirectory();
  const g = agentGrammar(dir.agentById.get(agentId)?.name ?? "");
  const brain = useAgentBrain(orgId, agentId, true, false, scope);
  const pull = usePullRefresh(brain.refetch);
  const { pending, save } = useSaveBrain(agentId, scope);
  // The model tapped while its save is on its way: its row is checked on the tap, and the effort follows it.
  const [tapped, setTapped] = useState<string | null>(null);
  const picked = pending.model !== undefined ? tapped : null;
  // Opened straight from a link too: the plans' lists come with it.
  useModels();
  const view = brain.data;
  const plan = view ? brainPlan(view) : undefined;
  const rows = view ? modelRows(t, view, plan) : [];
  const freeHint =
    planFreeHint(t, plan) ??
    brainMissingHint(
      t,
      view?.options.find((o) => o.kind === view.brain && !plan),
    );
  // A model without a maker of its own wears its plan's mark, else its brain's.
  const mark = (plan && view?.accounts.find((a) => a.id === view.account)?.provider) || (view?.brain ?? "");
  const hasModels = view !== undefined && view.brain !== "model";
  const fixed = hasModels && !isAuto(picked ?? view.effectiveModel);
  const [dock, setDock] = useState(0);
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader title={t("agentPage.work.brain.planModel")} solid={false} grouped />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        // The list's end clears the effort over it: the floating capsule's room (iOS), or the docked bar's whole height
        // (Android, the navigation bar's inset in it).
        contentContainerStyle={[
          styles.in,
          { paddingBottom: fixed && DOCKED ? dock + DOCK_CLEAR : insets.bottom + 24 + (fixed ? dock : 0) },
        ]}
      >
        {brain.isPending ? (
          <SkeletonList rows={4} />
        ) : !view || view.brain === "model" ? (
          // An agent on an API key has no plan's models to pick here: what opened this can't be shown, as a failed load.
          <LoadFailed onRetry={() => void brain.refetch()} />
        ) : (
          modelSections(rows).map((s) => (
            <Fragment key={s.maker ?? ""}>
              {s.maker ? <GroupedHeader>{providerLabel(s.maker)}</GroupedHeader> : null}
              <GroupedList>
                {s.rows.map((r) => {
                  const checked = picked !== null ? r.value === picked : r.checked;
                  return (
                    <GroupedRow
                      key={r.value}
                      label={r.label}
                      // What tells the models apart, whole: "Uses up the plan fast…" lost it.
                      {...(r.sub ? { status: r.sub, subLines: 2 } : {})}
                      {...(r.note ? { hint: { name: t("common.about", { label: r.label }), text: r.note } } : {})}
                      {...(isAuto(r.value)
                        ? { icon: "sparkle" as const }
                        : { leading: <ProviderLogo id={r.maker ?? mark} size="row" /> })}
                      checked={checked}
                      disabled={!view.canEdit}
                      onPress={() => {
                        if (checked) return;
                        const ai = aiChoiceOf(view);
                        const done = t("agentPage.work.saved.brain", {
                          ...g,
                          brain: ai === "key" ? r.label : thinksWith(t, ai, r.label),
                        });
                        setTapped(r.value);
                        void save(modelInput(r.value, view), done);
                      }}
                    />
                  );
                })}
              </GroupedList>
            </Fragment>
          ))
        )}
        {view && freeHint ? (
          <Note icon="info" inset>
            {freeHint}
          </Note>
        ) : null}
      </ScrollView>
      {hasModels ? <EffortDock agentId={agentId} scope={scope} shown={fixed} onHeight={setDock} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  in: { paddingHorizontal: 16, paddingTop: 8 },
  hero: { alignItems: "center", gap: 12, paddingTop: 8, paddingBottom: 4 },
  center: { textAlign: "center" },
  // The AI's mark on the face's corner, ringed in the page's gray so it reads apart from the face.
  badge: { position: "absolute", right: -6, bottom: -6, padding: 4, borderRadius: 12 },
  // Floating over the list on the screen's own sides, as everything else on it.
  dock: { position: "absolute", left: SCREEN_X, right: SCREEN_X, borderRadius: 28 },
  dockGlass: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
    borderRadius: 28,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  // Android's docked bar across the screen's foot (its bottom room, the navigation bar's inset and 12, set inline).
  docked: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: SCREEN_X, paddingTop: 12 },
});
