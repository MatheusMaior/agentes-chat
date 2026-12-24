import type { Edition, Machine, MachineAccount, MachineAccountKind } from "@agenteschat/client";
import {
  keys,
  useAgentBrain,
  useAiAccounts,
  useApi,
  useCheckMachineClis,
  useCliInstall,
  useComputerSetup,
  useMachines,
} from "@agenteschat/client";
import {
  accountInLine,
  accountTitle,
  groupPlans,
  planWordOf,
  runsFreeModels,
  unnamedAccount,
  withSub,
} from "@agenteschat/client/lib/ai-accounts";
import { computerEdition, computerName, setupView } from "@agenteschat/client/lib/computer";
import { errorText, holdText } from "@agenteschat/client/lib/errors";
import { firstName, joinNames, NAMES_SHOWN, namesText } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  brainTool,
  CLI_GIT_MISSING,
  CLI_HOME_ONLY,
  cliCommandWayOut,
  cliInstallFailure,
  cliOneClick,
  GIT_FOR_WINDOWS_URL,
  installableCli,
  machineTitle,
} from "@agenteschat/client/lib/machines";
import {
  behindComputer,
  catchUp,
  type ExistingSignIn,
  FREE_PLAN,
  gateLine,
  hostConnecting,
  kindOf,
  ownSignInFor,
  type PlanChoice,
  type PlanGate,
  planGate,
  planGateWithoutAgent,
  planHoldPhoneLine,
  planLabel,
  planOfAccount,
  withHomeComputer,
} from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { geminiPersonal, isPlanId, providerFitsChoice, signInProviderOf } from "@agenteschat/client/lib/plans";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { paysHere } from "@/lib/store";
import { useOrg } from "@/providers/org";
import {
  Button,
  GroupedList,
  GroupedRow,
  Icon,
  type IconName,
  InfoHint,
  ProviderLogo,
  SkeletonList,
  Text,
  useTheme,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { SetupWait } from "../computer/SetupWait";
import { ToolOffWayOut } from "../devices/ToolOneClick";
import { CommandBlock } from "../settings/parts";
import { useMeId } from "../shared/hooks";
import { AddAccount } from "./AddAccount";
import { offersKeyNow } from "./logic";
import { Note, OpenPage, openRenameAiAccount } from "./parts";

/*
 * A plan's sign-in on the phone, the web's content and rules (ADR 0059, ADR 0061) in the app's own line: what each plan
 * can do on a computer (its gate), why its page waits, and its steps there, for one agent or for nobody in particular.
 * With no computer, "Conectar um computador", and the key stays one tap away.
 */

/**
 * What each plan can do now for one agent (`planGate`), from its brain view, its computer's row and the setup.
 * `poll`: asked again this often while a plan waits (the first run opens no socket, so nothing else keeps them
 * current there).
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
  const setupQ = useComputerSetup(orgId, true, poll);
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
          standing: org?.standing,
        });
  // A poll that fails once keeps the last view: a sign-in in progress goes on. A read that failed with nothing to show
  // ends the page's wait with Tentar de novo.
  const failed = (brain.isError && !view) || (ai.isError && !ai.data) || (setupQ.isError && !setupQ.data);
  const { refetch: setupAgain } = setupQ;
  const retry = useCallback(() => {
    for (const again of [brainAgain, accountsAgain, setupAgain]) void again();
  }, [brainAgain, accountsAgain, setupAgain]);
  return { gateOf, view, row, failed, retry, edition, catching };
}

export type PlanGates = ReturnType<typeof usePlanGates>;

/**
 * `usePlanGates` for nobody in particular: each plan's gate on the first computer that takes it, or on `machineId` only
 * (the agents the sign-in is for work there: `pinned`).
 */
export function useGatesWithoutAgent(orgId: string, machineId: string | undefined, poll: number | false = false) {
  const { org } = useOrg();
  const ai = useAiAccounts(orgId, true, poll);
  const machines = useMachines(orgId, true, poll);
  const setupQ = useComputerSetup(orgId, true, poll);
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
      standing: org?.standing,
    });
  return { at, edition, accounts: ai.data?.accounts, loading: ai.isPending, pinned: machineId !== undefined };
}

type GatesWithoutAgent = ReturnType<typeof useGatesWithoutAgent>;

/**
 * The web's `CliMissing` on the phone: Claude Code or Codex isn't on a computer someone connected, won't start there,
 * or is too old for agentes.chat (its installer brings the newest: "Update"). Whoever connected it installs it from here
 * (it runs on the computer), anyone else asks them, anyone looks again. The page's own "Use an API key now" stays under
 * it.
 */
function CliMissingCard({
  machine,
  kind,
  computer,
  reason,
}: {
  machine: Machine;
  kind: MachineAccountKind;
  computer: string;
  reason: "not_installed" | "cant_start" | "cli_outdated";
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const meId = useMeId();
  const cli = installableCli(kind) ?? "claude";
  const oneClick = cliOneClick(machine, meId, cli);
  const run = useCliInstall(orgId, machine.id, cli, oneClick?.kind === "allow");
  const check = useCheckMachineClis(orgId);
  const [checked, setChecked] = useState(false);
  const program = t(`brain.card.${kind}`);
  const words = { program, computer };
  const install = run.install;
  const running = install?.state === "running";
  const pending = run.start.isPending || run.cancel.isPending || run.ask.isPending || check.isPending;
  const said = reason === "cant_start" ? (machine.cliErrors?.[cli] ?? "") : null;
  // Only root starts it (system mode): to the agents it isn't there, so its install is the way on, not its error.
  const homeOnly = said === CLI_HOME_ONLY;
  const broken = homeOnly ? null : said;
  const gitMissing =
    (install?.state === "failed" && install.cause === "git_missing") ||
    (broken === CLI_GIT_MISSING && install?.state !== "failed");
  const fail = (err: unknown) => toast({ title: errorText(t, err), icon: "x" });
  const text = running
    ? t("connectAi.cli.installing", words)
    : gitMissing
      ? t("connectAi.cli.gitMissing", words)
      : (cliInstallFailure(t, install, words) ??
        (broken !== null
          ? broken
            ? t("connectAi.cli.cantStart", { ...words, message: broken })
            : t("brain.reasons.cant_start", words)
          : homeOnly
            ? t("brain.reasons.home_only", words)
            : reason === "cli_outdated"
              ? t("brain.reasons.cli_outdated", words)
              : checked
                ? t("connectAi.cli.checked", words)
                : oneClick?.kind === "outdated"
                  ? t("common.joinSentences", {
                      a: t("connectAi.cli.missing", words),
                      b: t("connectAi.cli.outdated", { computer }),
                    })
                  : t("connectAi.cli.missing", words)));
  const failedBefore = install?.state === "failed" || install?.state === "canceled";
  const actions = running ? (
    <Button
      size="sm"
      variant="secondary"
      label={t("common.cancel")}
      disabled={pending}
      onPress={() => run.cancel.mutate()}
    />
  ) : (
    <View style={styles.gap}>
      {gitMissing ? <OpenPage href={GIT_FOR_WINDOWS_URL} label={t("connectAi.cli.getGit")} primary /> : null}
      {oneClick?.kind === "allow" && broken === null ? (
        <Button
          size="sm"
          variant={gitMissing ? "secondary" : "primary"}
          label={
            failedBefore
              ? t("common.retry")
              : t(reason === "cli_outdated" ? "connectAi.cli.update" : "connectAi.cli.install", { program })
          }
          disabled={pending}
          loading={run.start.isPending}
          onPress={() => run.start.mutate(undefined, { onError: fail })}
        />
      ) : null}
      {oneClick?.kind === "ask" && broken === null ? (
        <Button
          size="sm"
          variant="secondary"
          label={t("machines.oneClick.ask", { name: firstName(oneClick.ownerName) })}
          disabled={pending}
          loading={run.ask.isPending}
          onPress={() =>
            run.ask.mutate(undefined, {
              onSuccess: () => toast({ title: t("connectAi.cli.asked", { name: firstName(oneClick.ownerName) }) }),
              onError: fail,
            })
          }
        />
      ) : null}
      {machine.cliInstall ? (
        <Button
          size="sm"
          variant="secondary"
          label={t("connectAi.cli.check")}
          disabled={pending || !machine.online}
          loading={check.isPending}
          onPress={() => check.mutate(machine.id, { onSuccess: () => setChecked(true), onError: fail })}
        />
      ) : null}
    </View>
  );
  // The Claude chat app is likely on a Mac or a PC, and isn't Claude Code: said once, behind the ⓘ.
  const plain =
    !running &&
    !gitMissing &&
    install?.state !== "failed" &&
    broken === null &&
    !checked &&
    reason !== "cli_outdated" &&
    oneClick?.kind !== "outdated";
  const why = plain && cli === "claude" && (machine.os === "windows" || machine.os === "darwin");
  return (
    <InfoCard icon={running ? "clock" : "laptop"} action={actions} live>
      {why ? (
        <InfoHint name={t("common.about", { label: program })} text={t("connectAi.cli.claudeApp")} variant="subhead">
          {text}
        </InfoHint>
      ) : (
        text
      )}
    </InfoCard>
  );
}

/** A CLI the apps don't install, missing on a computer someone connected: why, the line to run there, and Check again. */
function CliCommandCard({
  machine,
  kind,
  computer,
  reason,
}: {
  machine: Machine;
  kind: MachineAccountKind;
  computer: string;
  reason: "not_installed" | "cant_start" | "cli_outdated";
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const check = useCheckMachineClis(orgId);
  const [checked, setChecked] = useState(false);
  const way = cliCommandWayOut(t, kind, machine, reason, computer);
  if (!way) return null;
  const text =
    checked && reason === "not_installed"
      ? t("connectAi.cli.checked", { program: t(`brain.card.${kind}`), computer })
      : way.text;
  return (
    <View style={styles.gap}>
      <InfoCard
        icon="laptop"
        live
        action={
          machine.cliInstall ? (
            <Button
              size="sm"
              variant="secondary"
              label={t("connectAi.cli.check")}
              disabled={check.isPending || !machine.online}
              loading={check.isPending}
              onPress={() =>
                check.mutate(machine.id, {
                  onSuccess: () => setChecked(true),
                  onError: (err) => toast({ title: errorText(t, err), icon: "x" }),
                })
              }
            />
          ) : undefined
        }
      >
        {text}
      </InfoCard>
      <CommandBlock command={way.command} />
    </View>
  );
}

/** Looks for the computer's programs again, once one that wouldn't start was fixed there by hand. */
function CliCheckAgain({ machine }: { machine: Machine }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const check = useCheckMachineClis(orgId);
  return (
    <Button
      size="sm"
      variant="secondary"
      label={t("connectAi.cli.check")}
      disabled={check.isPending || !machine.online}
      loading={check.isPending}
      onPress={() => check.mutate(machine.id, { onError: (err) => toast({ title: errorText(t, err), icon: "x" }) })}
    />
  );
}

/** A line in a white card (why the steps wait), with its action. `live`: announced when it comes. */
function InfoCard({
  icon,
  children,
  action,
  live = false,
}: {
  icon: IconName;
  children: ReactNode;
  action?: ReactNode;
  live?: boolean;
}) {
  const { colors: c, shadows } = useTheme();
  return (
    <View
      style={[styles.info, { backgroundColor: c.raised, boxShadow: `${shadows.e1}, ${shadows.top}` }]}
      accessibilityLiveRegion={live ? "polite" : undefined}
    >
      <Icon name={icon} size={18} color={c.ink2} />
      <Text variant="subhead" tone="muted">
        {children}
      </Text>
      {action ?? null}
    </View>
  );
}

/**
 * A plan's sign-in for nobody in particular (who uses it is asked at its end): always a new one, on a computer the person
 * may add accounts to, waiting and saying why as `PlanSteps` does. OpenCode's free models need none: they come first,
 * before its key (`onFree`).
 */
export function PlanWithoutAgent({
  choice,
  gates,
  waited,
  onKey,
  onComputer,
  onDone,
  onFree,
}: {
  choice: PlanChoice;
  gates: GatesWithoutAgent;
  /** A plan's page of the flow waited for the computer. */
  waited: boolean;
  /** Only who manages the workspace's keys adds one: the way on where the plan can't sign in yet. */
  onKey?: () => void;
  onComputer: () => void;
  onDone: (account: MachineAccount) => void;
  /** OpenCode's free models, on the computer that runs them. */
  onFree: (machineId: string) => void;
}) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const machines = useMachines(orgId, gates.edition !== null);
  const [signingIn, setSigningIn] = useState(false);
  const [withKey, setWithKey] = useState(false);
  const { gate, computer } = gates.at(choice);
  const kind = kindOf(choice);
  const cloud = gates.edition === "cloud";
  const managed = machines.data?.find((m) => m.kind === "managed");
  const row = machines.data?.find((m) => m.id === computer?.machineId);
  // The server's own computer has no name until its runner's first sync: said as that computer meanwhile.
  const name = cloud
    ? computerName(t, org?.name ?? "", managed, isPersonal(org))
    : row
      ? machineTitle(row, t("machines.host.label"))
      : (computer?.name ?? "");
  const ready = gate.state === "ready";
  const free = ready && choice === FREE_PLAN && runsFreeModels(computer) ? computer : undefined;
  const connecting = hostConnecting(gate, row);
  // The steps stay in view, their computer actions off, while the computer reconnects under a sign-in or connects for
  // the first time.
  const steps = ready || gate.state === "preparing" || (gate.state === "offline" && (signingIn || connecting));
  // Only whoever connected the computers there signs a plan in on them: a computer of their own is the way on, but not
  // for an agent that works on someone else's (`pinned`).
  const elsewhere = gate.state === "locked" && !cloud;
  const pairsOwn = elsewhere && !gates.pinned && can(org, "pair_computers");
  // Another account of a plan the browser is likely signed in to already: the maker's page would take that one.
  const theirs = isPlanId(choice)
    ? []
    : (gates.accounts ?? []).filter(
        (a) => a.mine && a.machineId === computer?.machineId && planOfAccount(a) === choice,
      );
  return (
    <View style={styles.gap}>
      <GateWait
        gate={gate}
        kind={kind}
        coding={isPlanId(choice)}
        machineId={computer?.machineId}
        computer={name}
        edition={gates.edition}
        signingIn={signingIn}
        onComputer={onComputer}
      />
      {pairsOwn ? <Button variant="primary" wide label={t("connectAi.connectMine")} onPress={connectComputer} /> : null}
      {onKey && !signingIn && !connecting && (offersKeyNow(gate, holdText(t, org?.standing) !== null) || elsewhere) ? (
        <Button variant="ghost" wide label={t("connectAi.wait.useKey")} onPress={onKey} />
      ) : null}
      {ready && waited ? <ReadyNow /> : null}
      {steps && theirs.length > 0 ? (
        <Note icon="info" inset>
          {t("agentPage.work.brain.add.haveNote", {
            accounts: joinNames([...new Set(theirs.map((a) => accountInLine(t, a)))], t),
            brand: planLabel(t, choice),
          })}
        </Note>
      ) : null}
      {free ? (
        <GroupedList>
          <GroupedRow label={t("connectAi.own.free")} chevron onPress={() => onFree(free.machineId)} />
          <GroupedRow
            label={t("agentPage.work.brain.add.title.opencode")}
            checked={withKey}
            onPress={() => setWithKey(true)}
          />
        </GroupedList>
      ) : null}
      {steps && (!free || withKey) ? (
        <AddAccount
          machineId={computer?.machineId ?? ""}
          kind={kind}
          computer={cloud ? t("connectAi.theComputer") : name}
          {...(isPlanId(choice) ? { provider: choice } : {})}
          fresh
          local={computer?.mine}
          ready={ready}
          onAdded={onDone}
          onSigningIn={setSigningIn}
        />
      ) : null}
    </View>
  );
}

/** The computer got ready while the person watched: a card of its own, where the wait's was. */
function ReadyNow() {
  const { t } = useTranslation();
  return (
    <InfoCard icon="check" live>
      {t("connectAi.wait.ready")}
    </InfoCard>
  );
}

/**
 * A plan's sign-in for one agent on its computer: why it waits, or the accounts of that plan the person has there for all
 * of their agents and the steps of a new one. Once signed in, the agent thinks with it at once.
 */
export function PlanSteps({
  choice,
  gates,
  agentId,
  agentName,
  waited,
  listed,
  login: hint,
  onKey,
  onComputer,
  onDone,
}: {
  choice: PlanChoice;
  gates: PlanGates;
  agentId: string;
  agentName: string;
  /** A plan's page of the flow waited for the computer, this one or another. */
  waited: boolean;
  /** The page before listed the accounts they have: a new one, but the computer's own sign-in, which no list has. */
  listed: boolean;
  /** One more sign-in of the account with this email, or that login of it signed in again: never the agent's own then. */
  login?: Pick<ExistingSignIn, "again" | "email">;
  /** Only who manages the workspace's keys adds one: the way on where the plan can't sign in yet. */
  onKey?: () => void;
  onComputer: () => void;
  /** Null: the computer's own sign-in. */
  onDone: (account: MachineAccount | null) => void;
}) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { view, edition } = gates;
  const gate = gates.gateOf(choice);
  const machines = useMachines(orgId, edition !== null);
  const kind = kindOf(choice);
  const coding = isPlanId(choice);
  const [failedAccount, setFailedAccount] = useState<MachineAccount | null>(null);
  const [saving, setSaving] = useState(false);
  const [other, setOther] = useState(false);
  // A sign-in begun here keeps its steps while its computer is offline: they say Reconectando, and it goes on.
  const [signingIn, setSigningIn] = useState(false);
  const managed = machines.data?.find((m) => m.kind === "managed");
  const machineRow = machines.data?.find((m) => m.id === view?.computer?.machineId);
  // The server's own computer has no name until its runner's first sync: said as that computer meanwhile.
  const computer =
    edition === "cloud"
      ? computerName(t, org?.name ?? "", managed, isPersonal(org))
      : machineRow
        ? machineTitle(machineRow, t("machines.host.label"))
        : (view?.computer?.name ?? "");
  const refresh = () => {
    for (const key of [
      keys.agentBrain(orgId, agentId),
      keys.agents(orgId),
      keys.machines(orgId),
      keys.aiAccounts(orgId),
      keys.credentials(orgId),
    ])
      void qc.invalidateQueries({ queryKey: key });
  };
  // The sign-in ended: the agent thinks with that account right away (no confirming tap).
  const assign = async (a: MachineAccount) => {
    setSaving(true);
    setFailedAccount(null);
    try {
      qc.setQueryData(
        keys.agentBrain(orgId, agentId),
        await api.agents.setBrain(orgId, agentId, { brain: a.kind, account: a.id }),
      );
      refresh();
      onDone(a);
    } catch {
      setFailedAccount(a);
    } finally {
      setSaving(false);
    }
  };
  const saveOwn = async () => {
    try {
      qc.setQueryData(
        keys.agentBrain(orgId, agentId),
        await api.agents.setBrain(orgId, agentId, { brain: kind, account: null }),
      );
      refresh();
      onDone(null);
    } catch {
      toast({ title: t("agentPage.work.failed"), icon: "x" });
    }
  };

  if (gates.failed)
    return (
      <InfoCard
        icon="x"
        action={<Button size="sm" variant="secondary" label={t("common.retry")} onPress={gates.retry} />}
      >
        {t("common.loadFailed")}
      </InfoCard>
    );
  if (saving) return <SkeletonList rows={2} />;
  if (failedAccount) {
    return (
      <InfoCard
        icon="x"
        action={
          <Button size="sm" variant="secondary" label={t("common.retry")} onPress={() => void assign(failedAccount)} />
        }
      >
        {t("connectAi.assignFailed", { label: failedAccount.label, agent: agentName })}
      </InfoCard>
    );
  }

  const ready = gate.state === "ready";
  const hold = holdText(t, org?.standing);
  const wait = (
    <GateWait
      gate={gate}
      kind={kind}
      coding={coding}
      machineId={view?.computer?.machineId}
      computer={computer}
      edition={edition}
      signingIn={signingIn}
      onComputer={onComputer}
    />
  );

  // The steps stay in view while they wait (their computer actions off): the computer reconnecting under a sign-in, or
  // the server's own connecting for the first time; a reason alone otherwise.
  const steps =
    ready ||
    gate.state === "preparing" ||
    (gate.state === "offline" && (signingIn || hostConnecting(gate, machineRow)));
  const ownable = ready && !hint && ownSignInFor(choice, view, gates.row);
  // The shared sign-in's plan, where the computer says it ("Claude Max").
  const ownPlan = planWordOf(gates.row?.own?.[kind]?.plan ?? null);
  const current = view?.accounts.find(
    (a) => a.id === view.account && a.kind === kind && providerFitsChoice(a.provider, choice, coding),
  );
  // Signed in again: the agent's own login, unless this sign-in is another account's (`hint`).
  const signedOut = !hint && current?.status === "signed_out" ? current : undefined;
  // The login signed in again, the agent's own or the one asked for: a Gemini Enterprise one signs in as such.
  const againLogin = signedOut ?? (hint?.again ? view?.accounts.find((a) => a.id === hint.again) : undefined);
  // The accounts of this plan the person already has there for all of their agents (ADR 0059 §2): one tap each,
  // before another account.
  const existing =
    ready && !hint && !listed
      ? groupPlans(
          (view?.accounts ?? []).filter(
            (a) =>
              a.shared === true &&
              a.mine &&
              a.status === "active" &&
              a.kind === kind &&
              providerFitsChoice(a.provider, choice, coding) &&
              a.id !== view?.account,
          ),
        ).flatMap((g) => g.logins.slice(0, 1))
      : [];
  const choosing = ownable || existing.length > 0;
  return (
    <View style={styles.gap}>
      {wait}
      {onKey && offersKeyNow(gate, hold !== null) && !signingIn && !hostConnecting(gate, machineRow) ? (
        <Button variant="ghost" wide label={t("connectAi.wait.useKey")} onPress={onKey} />
      ) : null}
      {ready && waited ? <ReadyNow /> : null}
      {choice === "gemini" && choosing && !other && existing.some(geminiPersonal) ? (
        <Note icon="info" inset>
          {t("connectAi.plan.gemini.warning")}
        </Note>
      ) : null}
      {choosing ? (
        <GroupedList>
          {ownable ? (
            <GroupedRow
              label={kind === "opencode" ? t("connectAi.own.free") : t("connectAi.own.shared")}
              {...(ownPlan ? { sub: `${planLabel(t, choice)} ${ownPlan}` } : {})}
              onPress={() => void saveOwn()}
            />
          ) : null}
          {existing.map((a) => {
            // Each by its email (or the name its owner gave it), its plan and who else uses it under it; the pencil
            // opens its name.
            const sub = withSub(
              a,
              a.usedBy.length > 0
                ? t("agentPage.work.brain.accountAlso", { agents: namesText(t, a.usedBy, NAMES_SHOWN) })
                : null,
            );
            const machineId = view?.computer?.machineId;
            return (
              <GroupedRow
                key={a.id}
                leading={<ProviderLogo id={a.provider ?? a.kind} size="row" />}
                label={accountTitle(t, a)}
                labelLines={0}
                faint={unnamedAccount(a)}
                {...(sub ? { sub, subLines: 0 } : {})}
                {...(machineId && a.mine
                  ? {
                      buttons: [
                        {
                          icon: "pen" as const,
                          label: t("aiAccounts.rename.action", { label: accountInLine(t, a) }),
                          onPress: () => openRenameAiAccount(machineId, a.id),
                        },
                      ],
                    }
                  : {})}
                onPress={() => void assign(a)}
              />
            );
          })}
          <GroupedRow
            label={
              ownable
                ? t("connectAi.own.one", agentGrammar(agentName))
                : t("connectAi.which.other", { brand: planLabel(t, choice) })
            }
            checked={other}
            onPress={() => setOther(true)}
          />
        </GroupedList>
      ) : null}
      {steps && (!choosing || other) ? (
        <AddAccount
          machineId={view?.computer?.machineId ?? ""}
          kind={kind}
          // The Cloud's one computer goes unnamed in the account choice: the sign-in is about the account, not where.
          computer={edition === "cloud" ? t("connectAi.theComputer") : computer}
          {...(isPlanId(choice)
            ? { provider: choice }
            : signInProviderOf(againLogin?.provider)
              ? { provider: signInProviderOf(againLogin?.provider) }
              : {})}
          fresh={listed || (existing.length > 0 && other)}
          again={hint ? hint.again : signedOut?.id}
          email={hint ? hint.email : signedOut?.email}
          local={view?.ownSignIn}
          ready={ready}
          loading={gates.catching}
          onAdded={(a) => void assign(a)}
          onUse={(a) => void assign(a)}
          onSigningIn={setSigningIn}
        />
      ) : null}
    </View>
  );
}

/**
 * Where people connect their own computers (a self-hosted server): Connect a device's chooser, this phone's guide,
 * the desktop app on another computer or a server's one line. The Cloud's own computer has its wait (`onComputer`).
 */
const connectComputer = () => router.push("/settings/devices/connect");

/**
 * Why a plan's page waits or can't sign in there (`PlanGate`), with the way on: the computer's wait, a computer to
 * connect. Nothing once it's ready.
 */
function GateWait({
  gate,
  kind,
  coding,
  machineId,
  computer,
  edition,
  signingIn,
  onComputer,
}: {
  gate: PlanGate;
  kind: MachineAccountKind;
  coding: boolean;
  /** The computer the gate is about. */
  machineId: string | undefined;
  /** Its name, as the page says it. */
  computer: string;
  edition: Edition | null;
  signingIn: boolean;
  onComputer: () => void;
}) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const machines = useMachines(orgId, edition !== null);
  const hold = holdText(t, org?.standing);
  const row = machines.data?.find((m) => m.id === machineId);
  // Offline or unsupported: what's going on there and what comes next (on the Cloud, by itself: the page asks again).
  const why = gateLine(t, { gate, edition, kind, computer, hold, machine: row });
  let wait: ReactNode = null;
  if (gate.state === "loading") wait = <SkeletonList rows={2} />;
  else if (gate.state === "billing") {
    // A hold stops the Model Gateway for keys too, and paying happens on the web.
    wait = <InfoCard icon="pause">{planHoldPhoneLine(t, org ? paysHere(can(org, "manage_billing")) : false)}</InfoCard>;
  } else if (gate.state === "preparing") {
    const setup = gate.view;
    // A hold decides when anything runs there: it speaks alone. The wait is the app's own (its steps, the time left,
    // who hears when it's ready), for the workspace these pages connect for: the first run's too.
    wait = hold ? (
      <InfoCard icon="pause">{hold}</InfoCard>
    ) : (
      <View style={styles.gap}>
        {setup ? <SetupWait view={setup} workspace={{ orgId, name: org?.name ?? "" }} /> : null}
        <InfoCard icon="clock">{t(coding ? "connectAi.wait.key" : "connectAi.wait.signIn")}</InfoCard>
      </View>
    );
  } else if (hostConnecting(gate, row) && !signingIn && !hold) {
    // The server's own computer, just added with the workspace: it connects by itself, so no key is offered yet.
    wait = <InfoCard icon="clock">{t("connectAi.wait.connecting")}</InfoCard>;
  } else if (
    why &&
    gate.state === "unsupported" &&
    gate.reason === "tool_off" &&
    row &&
    row.kind !== "managed" &&
    !hold
  ) {
    // Switched off on a computer a person connected: said as that, with its way out.
    wait = (
      <InfoCard icon="laptop" action={<ToolOffWayOut machine={row} tool={brainTool(kind)} />}>
        {why.text}
      </InfoCard>
    );
  } else if (
    gate.state === "unsupported" &&
    (gate.reason === "not_installed" || gate.reason === "cant_start" || gate.reason === "cli_outdated") &&
    !hold &&
    installableCli(kind) &&
    row &&
    row.kind !== "managed"
  ) {
    wait = <CliMissingCard machine={row} kind={kind} computer={computer} reason={gate.reason} />;
  } else if (
    gate.state === "unsupported" &&
    (gate.reason === "not_installed" || gate.reason === "cant_start" || gate.reason === "cli_outdated") &&
    !hold &&
    row &&
    cliCommandWayOut(t, kind, row, gate.reason, computer)
  ) {
    wait = <CliCommandCard machine={row} kind={kind} computer={computer} reason={gate.reason} />;
  } else if (why && !(gate.state === "offline" && signingIn)) {
    // A program there that won't start, on a computer someone connected: its own words, then a look once it's fixed.
    const recheck =
      gate.state === "unsupported" &&
      gate.reason === "cant_start" &&
      !hold &&
      row?.kind !== "managed" &&
      row?.cliInstall;
    wait = (
      <InfoCard
        icon={why.rechecks ? "clock" : "laptop"}
        action={recheck && row ? <CliCheckAgain machine={row} /> : undefined}
      >
        {why.text}
      </InfoCard>
    );
  } else if (gate.state === "missing") {
    wait = (
      <>
        <InfoCard
          icon="laptop"
          action={
            <Button
              size="sm"
              variant="primary"
              wide
              label={t("aiAccounts.connect.addComputer")}
              onPress={edition === "cloud" ? onComputer : connectComputer}
            />
          }
        >
          {t("aiAccounts.connect.noComputer")}
        </InfoCard>
        <Note icon="lock" inset>
          {t("mobile.ai.meanwhile")}
        </Note>
      </>
    );
  } else if (gate.state === "locked") {
    const pairer = row?.pairedBy?.name.split(" ")[0];
    wait = (
      <InfoCard icon="lock">
        {gate.who === "computer"
          ? t("connectAi.accountsLocked", { name: pairer ?? "", computer })
          : t("noAi.lockedOwner")}
      </InfoCard>
    );
  }

  return wait;
}

const styles = StyleSheet.create({
  gap: { gap: SPACE[3] },
  info: { borderRadius: 14, padding: 14, gap: 10 },
});
