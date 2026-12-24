import type { BrainScope, Credential, Edition, MachineAccount, MachineAccountKind } from "@agenteschat/client";
import {
  keys,
  useAgentBrain,
  useAiAccounts,
  useApi,
  useComputerSetup,
  useMachines,
  useModels,
} from "@agenteschat/client";
import {
  accountInLine,
  accountTitle,
  type ExistingAi,
  existingAi,
  groupPlans,
  pickable,
  planWordOf,
  runsFreeModels,
  unnamedAccount,
  withSub,
} from "@agenteschat/client/lib/ai-accounts";
import { answersOthers, audienceOf } from "@agenteschat/client/lib/audience";
import { computerEdition, computerName, etaLine, managedNamed, setupView } from "@agenteschat/client/lib/computer";
import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import { errorText, holdText, keyRefusal } from "@agenteschat/client/lib/errors";
import { joinNames, NAMES_SHOWN, namesText } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { brainTool, cliCommandWayOut, installableCli, machineTitle } from "@agenteschat/client/lib/machines";
import {
  type AiChoice,
  ALL_AGENTS,
  behindComputer,
  catchUp,
  dimmedLine,
  type ExistingSignIn,
  FREE_PLAN,
  firstDimmed,
  gateLine,
  hostConnecting,
  kindOf,
  ownSignInFor,
  PLAN_CHOICES,
  type PlanChoice,
  type PlanGate,
  planGate,
  planGateWithoutAgent,
  planLabel,
  planMark,
  planOfAccount,
  planPickText,
  planTitle,
  signsInOnce,
  withHomeComputer,
} from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import {
  geminiPersonal,
  isPlanId,
  type planOf,
  planReplies,
  providerFitsChoice,
  signInProviderOf,
} from "@agenteschat/client/lib/plans";
import {
  keyLooksValid,
  keyName,
  keyStepHint,
  keyThinks,
  type ProviderId,
  providerLabel,
  providerOf,
} from "@agenteschat/client/lib/providers";
import { agentOnKey, rightHandOnKey } from "@agenteschat/client/lib/right-hand";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  type AgentAppearance,
  Button,
  Card,
  Dialog,
  DialogBody,
  Disclosure,
  Field,
  Icon,
  InfoHint,
  Input,
  Locked,
  OptionCard,
  ProviderLogo,
  RadioGroup,
  Segmented,
  SettingNote,
  Spinner,
} from "@agenteschat/ui";
import { matchesWords } from "@agenteschat/ui/search";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ConnectHave, type HaveItem, HaveRow, haveMark, renameOf, sortHave } from "@/components/arrival/ConnectHave";
import { ToolOffWayOut } from "@/components/devices/ToolOneClick";
import { useOrg } from "@/components/org-context";
import { KeyMismatch, KeyRefused, ProviderSelect } from "@/components/ProviderKey";
import { managedOf, SetupProgress, useSetupWait, useWaitReader } from "@/components/WorkspaceComputer";
import { useDirectory } from "@/hooks/useDirectory";
import { useRenameAccount } from "@/hooks/useRenameAccount";
import { useToast } from "@/lib/toast";
import { AddAccount, OpenPage, Step, StepTitle } from "./AddAccountFlow";
import { CliCheckAgain, CliMissing } from "./CliMissing";
import { EndpointForm } from "./EndpointForm";
import { AnswersLine, usePlanRepliesShown } from "./PlanReplies";
import { PlanHold, usePlanHold } from "./plan-hold";

export { PlanHold, usePlanHold };

/*
 * The steps of connecting an AI, under the one narrow dialog that names it (`BandDialog`): what the person already has
 * for the agent, a plan's sign-in on the agent's computer (ADR 0059), or an API key. While the workspace's computer is
 * on its way, a plan's steps wait in place and turn on by themselves, with what needs no computer (a maker's page, a
 * key to paste) on meanwhile. `AiPicker` and `ExistingList` are the page other AI apps open (ADR 0187).
 */

/**
 * What each plan can do now for one agent (`planGate`), from its brain view, its computer's accounts row and the
 * workspace's setup. `poll`: asked again this often where no event keeps them current (the setup opens no socket).
 */
export function usePlanGates(orgId: string, agentId: string | undefined, poll: number | false = false) {
  const api = useApi();
  const { org } = useOrg();
  const asks = agentId !== undefined;
  const brain = useAgentBrain(orgId, agentId ?? "", asks, poll);
  const ai = useAiAccounts(orgId, asks, poll);
  // Codex's own sign-in is known only by a usage read with it: looked up again here (it comes back as
  // `machine.updated`, or with the next poll), so a computer's own ChatGPT sign-in shows before any turn ran.
  useEffect(() => {
    if (asks) void api.machines.refreshAccountUsage(orgId).catch(() => undefined);
  }, [api, orgId, asks]);
  const setupQ = useComputerSetup(orgId);
  const edition = computerEdition(setupQ.data);
  const setup = setupView(setupQ.data, setupQ.dataUpdatedAt);
  const machines = useMachines(orgId, asks, poll);
  const view = withHomeComputer(brain.data, ai.data?.computers, machines.data, edition);
  const row = ai.data?.computers.find((c) => c.machineId === view?.computer?.machineId);
  // Once ready, the workspace's computer is every agent's: a view from before that still has none is asked again
  // now with the accounts (a coding plan reads that computer's row there), not at their next poll. Until both
  // answers are in (`catchUp`, bounded), every plan reads as ready with its sign-in loading, as the rest of the page
  // says ready. Asked once per agent: still none after it, and nothing is coming (`caughtUp`).
  const behind = behindComputer({ edition, setup, brain: view });
  const [caughtUp, setCaughtUp] = useState<string>();
  const caught = agentId !== undefined && caughtUp === agentId;
  const [asking, setAsking] = useState(false);
  const { refetch: brainAgain } = brain;
  const { refetch: accountsAgain } = ai;
  useEffect(() => {
    if (!behind || caught) return;
    setAsking(true);
    void catchUp([brainAgain(), accountsAgain()]).then(() => {
      setAsking(false);
      setCaughtUp(agentId);
    });
  }, [behind, caught, agentId, brainAgain, accountsAgain]);
  const catching = (behind && !caught) || asking;
  // A panel here waited for that computer: once it's ready, it says so whenever it shows again (another plan, another
  // step and back).
  const [waited, setWaited] = useState(false);
  const markWaited = useCallback(() => setWaited(true), []);
  const gateOf = (choice: PlanChoice): PlanGate =>
    catching
      ? { state: "ready" }
      : planGate({
          choice,
          edition,
          setup,
          // A coding plan also needs to know whether that computer takes a plan's key, and Claude or ChatGPT on a
          // computer the person connected whether its own sign-in is there (`ownSignInFor`).
          brain: view && (ai.data || !(isPlanId(choice) || view.ownSignIn)) ? view : undefined,
          computer: row,
          caughtUp: caught,
          standing: org.standing,
        });
  // A poll that fails once keeps the last view: a sign-in in progress goes on. A read that failed with nothing to show
  // ends the panel's wait with Tentar de novo.
  const failed = (brain.isError && !view) || (ai.isError && !ai.data) || (setupQ.isError && !setupQ.data);
  // Its first reads still on their way (a gate that stays loading once they are in waits on something else).
  const reading = asks && (brain.isPending || ai.isPending || setupQ.isPending);
  const { refetch: setupAgain } = setupQ;
  const retry = useCallback(() => {
    for (const again of [brainAgain, accountsAgain, setupAgain]) void again();
  }, [brainAgain, accountsAgain, setupAgain]);
  return { gateOf, view, row, failed, reading, retry, edition, waited, markWaited, catching };
}

export type PlanGates = ReturnType<typeof usePlanGates>;

/**
 * Which one the person pays with, a plan or an API key, then one select of whose (a plan that can't sign in dims, and
 * still opens its panel), with the chosen option's `panel` right under it: nothing comes between an option and its
 * steps. `have`: what the person already has (`ExistingList`), before them; with `choice` null one of its rows is
 * chosen, and it gets the panel. `keySelect`: the key's makers (its draft is the caller's), when one may be chosen.
 */
export function AiPicker({
  choice,
  onPick,
  dims,
  offSystem,
  panel,
  have,
  keySelect,
  busy = false,
}: {
  choice: AiChoice | null;
  onPick: (choice: AiChoice) => void;
  dims?: (choice: PlanChoice) => boolean;
  /** The computer's system where a plan doesn't run there (`planOffSystem`): its row says so before it is picked. */
  offSystem?: (choice: PlanChoice) => string | null;
  panel: ReactNode;
  have?: (panel: ReactNode) => ReactNode;
  keySelect?: ReactNode;
  /** A key is saving: the choice waits for it. */
  busy?: boolean;
}) {
  const { t } = useTranslation();
  // Back from the key, the plan it left.
  const lastPlan = useRef<PlanChoice>("claude");
  if (choice && choice !== "key") lastPlan.current = choice;
  return (
    // biome-ignore lint/a11y/useSemanticElements: rows and selects, not a native fieldset
    <div className="ai-picker" role="group" aria-label={t("onboarding.keyStep.title")}>
      {have?.(choice === null && panel)}
      <Segmented
        block
        label={t("connectAi.pay.label")}
        disabled={busy}
        value={choice === "key" ? "key" : "plan"}
        onValueChange={(next) => onPick(next === "key" ? "key" : lastPlan.current)}
        options={[
          { value: "plan", label: t("connectAi.pay.plan") },
          { value: "key", label: t("connectAi.pay.key") },
        ]}
      />
      {choice === "key" ? (
        keySelect
      ) : (
        <ProviderSelect<PlanChoice>
          aria-label={t("connectAi.pick.plan")}
          placeholder={t("connectAi.pick.placeholder")}
          value={choice ?? undefined}
          onValueChange={onPick}
          matches={(o, q) => matchesWords(planPickText(t, o.value), q)}
          // Plans that don't run on the computer's system go last, under a heading that says so: every row stays
          // one line tall.
          options={[...PLAN_CHOICES.filter((c) => !offSystem?.(c)), ...PLAN_CHOICES.filter((c) => offSystem?.(c))].map(
            (c) => {
              const off = offSystem?.(c);
              return {
                value: c,
                label: planLabel(t, c),
                leading: <ProviderLogo id={planMark(c)} size="xs" off={dims?.(c)} />,
                ...(off ? { group: t("connectAi.offSystemGroup", { system: off }) } : {}),
              };
            },
          )}
        />
      )}
      {choice !== null && panel}
    </div>
  );
}

/** What an agent thinks with after a row of what the person already had: an account (`account`), or a key. */
export interface ExistingUsed {
  label: string;
  choice: AiChoice;
  account?: MachineAccount;
  key?: Credential;
  /** Which of the team's right hand's AIs moved: the words say whose it is. */
  scope?: BrainScope;
  /** A workspace endpoint's key none of whose models has passed a test yet: said, with the way to test them. */
  untested?: Credential;
}

/**
 * What the person already has for one agent (`existingAi`) and what using a row does: an account moves the agent onto
 * it, a workspace key puts it on the workspace's model with that key. The account the agent is set to think with is
 * listed too while signed out: that sign-in ended or never began, and signing in again is the way out.
 */
export function useExistingAi({
  gates,
  agent,
  credentials,
  onUsed,
}: {
  gates: PlanGates;
  agent: PlanAgent;
  /** The workspace's keys the person may give it (none for someone who may not). */
  credentials: readonly Credential[];
  onUsed: (agentId: string, used: ExistingUsed) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const models = useModels();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<ReturnType<typeof keyRefusal>>(null);
  const view = gates.view?.agentId === agent.id ? gates.view : undefined;
  const rows = view ? existingAi(view, credentials) : null;
  const save = async (run: () => Promise<ExistingUsed>) => {
    setBusy(true);
    setRefused(null);
    try {
      const used = await run();
      for (const key of [
        keys.agentBrain(org.id, agent.id),
        keys.agents(org.id),
        keys.aiAccounts(org.id),
        keys.credentials(org.id),
      ])
        void qc.invalidateQueries({ queryKey: key });
      onUsed(agent.id, used);
    } catch (error) {
      const refusal = keyRefusal(t, error);
      setRefused(refusal);
      if (!refusal) toast.show(errorText(t, error), "error");
    } finally {
      setBusy(false);
    }
  };
  const pickAccount = (a: MachineAccount, move: boolean) =>
    save(async () => {
      const next = await api.agents.setBrain(org.id, agent.id, {
        brain: a.kind,
        account: a.id,
        ...(move ? { moveAccount: true } : {}),
      });
      return {
        label: accountInLine(t, a),
        choice: planOfAccount(a),
        account: a,
        ...(next.scope ? { scope: next.scope } : {}),
      };
    });
  // The workspace's model on that key: the agent's model where the key runs it, else one the key does (an endpoint's
  // own for an endpoint key, Automático for a catalog one, which follows it).
  // Tried first: a key kept earlier may have run out of credit, and "now thinks with it" has to be true. An endpoint's
  // key has no call of its own to try: its models' last tests say whether it thinks (`keyThinks`).
  const pickKey = (key: Credential) =>
    save(async () => {
      const { check } = await api.agents.checkCredential(org.id, key.id);
      if (check === "unchecked" && key.provider !== CUSTOM_PROVIDER)
        toast.show(t("connectAi.key.savedUnchecked", { provider: keyName(key) }), "info");
      const untested = keyThinks(key) ? {} : { untested: key };
      const row = dir.agentById.get(agent.id);
      // The team's right hand: a key is the workspace's AI, so everyone without their own thinks with it.
      if (view?.scope === "mine" && row) {
        await rightHandOnKey(api, org.id, row, key, models.data?.models ?? []);
        return { label: key.label, choice: "key", key, scope: "workspace", ...untested };
      }
      await agentOnKey(
        api,
        org.id,
        { id: agent.id, model: row?.model, brain: view?.brain },
        key,
        models.data?.models ?? [],
      );
      return { label: key.label, choice: "key", key, ...untested };
    });
  return { rows, busy, refused, pickAccount, pickKey };
}

/**
 * Why a row of what the person already has is off (its plan's gate dims it), said once under the rows, with the way out
 * where its program is switched off on that computer. Nothing while every row can be picked.
 */
export function DimmedWhy({ rows, gates }: { rows: readonly ExistingAi[]; gates: PlanGates }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const machines = useMachines(org.id, gates.edition !== null);
  const { view } = gates;
  const dimmed = firstDimmed(pickable(rows), gates.gateOf);
  if (!view || !dimmed) return null;
  const machine = machines.data?.find((m) => m.id === view.computer?.machineId);
  const off =
    dimmed.gate.state === "unsupported" && dimmed.gate.reason === "tool_off" && machine?.kind !== "managed"
      ? machine
      : undefined;
  return (
    <>
      <SettingNote icon={off ? "computer" : "alert"}>
        {dimmedLine(t, dimmed.gate, {
          edition: gates.edition,
          kind: dimmed.kind,
          computer: computerName(t, org.name, managedNamed(view.computer), isPersonal(org)),
          machine,
        })}
      </SettingNote>
      {off && <ToolOffWayOut machine={off} tool={brainTool(dimmed.kind)} />}
    </>
  );
}

/**
 * The rows of what the person already has, on the page other AI apps open: the line over them while one can be picked,
 * the list with its "all accounts" dialog, why dimmed rows are off, a refusal, the note on someone else's plan
 * (`lends`), then "or" over the new sign-ins under them.
 */
export function ExistingList({
  rows,
  agentName,
  lead,
  dims,
  onPick,
  busy,
  refused,
  why,
  lends,
}: {
  rows: readonly ExistingAi[];
  agentName: string;
  lead: string;
  dims: (choice: PlanChoice) => boolean;
  onPick: (id: string) => void;
  busy: boolean;
  refused: ReturnType<typeof keyRefusal>;
  /** Why a dimmed row is off, said once under the rows. */
  why?: ReactNode;
  lends: boolean;
}) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const list = (wide: boolean) => (
    <ConnectHave
      rows={rows}
      agentName={agentName}
      value={undefined}
      onChange={(id) => {
        setAll(false);
        onPick(id);
      }}
      dims={dims}
      all={wide}
      onAll={() => setAll(true)}
      disabled={busy}
      acts
    />
  );
  return (
    <>
      {pickable(rows).length > 0 && <p className="ai-picker__or">{lead}</p>}
      {list(false)}
      <Dialog open={all} onOpenChange={setAll} title={t("connectAi.chat.allTitle")} closeLabel={t("common.close")}>
        {all && <DialogBody>{list(true)}</DialogBody>}
      </Dialog>
      {why}
      {refused && <KeyRefused refusal={refused} />}
      {lends && <p className="ai-picker__or ai-picker__or--note">{t("agentPage.work.brain.accountOthers")}</p>}
      <p className="ai-picker__or">{t("connectAi.have.other")}</p>
    </>
  );
}

/**
 * A workspace endpoint's key none of whose models has passed a test yet: the real cause, and "Testar modelos", which
 * opens its models and tests them again where they are. `onTested`: the key with those tests.
 */
export function KeyUntested({ cred, onTested }: { cred: Credential; onTested: (cred: Credential) => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingNote
        icon="alert"
        live
        action={<Button onClick={() => setOpen(true)}>{t("connectAi.key.testModels")}</Button>}
      >
        {t("connectAi.key.untested", { name: keyName(cred) })}
      </SettingNote>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t("endpoint.modelsTitle", { name: cred.label })}
        closeLabel={t("common.close")}
      >
        {open && (
          <EndpointForm
            orgId={org.id}
            credential={cred}
            onCancel={() => setOpen(false)}
            onDone={(tested) => {
              setOpen(false);
              onTested(tested);
            }}
          />
        )}
      </Dialog>
    </>
  );
}

/** An agent a plan may think for, as the row of faces draws it. */
export interface PlanAgent {
  id: string;
  name: string;
  appearance?: AgentAppearance;
  initials?: string;
}

/** An agent of "All agents"; `done`: it already thinks with this plan. */
type PlanSetAgent = PlanAgent & { done?: boolean };

interface PlanPanelProps {
  choice: PlanChoice;
  gates: PlanGates;
  /** The viewer's agents a plan may think for, in the order offered. */
  agents: PlanAgent[];
  /** "All agents" for this plan (`allAgents`): none where it signs in once per account. */
  all: PlanSetAgent[];
  /** An agent's id, or `ALL_AGENTS` (`defaultTarget`). */
  target: string | undefined;
  /** The person came because the computer just got ready (its email, its notification): said first, once it is. */
  justReady?: boolean;
  /** A row of what the person already has signs in here, for the one agent: that sign-in, never the agent's own. */
  login?: ExistingSignIn;
  /**
   * An account of this plan picked before the panel opened ("Usar …"): whom the panel is for moves onto it as soon as
   * the plan is ready there, with no second click.
   */
  use?: MachineAccount;
  /** The dialog's footer: the account to use, and a sign-in's own buttons, go there. */
  actionsAt?: HTMLElement | null;
  /** "Usar uma chave de API agora": the API key row. */
  onKey: () => void;
  /**
   * Self-host with no computer for the agent: Connect a device, in place over the dialog, on the onboarding too (its
   * flows wait by polling, since no socket is open there).
   */
  onComputer?: () => void;
  /**
   * These agents think with the plan now: the account they signed in (null: the computer's own sign-in). With
   * `onSkip`, none when every agent was passed over.
   */
  onDone: (agentIds: string[], account: MachineAccount | null) => void;
  /**
   * One login per agent in turn (the team's Connect, ADR 0160 addendum): an agent passed over after its login didn't
   * end, with why. Given, any agent may be skipped, the last one too.
   */
  onSkip?: (agentId: string, why: string | null) => void;
  /**
   * One agent thinks with the account it signed in, the others of "All agents" maybe still to go: kept by a caller
   * that knows only what `onDone` says (the setup), so the panel shown again (another tile and back) goes on from the
   * next agent, never signing this one in twice.
   */
  onAssigned?: (agentId: string, account: MachineAccount) => void;
  /**
   * A key or a code went to the computer, or an agent is being moved onto the plan: whom the panel is for, and whose
   * computer it reads, must hold from here, though the agents it moves get an AI meanwhile.
   */
  onStart?: () => void;
  /**
   * The panel lists the person's accounts of this plan (`accounts`), or signs in another one (`other`, whose `back`
   * returns to the list), so the dialog's title asks that; null otherwise.
   */
  onStage?: (stage: PlanStage | null) => void;
}

/** Where a plan's panel is (`PlanPanelProps.onStage`). */
export interface PlanStage {
  kind: "accounts" | "other";
  back?: () => void;
}

/** Tells the dialog where the panel is while it shows, and that it left once it doesn't. */
function SayStage({ stage, onStage }: { stage: PlanStage; onStage: ((stage: PlanStage | null) => void) | undefined }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per stage; `back` only closes over the panel's setter
  useEffect(() => {
    onStage?.(stage);
    return () => onStage?.(null);
  }, [stage.kind, onStage]);
  return null;
}

/**
 * `usePlanGates` for a person who owns no agent yet: each plan's gate on the computer it would sign in on. `poll` as
 * `usePlanGates`'s, so a computer that connects lights its plans up without an event. `machineId`: that computer only
 * (the agent the sign-in is for works there).
 */
export function useGatesWithoutAgent(orgId: string, on: boolean, poll: number | false = false, machineId?: string) {
  const { org } = useOrg();
  const ai = useAiAccounts(orgId, on, poll);
  const machines = useMachines(orgId, on, poll);
  const setupQ = useComputerSetup(orgId);
  const edition = computerEdition(setupQ.data);
  const setup = setupView(setupQ.data, setupQ.dataUpdatedAt);
  const at = (choice: PlanChoice) =>
    planGateWithoutAgent({
      choice,
      edition,
      setup,
      computers: ai.data?.computers,
      machines: machines.data,
      ...(machineId ? { machineId } : {}),
      standing: org.standing,
    });
  const reading = on && (ai.isPending || machines.isPending || setupQ.isPending);
  return { at, edition, accounts: ai.data?.accounts, reading, pinned: machineId !== undefined };
}

export type GatesWithoutAgent = ReturnType<typeof useGatesWithoutAgent>;

/**
 * One more account of a plan (`AddAccountDialog`, which asks who uses it at the end): it signs in on a computer the
 * person may add accounts to, waiting and saying why as `PlanPanel` does. Always a new sign-in, even where they already
 * have an account of this plan there. OpenCode's free models need none: they come first, before its key (`onFree`).
 */
export function PlanWithoutAgent({
  choice,
  gates,
  mayAddKey,
  onKey,
  onComputer,
  onDone,
  onFree,
  actionsAt,
}: {
  choice: PlanChoice;
  gates: GatesWithoutAgent;
  /** Only an admin adds an API key: the way on from someone else's computer for them. */
  mayAddKey: boolean;
  onKey: () => void;
  /** Connect a computer, in place (`PlanPanelProps.onComputer`). */
  onComputer?: () => void;
  onDone: (account: MachineAccount) => void;
  /** OpenCode's free models, on the computer that runs them. */
  onFree: (machineId: string) => void;
  /** The dialog's footer, where the sign-in's buttons go. */
  actionsAt?: HTMLElement | null;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const machines = useMachines(org.id, gates.edition !== null);
  const [signingIn, setSigningIn] = useState(false);
  const [withKey, setWithKey] = useState(false);
  const { gate, computer } = gates.at(choice);
  const free = choice === FREE_PLAN && gate.state === "ready" && runsFreeModels(computer) ? computer : undefined;
  const cloud = gates.edition === "cloud";
  const row = machines.data?.find((m) => m.id === computer?.machineId);
  // The server's own computer has no name until its runner's first sync: said as that computer meanwhile.
  const name = cloud
    ? computerName(t, org.name, managedOf(machines.data), isPersonal(org))
    : machineTitle(row ?? { name: computer?.name ?? "" }, t("machines.host.label"));
  // The steps stay in view, their computer actions off, while the computer reconnects under a sign-in or connects
  // for the first time.
  const steps =
    gate.state === "ready" ||
    gate.state === "preparing" ||
    (gate.state === "offline" && (signingIn || hostConnecting(gate, row)));
  // Only whoever connected the computers there signs a plan in on them: a computer of their own is the way on, but not
  // for an agent that works on someone else's (`pinned`).
  const elsewhere = gate.state === "locked" && !cloud;
  const pairsOwn = elsewhere && !gates.pinned && can(org, "pair_computers");
  // Another account of a plan the browser is likely signed in to already: the provider's page would take that one.
  const kind = kindOf(choice);
  const theirs = (gates.accounts ?? []).filter(
    (a) => a.mine && a.machineId === computer?.machineId && planOfAccount(a) === choice,
  );
  return (
    <div className="arrival-main__steps">
      <GateWait
        gate={gate}
        kind={kind}
        coding={isPlanId(choice)}
        machineId={computer?.machineId}
        computer={name}
        edition={gates.edition}
        signingIn={signingIn}
        onKey={onKey}
        onComputer={onComputer}
      />
      {pairsOwn && onComputer && (
        <span className="ai-panel__act">
          <Button size="sm" variant="primary" onClick={onComputer}>
            {t("connectAi.connectMine")}
          </Button>
        </span>
      )}
      {elsewhere && mayAddKey && keyFitsPlan(kind) && (
        <span className="ai-panel__act">
          <Button size="sm" onClick={onKey}>
            {t("connectAi.wait.useKey")}
          </Button>
        </span>
      )}
      {steps && theirs.length > 0 && !isPlanId(choice) && (
        <SettingNote icon="info">
          {t("agentPage.work.brain.add.haveNote", {
            accounts: joinNames([...new Set(theirs.map((a) => accountInLine(t, a)))], t),
            brand: planLabel(t, choice),
          })}
        </SettingNote>
      )}
      {free && (
        // The same two as in an agent's own steps (`PlanSteps`): the free models, or a key.
        // biome-ignore lint/a11y/useSemanticElements: pressable cards, not a native fieldset
        <div className="grid-options grid-options--sm" role="group" aria-label={planTitle(t, choice)}>
          <OptionCard pressed={false} onClick={() => onFree(free.machineId)}>
            <span className="ac-option__text">
              <span className="ac-option__title">{t("connectAi.own.free")}</span>
            </span>
          </OptionCard>
          <OptionCard pressed={withKey} onClick={() => setWithKey(true)}>
            <span className="ac-option__text">
              <span className="ac-option__title">{t("agentPage.work.brain.add.title.opencode")}</span>
            </span>
          </OptionCard>
        </div>
      )}
      {steps && (!free || withKey) && (
        <AddAccount
          machineId={computer?.machineId ?? ""}
          kind={kind}
          computer={cloud ? t("connectAi.theComputer") : name}
          {...(isPlanId(choice) ? { provider: choice } : {})}
          fresh
          {...(actionsAt ? { actionsAt } : {})}
          ready={gate.state === "ready"}
          onAdded={onDone}
          onSigningIn={setSigningIn}
        />
      )}
    </div>
  );
}

/** A plan's steps for the agents that wait for it, or what they wait for. The dialog names the plan and whom it is for. */
export function PlanPanel(props: PlanPanelProps) {
  const { t } = useTranslation();
  const { choice, agents, all, target } = props;
  const forWhom: PlanSetAgent[] = target === ALL_AGENTS ? all : agents.filter((a) => a.id === target);
  const [agent] = forWhom;
  return (
    <Card as="section" className="ai-panel ai-panel--plan" aria-label={planTitle(t, choice)}>
      {agent ? <PlanSteps key={target} {...props} forWhom={forWhom} agent={agent} /> : <Spinner />}
    </Card>
  );
}

/** Where an agent is in a sign-in for several, one login each: done, signing in now, still to come, or it didn't end. */
export type FaceState = "done" | "now" | "next" | "failed";

/**
 * The agents of a sign-in for several, one face each in their order (ADR 0160, addendum): a check on those done, a
 * ring on the one signing in now, the ones to come dimmed, a mark on one whose login didn't end. One name at a time is
 * said in the words above it; each face carries its own for a screen reader and on hover.
 */
export function FaceStrip({ agents, stateOf }: { agents: readonly PlanAgent[]; stateOf: (a: PlanAgent) => FaceState }) {
  const { t } = useTranslation();
  const said: Record<FaceState, string> = {
    done: t("connectAi.who.state.done"),
    now: t("connectAi.who.state.now"),
    next: t("connectAi.who.state.next"),
    failed: t("connectAi.team.state.failed"),
  };
  return (
    <ul className="ai-strip" aria-label={t("connectAi.agentAria")}>
      {agents.map((a) => {
        const state = stateOf(a);
        return (
          <li key={a.id} className="ai-strip__face" data-state={state} title={a.name}>
            <AgentAvatar name={a.name} initials={a.initials} appearance={a.appearance} size="sm" />
            {(state === "done" || state === "failed") && (
              <i className="ai-strip__badge" aria-hidden="true">
                <Icon name={state === "done" ? "check" : "alert"} size={14} />
              </i>
            )}
            <span className="ac-visually-hidden">{`${a.name}: ${said[state]}`}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Whom agents that just started thinking with the person's plan answer, as one line under what they think with (ADR
 * 0160, addendum): only the person, with the way to let the team in ("Answers other people", ADR 0059 §5, with the
 * same terms behind its ⓘ and the same rule when the server keeps "only some people" with nobody picked).
 */
export function PlanAudience({
  agents,
  brain,
  plan,
  coding,
  free = false,
}: {
  agents: readonly PlanAgent[];
  brain: MachineAccountKind;
  plan?: string | null;
  coding?: ReturnType<typeof planOf>;
  /** OpenCode's free models: nobody's subscription, so no terms of one. */
  free?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const dir = useDirectory(org.id);
  // From the rows as they are now: an agent just moved onto the plan starts on its owner alone.
  const [on, setOn] = useState(() =>
    agents.every((a) => {
      const row = dir.agentById.get(a.id);
      return row?.brain?.kind === brain && answersOthers(audienceOf(row), row.ownerUserId);
    }),
  );
  const [busy, setBusy] = useState(false);
  const shown = usePlanRepliesShown(on);
  const [one] = agents;
  if (!shown || !one) return null;
  const says = planReplies(t, { on, agent: agents.length === 1 ? one.name : null, brain, plan, coding });
  const toggle = async (next: boolean) => {
    setOn(next);
    setBusy(true);
    try {
      const saved = [];
      for (const a of agents) saved.push(await api.agents.setBrain(org.id, a.id, { onlyOwner: !next }));
      for (const a of agents) void qc.invalidateQueries({ queryKey: keys.agentBrain(org.id, a.id) });
      void qc.invalidateQueries({ queryKey: keys.agents(org.id) });
      // The server keeps "Only some people" with nobody picked as it is: the line says what it saved.
      if (next && saved.every((s) => s.onlyOwner)) {
        setOn(false);
        if (agents.length === 1) toast.show(t("aiAccounts.share.pickPeople", agentGrammar(one.name)), "info");
      }
    } catch {
      setOn(!next);
      toast.show(t("agentPage.work.failed"), "error");
    } finally {
      setBusy(false);
    }
  };
  const line =
    agents.length === 1
      ? t(
          on ? "connectAi.team.audience.on" : free ? "aiAccounts.share.savedOwner" : "connectAi.team.audience.off",
          agentGrammar(one.name),
        )
      : t(on ? "connectAi.team.audience.onAll" : free ? "aiFlow.eachOwner" : "connectAi.team.audience.offAll");
  return (
    <AnswersLine
      on={on}
      line={line}
      action={t(on ? "connectAi.team.audience.unshare" : "connectAi.team.audience.share")}
      about={says.about}
      text={free ? null : says.text}
      busy={busy}
      onAction={() => void toggle(!on)}
    />
  );
}

function PlanSteps({
  choice,
  gates,
  forWhom,
  agent,
  target,
  justReady,
  login,
  use,
  actionsAt,
  onKey,
  onComputer,
  onDone,
  onSkip,
  onAssigned,
  onStart,
  onStage,
}: PlanPanelProps & {
  forWhom: PlanSetAgent[];
  /** The agent it's for, or the first of "All agents". */
  agent: PlanSetAgent;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { view, edition } = gates;
  const gate = gates.gateOf(choice);
  const machines = useMachines(org.id, edition !== null);
  const kind = kindOf(choice);
  const coding = isPlanId(choice);
  const everyone = target === ALL_AGENTS;
  // The agents it moved onto the plan (the login each thinks with), one being moved, one whose move failed.
  const [assigned, setAssigned] = useState<Record<string, MachineAccount>>({});
  // Whom it signs in for, in order: of "All agents", those that weren't on this plan before it moved them.
  const todo = everyone ? forWhom.filter((a) => !a.done || assigned[a.id]) : forWhom;
  const [saving, setSaving] = useState(0);
  const [failed, setFailed] = useState<{ agentId: string; account: MachineAccount } | null>(null);
  // One login per agent in turn: those the person skipped after their login didn't end, and why the one signing in now
  // ended without signing in (`AddAccount`'s `onEnd`), while it shows.
  const [skipped, setSkipped] = useState<string[]>([]);
  const [endWhy, setEndWhy] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  // The account picked in the list of the person's accounts of this plan, before "Usar".
  const [pickedId, setPickedId] = useState<string>();
  const rename = useRenameAccount();
  const [ownSaved, setOwnSaved] = useState(false);
  // A sign-in begun here keeps its steps while its computer is offline: they say Reconnecting, and it goes on.
  const [signingIn, setSigningIn] = useState(false);
  const dir = useDirectory(org.id);
  // Agents already on this plan that answer other people (ADR 0059 §5) keep doing so on the new sign-in; one moved onto
  // it starts on its owner alone. Whom they answer is asked once they think, at the dialog's end (`PlanAudience`).
  const [keepsOthers] = useState(() =>
    forWhom.every((a) => {
      const row = dir.agentById.get(a.id);
      return row?.brain?.kind === kind && answersOthers(audienceOf(row), row.ownerUserId);
    }),
  );
  const toEveryone = keepsOthers ? { onlyOwner: false } : {};
  // It turns ready while the person watches, or they came because it did: said in place, and again on a way back.
  const waited = gates.waited || justReady === true;
  const { markWaited } = gates;
  useEffect(() => {
    if (gate.state === "preparing") markWaited();
  }, [gate.state, markWaited]);

  const machineRow = machines.data?.find((m) => m.id === view?.computer?.machineId);
  // The server's own computer has no name until its runner's first sync: said as that computer meanwhile.
  const computer =
    edition === "cloud"
      ? computerName(t, org.name, managedOf(machines.data), isPersonal(org))
      : machineTitle(machineRow ?? { name: view?.computer?.name ?? "" }, t("machines.host.label"));
  const refresh = (agentIds: string[]) => {
    for (const key of [
      ...agentIds.map((id) => keys.agentBrain(org.id, id)),
      keys.agents(org.id),
      keys.machines(org.id),
      keys.aiAccounts(org.id),
      keys.credentials(org.id),
    ])
      void qc.invalidateQueries({ queryKey: key });
  };
  // A sign-in ended: its agent thinks with that account right away (no confirming click).
  const assign = async (agentId: string, a: MachineAccount) => {
    onStart?.();
    setFailed(null);
    setSaving((n) => n + 1);
    try {
      await api.agents.setBrain(org.id, agentId, { brain: a.kind, account: a.id, ...toEveryone });
      setAssigned((x) => ({ ...x, [agentId]: a }));
      onAssigned?.(agentId, a);
      refresh([agentId]);
    } catch {
      setFailed({ agentId, account: a });
    } finally {
      setSaving((n) => n - 1);
    }
  };
  // One account for every agent of "All agents" (one sign-in for all, or one already there), each in turn.
  const assignAll = async (a: MachineAccount) => {
    for (const x of todo) if (!assigned[x.id]) await assign(x.id, a);
  };
  const saveOwn = async () => {
    try {
      for (const a of todo) await api.agents.setBrain(org.id, a.id, { brain: kind, account: null, ...toEveryone });
      setOwnSaved(true);
      refresh(todo.map((a) => a.id));
      onDone(
        todo.map((a) => a.id),
        null,
      );
    } catch {
      toast.show(t("agentPage.work.failed"), "error");
    }
  };
  const account = Object.values(assigned)[0];
  // Every agent signed in, or skipped once at least one did: those that think now are told. A caller that hears of
  // each skip (`onSkip`) is told too when every agent was skipped, with nobody. Nobody left to sign in is done too:
  // they were all put on this plan somewhere else meanwhile.
  const already = todo.length === 0;
  const allDone =
    already ||
    (todo.every((a) => assigned[a.id] || skipped.includes(a.id)) &&
      (onSkip !== undefined || todo.some((a) => assigned[a.id])));
  const told = useRef(false);
  useEffect(() => {
    if (!allDone || told.current) return;
    told.current = true;
    onDone(
      (already ? forWhom : todo.filter((a) => assigned[a.id])).map((a) => a.id),
      account ?? null,
    );
  }, [allDone, already, todo, forWhom, account, onDone, assigned]);

  const ready = gate.state === "ready";
  // The account picked before the panel opened: used once, when the plan can run there.
  const usedPick = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the plan turns ready
  useEffect(() => {
    if (!use || !ready || usedPick.current) return;
    usedPick.current = true;
    void (everyone ? assignAll(use) : assign(agent.id, use));
  }, [use, ready]);
  const brand = planLabel(t, choice);
  const current = view?.accounts.find(
    (a) => a.id === view.account && a.kind === kind && providerFitsChoice(a.provider, choice, coding),
  );

  if (gates.failed)
    return (
      <div className="ai-panel__row">
        <SettingNote icon="alert" live>
          {t("common.loadFailed")}
        </SettingNote>
        <Button size="sm" icon="refresh" onClick={gates.retry}>
          {t("common.retry")}
        </Button>
      </div>
    );
  // Done, or every agent passed over: the dialog says so in place of the panel.
  if (allDone || ownSaved) return null;
  // The picked account is being given to each agent: nothing to choose meanwhile.
  if (use && ready && !failed) return <Spinner />;
  const retry = failed && (
    <div className="ai-panel__row">
      <SettingNote icon="alert" live>
        {t("connectAi.assignFailed", {
          label: accountInLine(t, failed.account),
          agent: forWhom.find((a) => a.id === failed.agentId)?.name ?? "",
        })}
      </SettingNote>
      <Button size="sm" icon="refresh" onClick={() => void assign(failed.agentId, failed.account)}>
        {t("common.retry")}
      </Button>
    </div>
  );
  // One agent: its sign-in gives way to the move and what came of it.
  if (!everyone && (saving > 0 || failed)) return saving > 0 ? <Spinner /> : retry;

  const wait = (
    <GateWait
      gate={gate}
      kind={kind}
      machineId={view?.computer?.machineId}
      computer={computer}
      coding={coding}
      edition={edition}
      signingIn={signingIn}
      onKey={onKey}
      onComputer={onComputer}
    />
  );

  // The steps stay in view while they wait (their computer actions off): the computer reconnecting under a sign-in, or
  // the server's own connecting for the first time; a reason alone otherwise.
  const steps =
    ready ||
    gate.state === "preparing" ||
    (gate.state === "offline" && (signingIn || hostConnecting(gate, machineRow)));
  const ownable = ready && !login && ownSignInFor(choice, view, gates.row);
  // The shared sign-in's plan, where the computer says it ("Claude Max").
  const ownPlan = planWordOf(gates.row?.own?.[kind]?.plan ?? null);
  // One sign-in there thinks for all of the person's agents (ADR 0059 §2): the accounts of this plan they already
  // have there for all of their agents come first, one click each, before another account.
  const once = signsInOnce(choice, gates.row);
  const existing =
    ready && !login
      ? groupPlans(
          (view?.accounts ?? []).filter(
            (a) =>
              a.shared === true &&
              a.mine &&
              a.status === "active" &&
              a.kind === kind &&
              providerFitsChoice(a.provider, choice, coding) &&
              (everyone || a.id !== view?.account),
          ),
        ).flatMap((g) => g.logins.slice(0, 1))
      : [];
  const choosing = ownable || existing.length > 0;
  // `existing` as the list's rows: the one with most room first, and picked until the person picks another.
  const mineRows: (HaveItem & { account: MachineAccount })[] = sortHave(
    existing.map((a) => ({
      account: a,
      id: a.id,
      title: accountTitle(t, a),
      unnamed: unnamedAccount(a),
      about: withSub(
        a,
        a.usedBy.length > 0
          ? t("agentPage.work.brain.accountAlso", { agents: namesText(t, a.usedBy, NAMES_SHOWN) })
          : null,
      ),
      whose: t("connectAi.chat.yours"),
      group: { key: "mine", label: t("connectAi.chat.mine") },
      mark: haveMark(a.provider ?? a.kind),
      usage: a.usage,
      rename: renameOf(t, a, view?.computer?.machineId, rename),
    })),
  );
  const picked = (mineRows.find((r) => r.id === pickedId) ?? mineRows[0])?.account;
  const signedOut = !everyone && current?.status === "signed_out" ? current : undefined;
  // One sign-in per agent, in turn: the agent signing in now, and the account the first one signed in as. One
  // instruction at a time: how far along, whose turn it is, and every agent's face in order; a login that didn't end
  // says so in its place, with the way to skip that agent beside "Try again": always where the caller hears of skips
  // (the team's end lists who stayed, ADR 0160 addendum), else once someone else is left or done.
  const turn = everyone && !coding && !once ? todo.find((a) => !assigned[a.id] && !skipped.includes(a.id)) : undefined;
  const sameAs = Object.values(assigned).find((a) => a.email)?.email ?? undefined;
  const turnAt = turn ? todo.findIndex((a) => a.id === turn.id) + 1 : 0;
  const maySkip =
    onSkip !== undefined ||
    todo.some((a) => assigned[a.id]) ||
    todo.filter((a) => !assigned[a.id] && !skipped.includes(a.id)).length > 1;
  const faceOf = (a: PlanAgent): FaceState =>
    assigned[a.id] || forWhom.find((x) => x.id === a.id)?.done
      ? "done"
      : skipped.includes(a.id) || (a.id === turn?.id && endWhy)
        ? "failed"
        : a.id === turn?.id
          ? "now"
          : "next";
  const turnHead = turn && (
    <div className="ai-turn">
      {/* The words change with each turn and slide in; the faces stay, so the ring moves and a check appears. */}
      <div key={`${turn.id}:${endWhy ? "end" : "on"}`} className="ai-turn__words arrival-swap" data-dir="fwd">
        <small className="ai-turn__count">{t("connectAi.team.progress", { n: turnAt, total: todo.length })}</small>
        <p className="ai-turn__title" role="status">
          {endWhy
            ? t("connectAi.team.failed", agentGrammar(turn.name))
            : t("connectAi.team.turn", { ...agentGrammar(turn.name), plan: brand })}
        </p>
        <span className="ai-turn__help">{endWhy ?? t("connectAi.team.turnHelp", { plan: brand })}</span>
      </div>
      <FaceStrip agents={forWhom} stateOf={faceOf} />
    </div>
  );
  const skip = turn && (
    <Button
      onClick={() => {
        onSkip?.(turn.id, endWhy);
        setSkipped((s) => [...s, turn.id]);
        setEndWhy(null);
      }}
    >
      {t("connectAi.team.skip", agentGrammar(turn.name))}
    </Button>
  );
  return (
    <>
      {wait}
      {/* The sign-in coming on says it to the eye; a screen reader still hears it. */}
      {ready && waited && (
        <p className="ac-visually-hidden" role="status">
          {t("connectAi.wait.ready")}
        </p>
      )}
      {steps && turnHead}
      {everyone && !coding && steps && !turn && (
        <p className="ai-panel__each">
          <span className="ac-hintline">
            <span>{t("connectAi.once")}</span>
            <InfoHint name={t("common.about", { label: t("connectAi.once") })}>{t("connectAi.onceHint")}</InfoHint>
          </span>
        </p>
      )}
      {retry}
      {choice === "gemini" && choosing && !other && existing.some(geminiPersonal) && (
        <SettingNote icon="alert">{t("connectAi.plan.gemini.warning")}</SettingNote>
      )}
      {choosing && !ownable && !other && (
        // The person's accounts of this plan on that computer, each by its email (or the name they gave it), to pick
        // one and use it from the footer; another sign-in is the list's last line.
        <>
          <SayStage stage={{ kind: "accounts" }} onStage={onStage} />
          <RadioGroup
            className="arrival-have"
            aria-label={t("connectAi.which.mine", { brand, computer })}
            value={picked?.id ?? ""}
            onValueChange={setPickedId}
          >
            <p className="arrival-opts__label">{t("connectAi.which.mine", { brand, computer })}</p>
            {mineRows.map((i) => (
              <HaveRow key={i.id} item={i} checked={i.id === picked?.id} />
            ))}
          </RadioGroup>
          <button type="button" className="arrival-have__link arrival-have__link--other" onClick={() => setOther(true)}>
            <Icon name="plus" size={16} />
            <span>{t("connectAi.which.other", { brand })}</span>
            <Icon name="chevronRight" size={16} />
          </button>
          {actionsAt &&
            picked &&
            createPortal(
              <Button variant="primary" onClick={() => void (everyone ? assignAll(picked) : assign(agent.id, picked))}>
                <span className="ai-panel__use">{t("connectAi.use", { label: accountInLine(t, picked) })}</span>
              </Button>,
              actionsAt,
            )}
        </>
      )}
      {choosing && !ownable && other && (
        <SayStage stage={{ kind: "other", back: () => setOther(false) }} onStage={onStage} />
      )}
      {ownable && (
        // Who shares the sign-in: the computer's own, which any of its pairer's agents there thinks with, an account
        // of this plan the person already has there for all of their agents, or another sign-in (ADR 0059 §2).
        // biome-ignore lint/a11y/useSemanticElements: pressable cards, not a native fieldset
        <div className="grid-options grid-options--sm" role="group" aria-label={planTitle(t, choice)}>
          <OptionCard pressed={false} onClick={() => void saveOwn()}>
            <span className="ac-option__text">
              <span className="ac-option__title">
                {kind === "opencode" ? t("connectAi.own.free") : t("connectAi.own.shared")}
              </span>
              {ownPlan && <span className="ac-option__desc">{`${brand} ${ownPlan}`}</span>}
            </span>
          </OptionCard>
          {mineRows.map((r) => (
            <OptionCard
              key={r.id}
              pressed={false}
              onClick={() => void (everyone ? assignAll(r.account) : assign(agent.id, r.account))}
            >
              <span className="ac-option__text">
                <span className="ac-option__title">{t("connectAi.use", { label: r.title })}</span>
                {r.about && <span className="ac-option__desc">{r.about}</span>}
              </span>
            </OptionCard>
          ))}
          <OptionCard pressed={other} onClick={() => setOther(true)}>
            <span className="ac-option__text">
              <span className="ac-option__title">
                {everyone ? t("connectAi.own.each") : t("connectAi.own.one", agentGrammar(agent.name))}
              </span>
            </span>
          </OptionCard>
        </div>
      )}
      {steps && (!choosing || other) && (
        <AddAccount
          key={turn?.id ?? login?.from}
          machineId={view?.computer?.machineId ?? ""}
          kind={kind}
          // The Cloud's one computer goes unnamed in the account choice: the sign-in is about the account, not where.
          computer={edition === "cloud" ? t("connectAi.theComputer") : computer}
          {...(coding
            ? { provider: choice }
            : signInProviderOf(signedOut?.provider)
              ? { provider: signInProviderOf(signedOut?.provider) }
              : {})}
          again={login ? login.again : signedOut?.id}
          fresh={existing.length > 0 && other}
          email={turn && sameAs ? sameAs : login ? login.email : signedOut?.email}
          ready={ready}
          loading={gates.catching}
          {...(turn ? { signInLabel: t("connectAi.team.signIn", { plan: brand }), quiet: true, onEnd: setEndWhy } : {})}
          {...(turn && maySkip ? { endActions: skip } : {})}
          {...(everyone && coding && !once ? { fanOut: todo.map((a) => ({ id: a.id })) } : {})}
          onSent={() => onStart?.()}
          onAdded={(a, id) => void (everyone && once ? assignAll(a) : assign(id ?? turn?.id ?? agent.id, a))}
          onUse={(a) => void (everyone && once ? assignAll(a) : assign(turn?.id ?? agent.id, a))}
          onSigningIn={setSigningIn}
          {...(actionsAt ? { actionsAt } : {})}
        />
      )}
    </>
  );
}

/**
 * Whether "Use an API key now" fits a plan's panel: the key row adds workspace API keys, and OpenCode's key is an
 * account kept on the computer for its CLI (`provider: "zen"`), which that row can't take.
 */
const keyFitsPlan = (kind: MachineAccountKind) => kind !== "opencode";

/**
 * Why a plan's panel waits or can't sign in there (`PlanGate`), with the way on: the computer's wait, a key now, a
 * computer to connect. Nothing once it's ready.
 */
function GateWait({
  gate,
  kind,
  coding,
  machineId,
  computer,
  edition,
  signingIn,
  onKey,
  onComputer,
}: {
  gate: PlanGate;
  kind: MachineAccountKind;
  coding: boolean;
  /** The computer the gate is about. */
  machineId: string | undefined;
  /** Its name, as the panel says it. */
  computer: string;
  edition: Edition | null;
  signingIn: boolean;
  onKey: () => void;
  /** Connect a computer, in place (`PlanPanelProps.onComputer`). */
  onComputer?: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const reader = useWaitReader();
  const machines = useMachines(org.id, edition !== null);
  const preparing = gate.state === "preparing" ? gate.view : null;
  const { eta, email } = useSetupWait(preparing, reader.held);
  const keyButton = keyFitsPlan(kind) ? (
    <Button size="sm" onClick={onKey}>
      {t("connectAi.wait.useKey")}
    </Button>
  ) : null;
  const useKey = keyButton && <span>{keyButton}</span>;
  const line = (lead: ReactNode, text: string) => (
    <p className="setup-line ac-iconline" role="status">
      {lead}
      <span>{text}</span>
    </p>
  );
  const hold = holdText(t, org.standing);
  const row = machines.data?.find((m) => m.id === machineId);
  // Offline or unsupported: what's going on there and what comes next (on the Cloud, by itself as events arrive).
  const why = gateLine(t, { gate, edition, kind, computer, hold, machine: row });
  let wait: ReactNode = null;
  if (gate.state === "loading") wait = <Spinner />;
  else if (gate.state === "billing") {
    wait = <PlanHold hold={gate.hold} />;
  } else if (gate.state === "preparing") {
    // The computer's wait in one well: how far it is and the time left, or why it waits, then when the step under it
    // turns on, said once (the owner's email line says it for them). A
    // hold decides when anything runs there: it speaks alone. The well's lines start on the panel's text edge, so none
    // leads with an icon. With no view of it yet the well still says what the disabled step under it waits for.
    wait = (
      <div className="ai-panel__wait">
        {hold ? (
          <p className="setup-line" role="status">
            {hold}
          </p>
        ) : (
          <>
            {preparing?.step ? (
              <SetupProgress view={preparing} />
            ) : (
              preparing && (
                <p className="setup-line" role="status">
                  {t(preparing.textKey)}
                </p>
              )
            )}
            {eta && (
              <p className="setup-eta" aria-live="polite">
                {etaLine(t, eta)}
              </p>
            )}
            <p className="setup-line">
              {t(
                email && reader.owner
                  ? "connectAi.wait.email"
                  : coding
                    ? "connectAi.wait.key"
                    : "connectAi.wait.signIn",
              )}
            </p>
            {preparing?.phase === "problem" && useKey}
          </>
        )}
      </div>
    );
  } else if (hostConnecting(gate, row) && !signingIn && !hold) {
    // The server's own computer, just added with the workspace: it connects by itself, so no key is offered yet.
    wait = line(<Spinner size={14} />, t("connectAi.wait.connecting"));
  } else if (
    why &&
    gate.state === "unsupported" &&
    gate.reason === "tool_off" &&
    row &&
    row.kind !== "managed" &&
    !hold
  ) {
    // Switched off on a computer a person connected: said as that, then its way out beside the key.
    wait = (
      <>
        <SettingNote icon="computer">{why.text}</SettingNote>
        <ToolOffWayOut machine={row} tool={brainTool(kind)}>
          {keyButton}
        </ToolOffWayOut>
      </>
    );
  } else if (
    gate.state === "unsupported" &&
    (gate.reason === "not_installed" || gate.reason === "cant_start" || gate.reason === "cli_outdated") &&
    !hold &&
    row &&
    row.kind !== "managed" &&
    (installableCli(kind) || cliCommandWayOut(t, kind, row, gate.reason, computer))
  ) {
    // A computer someone connected that hasn't the program, or has it and it won't start: install it from here, or
    // the line to run there.
    wait = <CliMissing machine={row} kind={kind} computer={computer} reason={gate.reason} useKey={keyButton} />;
  } else if (why && !(gate.state === "offline" && signingIn)) {
    // A program there that won't start, on a computer someone connected: its own words, then a look once it's fixed.
    const recheck =
      gate.state === "unsupported" &&
      gate.reason === "cant_start" &&
      !hold &&
      row?.kind !== "managed" &&
      row?.cliInstall;
    wait = (
      <>
        <SettingNote icon={why.rechecks ? "clock" : "alert"} live={why.rechecks}>
          {why.text}
        </SettingNote>
        {recheck && row ? (
          <div className="ac-acts">
            <CliCheckAgain machine={row} />
            {useKey}
          </div>
        ) : (
          !hold && useKey
        )}
      </>
    );
  } else if (gate.state === "missing") {
    // A computer connects in place, the onboarding's too; a key thinks with none meanwhile.
    wait = (
      <>
        <SettingNote icon="computer">{t("aiAccounts.connect.noComputer")}</SettingNote>
        <div className="ac-acts">
          {onComputer && (
            <Button size="sm" variant="primary" onClick={onComputer}>
              {t("aiAccounts.connect.addComputer")}
            </Button>
          )}
          {keyButton}
        </div>
      </>
    );
  } else if (gate.state === "locked") {
    const pairer = row?.pairedBy?.name.split(" ")[0];
    wait = (
      <SettingNote icon="lock">
        {gate.who === "computer"
          ? t("connectAi.accountsLocked", { name: pairer ?? "", computer })
          : t("noAi.lockedOwner")}
      </SettingNote>
    );
  }

  return wait;
}

/** The API key being added: its maker and the key. */
export interface KeyDraft {
  /** `custom`: a workspace's own endpoint (ADR 0146), which has a form of its own (`endpoint`). */
  provider: ProviderId | typeof CUSTOM_PROVIDER;
  apiKey: string;
  /** Under "Mais opções": its name (else its maker's) and, a Claude key's, the one Console workspace it is for. */
  label?: string;
  workspaceId?: string;
}

/** What saving it sends. */
export const keyInput = (draft: KeyDraft, provider: ProviderId) => ({
  provider,
  label: draft.label?.trim() || providerLabel(provider),
  apiKey: draft.apiKey.trim(),
  ...(provider === "anthropic" && draft.workspaceId?.trim() ? { workspaceId: draft.workspaceId.trim() } : {}),
});

/**
 * The API key: who charges for it, where its maker's keys are made (the maker comes from the picker's select), then the
 * key, pasted here. `onSave`: saved right here (the dialog); else the caller saves it with its own button (the setup).
 */
export function KeyPanel({
  draft,
  onDraft,
  locked,
  saved,
  savedNote,
  refused,
  saving,
  onSave,
  endpoint,
  more = false,
}: {
  draft: KeyDraft;
  onDraft: (draft: KeyDraft) => void;
  /** "Mais opções", for a key saved in the workspace: its name and its Claude Console workspace. */
  more?: boolean;
  /** The "Outro provedor" form, shown when it is chosen. */
  endpoint?: ReactNode;
  /** Only an admin adds an API key. */
  locked?: boolean;
  saved?: boolean;
  /** What the save came to, as its own line, in place of the usual one (whom it thinks for, a check that got no answer). */
  savedNote?: ReactNode;
  /** The provider refused the key on its test call: nothing was kept. */
  refused?: ReturnType<typeof keyRefusal>;
  saving?: boolean;
  onSave?: () => void;
}) {
  const { t } = useTranslation();
  const fieldId = useId();
  const [touched, setTouched] = useState(false);
  const { provider, apiKey } = draft;
  const keyOf = provider === CUSTOM_PROVIDER ? null : provider;
  const maker = keyOf ? providerOf(keyOf) : undefined;
  const hint = maker && keyStepHint(maker);
  const valid = keyOf === null || keyLooksValid(keyOf, apiKey);
  const wrong = touched && apiKey.trim().length > 0 && !valid;
  const site = maker ? new URL(`https://${maker.site}`) : null;
  const pick = (next: ProviderId) => onDraft({ ...draft, provider: next });
  return (
    <Card as="section" className="ai-panel" aria-label={t("connectAi.key.title")}>
      {locked ? (
        <SettingNote icon="lock">{t("connectAi.keyLocked")}</SettingNote>
      ) : saved ? (
        (savedNote ?? (
          <SettingNote icon="check" live>
            {t("connectAi.key.saved")}
          </SettingNote>
        ))
      ) : provider === CUSTOM_PROVIDER ? (
        <>
          <p className="small muted" style={{ margin: 0 }}>
            {t("endpoint.optionSub")}
          </p>
          {endpoint}
        </>
      ) : keyOf && maker && site ? (
        <>
          <Step
            n={1}
            side={
              <OpenPage href={site.href} primary={!apiKey}>
                {t("aiAccounts.add.openKeys", { site: site.host })}
              </OpenPage>
            }
          >
            <StepTitle
              title={t("connectAi.key.create", { provider: providerLabel(keyOf) })}
              hint={hint && t(hint, { provider: maker.label })}
            />
          </Step>
          <Step n={2}>
            <label htmlFor={fieldId}>
              <b>{t("connectAi.key.paste")}</b>
            </label>
            <span className="agp-addacct__paste">
              <Locked when={Boolean(saving)}>
                <Input
                  id={fieldId}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={maker.placeholder}
                  value={apiKey}
                  invalid={wrong}
                  onChange={(e) => onDraft({ ...draft, apiKey: e.target.value })}
                  onBlur={() => setTouched(true)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || !onSave) return;
                    e.preventDefault();
                    setTouched(true);
                    if (valid) onSave();
                  }}
                />
              </Locked>
              {onSave && apiKey.trim() && (
                <Button variant="primary" loading={saving} disabled={!valid} onClick={onSave}>
                  {t("settings.saveKey")}
                </Button>
              )}
            </span>
            {wrong && (
              <div className="ac-field__error" role="alert">
                <KeyMismatch provider={keyOf} apiKey={apiKey} onPick={pick} />
              </div>
            )}
            {refused && <KeyRefused refusal={refused} />}
          </Step>
          {more && (
            <Disclosure summary={t("common.more")}>
              <Locked when={Boolean(saving)}>
                <div className="ac-form">
                  <Field label={t("settings.keyLabel")} id={`${fieldId}-name`}>
                    <Input
                      value={draft.label ?? ""}
                      onChange={(e) => onDraft({ ...draft, label: e.target.value })}
                      placeholder={t("settings.keyLabelPlaceholder", { provider: providerLabel(keyOf) })}
                    />
                  </Field>
                  {keyOf === "anthropic" && (
                    <Field
                      label={t("onboarding.anthropicWorkspace")}
                      id={`${fieldId}-ws`}
                      hint={{
                        name: t("common.about", { label: t("onboarding.anthropicWorkspace") }),
                        text: t("onboarding.anthropicWorkspaceHelp"),
                      }}
                    >
                      <Input
                        value={draft.workspaceId ?? ""}
                        onChange={(e) => onDraft({ ...draft, workspaceId: e.target.value })}
                        placeholder={t("settings.workspaceIdPlaceholder")}
                        autoComplete="off"
                      />
                    </Field>
                  )}
                </div>
              </Locked>
            </Disclosure>
          )}
        </>
      ) : null}
    </Card>
  );
}
