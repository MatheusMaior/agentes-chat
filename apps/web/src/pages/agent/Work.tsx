import type { BrainKind, Machine } from "@agenteschat/client";
import {
  DESKTOP_TOOL_SCOPE,
  profilesApply,
  profilesOfAgent,
  useAiStatus,
  useApi,
  useBrowserProfileMutations,
  useBrowserProfiles,
  useMachines,
  useModels,
  useSetComputerTarget,
  useUpdateAgentBrowserSettings,
} from "@agenteschat/client";
import { saveLevels } from "@agenteschat/client/lib/access-levels";
import type { BrainLink } from "@agenteschat/client/lib/agent-edit";
import { ownSignInName } from "@agenteschat/client/lib/ai-accounts";
import { effortOf } from "@agenteschat/client/lib/brain-advanced";
import { computerNameOf, setupPortrait, WORKSPACE_COMPUTER_KIND } from "@agenteschat/client/lib/computer";
import { maintenanceLine, maintenanceNamed, maintenanceShort } from "@agenteschat/client/lib/computer-maintenance";
import {
  allowsInApp,
  commandInReason,
  computerKind,
  computerShape,
  computerState,
  machineReasonText,
  screensLack,
  toolOnCommand,
} from "@agenteschat/client/lib/machines";
import {
  type AiChoice,
  aiChoiceOf,
  aiStateOf,
  planLabel,
  planMark,
  planOfAccount,
} from "@agenteschat/client/lib/no-ai";
import { can as canDo } from "@agenteschat/client/lib/permissions";
import { brainModelChoice, brainModelChoices, isPlanId, planOf } from "@agenteschat/client/lib/plans";
import { apiProviderOf, isAuto } from "@agenteschat/client/lib/providers";
import { cleanSite, SITE } from "@agenteschat/client/lib/sites";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  ComputerPortrait,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Icon,
  type IconName,
  Input,
  Locked,
  LogoMark,
  OptionList,
  SettingNote,
} from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { NO_COMPUTER, useNoComputer } from "@/components/AgentComputer";
import { usePlanHold } from "@/components/ai/plan-hold";
import { SiteIcon } from "@/components/browser/SiteIcon";
import { useConnectAi } from "@/components/connect-ai-context";
import { ToolOffWayOut, useToolOneClick } from "@/components/devices/ToolOneClick";
import { CommandBlock } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { ReconnectThisMacButton, ThisMacButton, useAgentsHere, useIsThisMac, useThisMac } from "@/components/ThisMac";
import { useComputerEdition } from "@/components/WorkspaceComputer";
import { useDirectory } from "@/hooks/useDirectory";
import { ownsOrManages } from "@/lib/agent-edit";
import { inDesktopApp } from "@/lib/desktop";
import { planWord } from "@/lib/plan-usage";
import { useToast } from "@/lib/toast";
import { BrainDialog } from "./brain/BrainDialog";
import { useRefresh, useWork } from "./brain/work";
import { useAgentEdit } from "./context";
import "@/components/browser/browser.css";

/*
 * What the agent works with: where it works, who thinks and the browser, rows of the overview's How it works
 * (`HowItWorks.tsx`) that open their dialogs here. A choice brings what it depends on along and says so before; "Usar"
 * saves at once. Who thinks has a dialog of its own (`brain/`), each of its screens saving its own change.
 */

export type WorkDialog = "brain" | "computer" | "browser";

/**
 * Who thinks, in words: "Pensa com Claude" (or "Pensa com" on an API key), the model with its effort and speed, and the
 * account with its usage (or "Pela API"). With no AI it thinks with nothing, whatever it is set to (`noAi`); on a
 * billing hold an AI comes after the plan (`held`). Members read the agent list's words: its view is private.
 */
export function useBrainLine() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { agent, saved } = useAgentEdit();
  const models = useModels();
  const work = useWork();
  const aiStatus = useAiStatus(org.id);
  const noAi = aiStateOf(aiStatus.data, agent.id) === "no_ai";
  const stopped = aiStatus.data?.agents.find((a) => a.agentId === agent.id)?.signedOut?.label;
  const held = usePlanHold() !== null;
  const view = work.brain.data;
  const kind: BrainKind = view?.brain ?? agent.brain?.kind ?? "model";
  // What pays: the API key, or the plan of the account it thinks with (the agent list's until its view loads).
  const ai: AiChoice = view
    ? aiChoiceOf(view)
    : kind === "model"
      ? "key"
      : planOfAccount({ kind, provider: agent.brain?.provider ?? null });
  // The model's maker; on Automático, the maker the server says its models come from.
  const keyProvider = apiProviderOf(saved.model, models.data?.models ?? []) ?? agent.brain?.maker;
  const orgModel = isAuto(saved.model)
    ? t("brain.auto.label")
    : (models.data?.models.find((m) => m.id === saved.model)?.label ?? saved.model);
  const shownPlanModel = view ? view.effectiveModel : (agent.brain?.model ?? null);
  const plan = isPlanId(ai) ? planOf(ai) : undefined;
  const effectiveChoice = view?.effectiveModel ? brainModelChoice(kind, plan, view.effectiveModel) : null;
  const planModel = isAuto(shownPlanModel)
    ? t("brain.auto.label")
    : view
      ? (brainModelChoices(
          plan,
          view.options.find((o) => o.kind === kind)?.models ?? [],
          view.accounts.find((a) => a.id === view.account)?.provider,
        ).find((c) => c.value === effectiveChoice)?.label ?? view.effectiveModel)
      : shownPlanModel;
  // The account by its name only where its plan has more than one there (Claude's and ChatGPT's count the computer's
  // own sign-in), else the plan's name.
  const planAccounts = view?.accountsSupported ? view.accounts.filter((a) => planOfAccount(a) === ai) : [];
  const accountWord =
    ai === "key" || planAccounts.length + (isPlanId(ai) ? 0 : 1) < 2
      ? null
      : view?.account
        ? (planAccounts.find((a) => a.id === view.account)?.label ?? null)
        : ownSignInName(
            t,
            view?.ownSignIn === true && view.canUsePlans,
            computerNameOf(t, org.name, view?.computer?.name ?? "", isPersonal(org)),
            kind === "model" ? undefined : kind,
          );
  // The account by its name whatever the count, on the API what pays: the overview's Conta row while the AI choice's
  // list loads, or lists it nowhere.
  const account =
    ai === "key"
      ? t("brain.foot.api")
      : view?.account
        ? (view.accounts.find((a) => a.id === view.account)?.label ?? null)
        : ownSignInName(
            t,
            view?.ownSignIn === true && view.canUsePlans,
            computerNameOf(t, org.name, view?.computer?.name ?? "", isPersonal(org)),
            kind === "model" ? undefined : kind,
          );
  // Near or at its plan's limit: said where the account is.
  const usage =
    !view || kind === "model"
      ? null
      : view.account
        ? view.accounts.find((a) => a.id === view.account)?.usage
        : view.ownUsage[kind];
  // Automático picks the effort with the model: only a fixed model says its effort. On a key, only one chosen (none
  // leaves it to the provider).
  const level = view ? effortOf(kind, view.effort) : null;
  const effort =
    level && !isAuto(kind !== "model" ? shownPlanModel : saved.model)
      ? t("agentPage.work.cell.effort", { level: t(`agentPage.work.brain.effortsLower.${level}`) })
      : null;
  const speed = agent.brain?.speed ? t("agentPage.work.brain.speeds.fast") : null;
  const limit = ai === "key" ? null : planWord(t, i18n.language, usage);
  return {
    noAi,
    /** With no AI because its own account is signed out or on hold: that account's name. */
    stopped,
    held,
    /** "Pensa com Claude": on a plan the title names it. */
    label:
      ai === "key" ? t("agentPage.work.cell.brain") : t("agentPage.work.cell.brainWith", { plan: planLabel(t, ai) }),
    /** The maker's mark: the plan's, or on a key the model's maker. */
    mark: ai === "key" ? (keyProvider ?? undefined) : planMark(ai),
    model: ai === "key" ? orgModel : planModel,
    /** Its effort, and its speed on a plan ("esforço máximo · Rápida"). */
    more: (ai === "key" ? [effort] : [effort, speed]).filter(Boolean).join(" · ") || null,
    account,
    /** Near or at its plan's limit ("No limite até 15:00"), said beside the account; null otherwise. */
    limit,
    /** On a plan the account and its usage alone, on a key "Pela API". */
    sub: ai === "key" ? t("brain.foot.api") : [accountWord, limit].filter(Boolean).join(" · ") || null,
  };
}

/**
 * Where it works: the computer it is set to (and its row in the list), or with none what stands in its place (no
 * computer, the workspace's own on its way), read once the server says.
 */
export function useWhere() {
  const noComputer = useNoComputer();
  const work = useWork();
  const target = work.target;
  const machine = target?.kind === "machine" ? target : null;
  // Read once the server says where it works: "no computer" never shows while that loads.
  const choice = target && !machine ? noComputer.choice(true) : null;
  return {
    machine,
    machineRow: machine ? work.machines.data?.find((m) => m.id === machine.machineId) : undefined,
    choice,
    /** No computer yet where the workspace's own is on its way: it works there once it's ready. */
    waiting: choice === "workspace" ? noComputer.setup : null,
    name: machine ? machine.name : choice ? noComputer.label(choice) : null,
  };
}

/**
 * Under How it works: its computer offline (with "Reconectar" when that is this very Mac), the steps that turn the
 * browser on there, and what desktop use still lacks on it.
 */
export function WorkNotes() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent, viewer, g } = useAgentEdit();
  const edition = useComputerEdition(org.id);
  const work = useWork();
  const { machine, machineRow } = useWhere();
  const kind: BrainKind = work.brain.data?.brain ?? agent.brain?.kind ?? "model";
  const member = !ownsOrManages(viewer);
  const reason = work.browser.data?.reason;
  // Only a switch that is off has a step there: `not_reported` and `not_installed` are on, `outdated` has none.
  const steps = !member && work.browserWord === "waiting" && machine && reason === "switched_off";
  const desktopGranted = (work.scopes.data ?? []).some(
    (s) => s.connectionId === null && s.scope === DESKTOP_TOOL_SCOPE,
  );
  return (
    <>
      {machine && !machine.online && kind !== "model" && (
        <SettingNote icon="pause">
          {machineRow?.maintenance
            ? maintenanceNamed(t, machineRow.maintenance, computerNameOf(t, org.name, machine.name, isPersonal(org)))
            : edition === "cloud"
              ? t("agentPage.work.offlineCloud", {
                  ...g,
                  computer: computerNameOf(t, org.name, machine.name, isPersonal(org)),
                })
              : t("agentPage.work.offline", {
                  ...g,
                  computer: computerNameOf(t, org.name, machine.name, isPersonal(org)),
                })}
          <ThisMacReconnect machineId={machine.machineId} />
        </SettingNote>
      )}
      {steps && <BrowserSteps computer={machine.name} machineId={machine.machineId} />}
      {!member && desktopGranted && machineRow && <DesktopUseNote machine={machineRow} />}
    </>
  );
}

/**
 * The agent may use apps on its desktop, and its Linux computer says what that still lacks there (ADR 0062), its
 * desktops' packages first: the computer's own words, with the command in them to copy. Mac and Windows computers never have it.
 */
function DesktopUseNote({ machine: m }: { machine: Machine }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { g } = useAgentEdit();
  const lack = m.os === "linux" ? screensLack(m) : null;
  if (!lack?.info.reason) return null;
  const command = commandInReason(lack.info.reason);
  return (
    <div className="brw-note ac-iconline">
      <Icon name="computer" size={16} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block" }}>
          {t("desktop.use.agent", { ...g, computer: computerNameOf(t, org.name, m.name, isPersonal(org)) })}
        </span>
        <span className="small muted">{machineReasonText(t, lack.info, lack.install)}</span>
        {command && <CommandBlock command={command} />}
      </div>
    </div>
  );
}

/** In agentes for Mac, when the offline computer is this very Mac: "Reconectar" right there (ADR 0036). */
function ThisMacReconnect({ machineId }: { machineId: string }) {
  const { org } = useOrg();
  const here = useIsThisMac(org.id, machineId);
  return here ? (
    <span style={{ display: "block", marginTop: 8 }}>
      <ReconnectThisMacButton orgId={org.id} />
    </span>
  ) : null;
}

/**
 * The steps card's head: the computer on the title's first line, then Esperando with its loader, under the title from
 * its words' edge when the row has no room for both.
 */
function StepsHead({ title }: { title: string }) {
  const { t } = useTranslation();
  return (
    <div className="brw-steps__head ac-iconline">
      <Icon name="computer" size={16} />
      <span className="brw-steps__headline">
        <b>{title}</b>
        <span className="brw-steps__wait" role="status">
          <Icon name="spinner" size={14} />
          {t("agentPage.work.steps.waiting")}
        </span>
      </span>
    </div>
  );
}

/**
 * What turns the computer's browser on, there; the page notices by itself: its way out (`ToolOffWayOut`) for whoever
 * connected it, anyone else, an app too old, and this very computer. With nobody behind it, the app's three clicks
 * drawn small, or on a Linux computer, which may be a server without the app, the command. Nothing once its switch is
 * on, or on the workspace's own computer, which nobody here reaches.
 */
export function BrowserSteps({ computer, machineId }: { computer: string; machineId?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const here = useIsThisMac(org.id, machineId ?? "");
  const row = useMachines(org.id).data?.find((m) => m.id === machineId);
  const oneClick = useToolOneClick(row);
  if (row?.kind === "managed" || row?.access?.tools.browser) return null;
  if (row && (oneClick || here)) {
    return (
      <section className="brw-steps" aria-label={t("agentPage.work.steps.title", { computer })}>
        <StepsHead title={t("agentPage.work.steps.title", { computer })} />
        <ToolOffWayOut machine={row} tool="browser" />
      </section>
    );
  }
  const step = (n: number, shot: ReactNode, text: string) => (
    <div className="brw-step">
      <div className="brw-step__shot" aria-hidden="true">
        {shot}
      </div>
      <p>
        <i>{n}</i>
        {text}
      </p>
    </div>
  );
  // The app's menu item on that computer names it by its kind: "This Mac settings", "This PC settings" (ADR 0265).
  const device = row ? { device: t(`machines.thisMac.device.${computerKind(row.os)}`) } : {};
  const bar = (hit?: boolean) => (
    <div className="brw-mbar">
      <span />
      <span />
      <span className="brw-mbar__me" data-hit={hit || undefined}>
        <LogoMark size={12} />
      </span>
      <b>14:32</b>
    </div>
  );
  return (
    <section className="brw-steps" aria-label={t("agentPage.work.steps.title", { computer })}>
      <StepsHead title={t("agentPage.work.steps.title", { computer })} />
      {row && !allowsInApp(row.os) ? (
        <div className="stack-4" style={{ gap: 6 }}>
          <span className="small muted">{t("machines.access.grantTerminal")}</span>
          <CommandBlock command={toolOnCommand(row, "browser")} />
        </div>
      ) : (
        <div className="brw-steps__grid">
          {step(1, bar(true), t("agentPage.work.steps.one"))}
          {step(
            2,
            <>
              {bar()}
              <div className="brw-mmenu">
                <span>{t("agentPage.work.steps.menuOpen")}</span>
                <hr />
                <span data-hl>{t("agentPage.work.steps.menuPrefs", device)}</span>
                <span>{t("agentPage.work.steps.menuPause")}</span>
                <hr />
                <span>{t("agentPage.work.steps.menuQuit")}</span>
              </div>
            </>,
            t("agentPage.work.steps.two", device),
          )}
          {step(
            3,
            <div className="brw-mwin">
              <div className="brw-mwin__bar">{t("agentPage.work.steps.tools")}</div>
              <div className="brw-mwin__row">
                Claude Code <i data-on />
              </div>
              <div className="brw-mwin__row">
                {t("agentPage.work.steps.commands")} <i data-on />
              </div>
              <div className="brw-mwin__row" data-hl>
                {t("agentPage.work.computer.browser")} <i data-flip />
              </div>
            </div>,
            t("agentPage.work.steps.three"),
          )}
        </div>
      )}
      <p className="brw-steps__done ac-iconline">
        <Icon name="check" size={14} />
        {t("agentPage.work.steps.done")}
      </p>
    </section>
  );
}

/** The dialog that is open, if any. */
export function WorkDialogs({
  open,
  brainAt,
  onOpen,
  onClose,
}: {
  open: WorkDialog | null;
  /** The screen "Quem pensa" opens on, from a link; its first one otherwise. */
  brainAt?: BrainLink;
  onOpen: (dialog: WorkDialog) => void;
  onClose: () => void;
}) {
  // Who thinks has its own dialog, under the sky like Connect's (ADR 0032 §5, addendum 2026-11-10).
  if (open === "brain") return <BrainDialog onClose={onClose} onReopen={() => onOpen("brain")} at={brainAt} />;
  if (open === "computer") return <ComputerDialog onClose={onClose} />;
  if (open === "browser") return <BrowserDialog onClose={onClose} />;
  return null;
}

/** The computers this person may give the agent (the server checks again). */
function usePickable() {
  const { me } = useOrg();
  const { viewer } = useAgentEdit();
  const work = useWork();
  return (work.machines.data ?? []).filter(
    (m) => viewer === "admin" || m.pairedBy?.id === me.user.id || m.id === work.machineId,
  );
}

function Footer({
  note,
  disabled,
  busy,
  primary,
  onClose,
  onUse,
}: {
  note?: ReactNode;
  disabled: boolean;
  busy: boolean;
  primary: string;
  onClose: () => void;
  onUse: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DialogFooter note={note}>
      <Button onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant="primary" disabled={disabled} loading={busy} onClick={onUse}>
        {primary}
      </Button>
    </DialogFooter>
  );
}

// ── Onde trabalha ───────────────────────────────────────────────────────────

function ComputerDialog({ onClose }: { onClose: () => void }) {
  const work = useWork();
  if (!work.computer.data || !work.machines.data) return null;
  return <ComputerForm onClose={onClose} />;
}

function ComputerForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const refresh = useRefresh();
  const { agent, g } = useAgentEdit();
  const work = useWork();
  const pickable = usePickable();
  const setTarget = useSetComputerTarget(org.id);
  const connect = useConnectAi();
  const noComputer = useNoComputer();
  const listed = noComputer.pending ? pickable.filter((m) => m.kind !== "managed") : pickable;
  const none = noComputer.choice(work.machineId === NO_COMPUTER);
  // The workspace's own computer on its way stands in for no computer: what it will be (every brain, the
  // browser) and when.
  const workspace = none === "workspace" ? noComputer.setup : null;
  const [choice, setChoice] = useState(work.machineId);
  // In the desktop app, this computer not yet in the organization (where agents may work on it): connect it
  // from here and pick it (ADR 0036).
  const thisMac = useThisMac(org.id);
  const agentsHere = useAgentsHere();
  const thisMacFree = agentsHere && canDo(org, "pair_computers") && thisMac.isSuccess && !thisMac.data;
  const [busy, setBusy] = useState(false);
  const view = work.brain.data;
  const brain = view?.brain ?? "model";
  const optionsOf = (id: string) => view?.machines.find((m) => m.machineId === id)?.options ?? [];
  const has = (id: string, k: BrainKind) => optionsOf(id).some((o) => o.kind === k && o.available);
  const browserOf = (m: Machine | undefined) =>
    !m ? "none" : m.access?.tools.browser && m.browser?.available ? "ready" : m.browser ? "pending" : "none";
  const offers = (m: Machine) => {
    const list = [
      ...(has(m.id, "claude_code") ? [t("brain.card.claude_code")] : []),
      ...(has(m.id, "codex") ? [t("brain.card.codex")] : []),
      ...(has(m.id, "cursor") ? [t("brain.card.cursor")] : []),
      ...(browserOf(m) === "ready"
        ? [t("agentPage.work.computer.browser")]
        : browserOf(m) === "pending"
          ? [t("agentPage.work.computer.browserPending")]
          : []),
    ];
    return list.length ? list.join(" · ") : t("agentPage.work.computer.onlyModel");
  };
  const also = (id: string) => {
    if (id === work.machineId) return [];
    if (id === NO_COMPUTER && workspace) return [t("computerSetup.agentWaiting", g)];
    const m = pickable.find((x) => x.id === id);
    return [
      ...(brain !== "model" && !has(id, brain)
        ? [t("agentPage.work.computer.alsoBrain", { brain: t(`brain.card.${brain}`) })]
        : []),
      ...(m && !m.online
        ? [m.maintenance ? maintenanceLine(t, m.maintenance) : t("agentPage.work.computer.alsoOffline", g)]
        : []),
    ];
  };
  const status = (m: Machine) =>
    m.online
      ? t("agentPage.work.computer.online")
      : m.maintenance
        ? maintenanceShort(t, m.maintenance)
        : t("agentPage.work.computer.offline");
  const chosen = pickable.find((m) => m.id === choice);
  const use = async () => {
    setBusy(true);
    try {
      await setTarget.mutateAsync({ agentId: agent.id, machineId: choice === NO_COMPUTER ? null : choice });
      // What the new computer can't do goes back to the organization's model (said before, in the dialog).
      if (brain !== "model" && (choice === NO_COMPUTER ? !workspace : !has(choice, brain)))
        await api.agents.setBrain(org.id, agent.id, { brain: "model" });
      refresh();
      toast.show(
        chosen || workspace
          ? t("agentPage.work.saved.computer", {
              ...g,
              computer: chosen
                ? computerNameOf(t, org.name, chosen.name, isPersonal(org))
                : noComputer.label("workspace"),
            })
          : t("agentPage.work.saved.none", g),
      );
      onClose();
    } catch {
      toast.show(t("agentPage.work.failed"), "error");
      refresh();
    } finally {
      setBusy(false);
    }
  };
  const note = (id: string) =>
    also(id).length > 0 ? (
      <div className="stack-4" style={{ gap: 6 }}>
        {also(id).map((a) => (
          <SettingNote key={a} icon="alert" live>
            {a}
          </SettingNote>
        ))}
      </div>
    ) : undefined;
  const connects = (primary: boolean) =>
    thisMacFree ? (
      <ThisMacButton orgId={org.id} canPair onConnected={setChoice} />
    ) : (
      connect &&
      canDo(org, "pair_computers") && (
        <Button
          variant={primary ? "primary" : "link"}
          icon={primary ? undefined : "plus"}
          onClick={connect.pairComputer}
        >
          {t(primary ? "devices.connectComputer" : "agentPage.work.computer.connect")}
        </Button>
      )
    );
  // Nothing to choose between: the one thing to do is to connect a computer.
  if (listed.length === 0 && none === "none")
    return (
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title={t("agentPage.ficha.computer")}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          <EmptyState size="panel" icon="computer" title={noComputer.label(none)} actions={connects(true)}>
            {t("computer.target.noneText")}
          </EmptyState>
        </DialogBody>
      </Dialog>
    );
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("agentPage.ficha.computer")}
      description={t("agentPage.work.computer.sub", g)}
      closeLabel={t("common.close")}
      className="agp-wdlg"
    >
      <Locked when={busy}>
        <DialogBody>
          <OptionList
            aria-label={t("agentPage.work.computer.title", g)}
            value={choice}
            onValueChange={setChoice}
            options={[
              ...(none
                ? [
                    {
                      value: NO_COMPUTER,
                      // Portraits are as wide as their drawings: one column keeps the titles in line.
                      leading: (
                        <span className="machine-row__pic">
                          {none === "none" ? (
                            <span className="agp-wdlg__key">
                              <Icon name="dash" size={20} />
                            </span>
                          ) : (
                            <ComputerPortrait
                              kind={WORKSPACE_COMPUTER_KIND}
                              state={workspace ? setupPortrait(workspace, false) : "online"}
                            />
                          )}
                        </span>
                      ),
                      title: noComputer.label(none),
                      description: workspace ? t(workspace.textKey) : t("computer.target.noneText"),
                      children: note(NO_COMPUTER),
                    },
                  ]
                : []),
              ...listed.map((m) => ({
                value: m.id,
                leading: (
                  <span className="machine-row__pic">
                    <ComputerPortrait kind={computerShape(m)} state={computerState(m)} />
                  </span>
                ),
                title: m.name,
                description: `${status(m)} · ${offers(m)}`,
                children: note(m.id),
              })),
            ]}
          />
        </DialogBody>
      </Locked>
      <Footer
        note={connects(false)}
        disabled={choice === work.machineId}
        busy={busy}
        primary={
          chosen
            ? t("agentPage.work.computer.useMachine", {
                computer: computerNameOf(t, org.name, chosen.name, isPersonal(org)),
              })
            : workspace
              ? t("agentPage.work.computer.useMachine", { computer: noComputer.label("workspace") })
              : t("agentPage.work.use")
        }
        onClose={onClose}
        onUse={() => void use()}
      />
    </Dialog>
  );
}

// ── Navegador ───────────────────────────────────────────────────────────────

/** The agent's own browser in its profile choice (ADR 0110): any value that isn't a profile's id. */
const OWN_BROWSER = "own";

function BrowserDialog({ onClose }: { onClose: () => void }) {
  const work = useWork();
  if (!work.browser.data || !work.scopes.data || !work.computer.data || !work.machines.data) return null;
  return <BrowserForm onClose={onClose} />;
}

function BrowserForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const edition = useComputerEdition(org.id);
  const api = useApi();
  const toast = useToast();
  const refresh = useRefresh();
  const { agent, g, viewer } = useAgentEdit();
  const work = useWork();
  const pickable = usePickable();
  const setTarget = useSetComputerTarget(org.id);
  const saveSites = useUpdateAgentBrowserSettings(org.id, agent.id);
  const profileActions = useBrowserProfileMutations(org.id);
  const profiles = useBrowserProfiles(org.id);
  const dir = useDirectory(org.id);
  const mine = profilesOfAgent(profiles.data, agent.id);
  const savedProfile = work.browser.data?.profileId ?? null;
  const [profile, setProfile] = useState<string>(savedProfile ?? OWN_BROWSER);
  const profileId = profile === OWN_BROWSER ? null : profile;
  const admin = viewer === "admin";
  const domains = work.browser.data?.allowedDomains ?? [];
  const [mode, setMode] = useState<"any" | "only" | "off">(
    work.granted ? (domains.length > 0 ? "only" : "any") : "off",
  );
  const [sites, setSites] = useState(domains);
  const [typed, setTyped] = useState("");
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  // With no computer the browser needs a connected one: the first with the browser ready, else any.
  const ready = (m: Machine) => Boolean(m.access?.tools.browser && m.browser?.available);
  const moveTo =
    mode !== "off" && work.machineId === NO_COMPUTER
      ? (pickable.find((m) => ready(m) && m.online) ?? pickable.find(ready) ?? pickable[0] ?? null)
      : null;
  const add = () => {
    const site = cleanSite(typed);
    if (!site) return;
    if (!SITE.test(site)) return setBad(true);
    setTyped("");
    setBad(false);
    if (!sites.includes(site)) setSites([...sites, site]);
  };
  const on = mode !== "off";
  const sitesNow = mode === "only" ? sites : [];
  const unchanged =
    on === work.granted &&
    (!on || (JSON.stringify(sitesNow) === JSON.stringify(domains) && profileId === savedProfile));
  const noComputer = on && work.machineId === NO_COMPUTER && !moveTo;
  // Profiles only where they exist: its browser's computer is single mode, or it already has one (on such a computer).
  const browserMachineId = moveTo?.id ?? work.browser.data?.machine?.id ?? work.machineId;
  const withProfiles = mine.length > 0 || profilesApply(work.machines.data?.find((m) => m.id === browserMachineId));
  // On the Cloud the agent's browser comes with the workspace's computer: it can be turned on while that one is prepared.
  const blocked = noComputer && edition !== "cloud";
  const use = async () => {
    setBusy(true);
    try {
      if (moveTo) await setTarget.mutateAsync({ agentId: agent.id, machineId: moveTo.id });
      if (admin && on !== work.granted) {
        await saveLevels(api, org.id, agent.id, { "area:browser": on ? "write" : "none" });
      }
      if (on && JSON.stringify(sitesNow) !== JSON.stringify(domains))
        await saveSites.mutateAsync(sitesNow.length ? sitesNow : null);
      if (on && profileId !== savedProfile)
        await profileActions.setDefault.mutateAsync({ agentId: agent.id, profileId });
      refresh();
      const where = moveTo ?? pickable.find((m) => m.id === work.machineId);
      toast.show(
        !on
          ? t("agentPage.work.saved.browserOff", g)
          : on === work.granted
            ? t("agentPage.work.saved.sites")
            : where && !ready(where)
              ? t("agentPage.work.saved.browserWaiting", {
                  computer: computerNameOf(t, org.name, where.name, isPersonal(org)),
                })
              : t("agentPage.work.saved.browserOn", g),
      );
      onClose();
    } catch {
      toast.show(t("agentPage.work.failed"), "error");
      refresh();
    } finally {
      setBusy(false);
    }
  };
  const lead = (icon: IconName) => (
    <span className="agp-wdlg__key">
      <Icon name={icon} size={20} />
    </span>
  );
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("agentPage.work.browserDialog.title", g)}
      description={t("agentPage.work.browserDialog.sub")}
      closeLabel={t("common.close")}
      className="agp-wdlg"
    >
      <Locked when={busy}>
        <DialogBody>
          <div className="ac-form">
            <OptionList
              aria-label={t("agentPage.work.browserDialog.title", g)}
              layout="cards"
              value={mode}
              onValueChange={(v) => (admin || v !== "off" ? setMode(v) : undefined)}
              options={[
                {
                  value: "any",
                  leading: lead("globe"),
                  title: t("agentPage.work.browserDialog.any"),
                  description: t("agentPage.work.browserDialog.anyText"),
                  disabled: !admin && !work.granted,
                },
                {
                  value: "only",
                  leading: lead("lock"),
                  title: t("agentPage.work.browserDialog.only"),
                  description: t("agentPage.work.browserDialog.onlyText"),
                  disabled: !admin && !work.granted,
                },
                {
                  value: "off",
                  leading: lead("block"),
                  title: t("agentPage.work.browserDialog.off"),
                  description: t("agentPage.work.browserDialog.offText"),
                  disabled: !admin,
                },
              ]}
            />
            {mode === "only" && (
              <div className="brw-sites">
                {sites.map((d) => (
                  <span key={d} className="brw-site">
                    <SiteIcon host={d.replace(/^\*\./, "")} fallback={<Icon name="globe" size={14} />} />
                    {d}
                    <button
                      type="button"
                      aria-label={t("browser.agent.removeSite", { site: d })}
                      onClick={() => setSites(sites.filter((x) => x !== d))}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </span>
                ))}
                <Input
                  className="brw-sites__add"
                  value={typed}
                  placeholder={`${t("browser.agent.addSite")} · ${t("browser.agent.addSiteHint")}`}
                  aria-label={t("browser.agent.addSite")}
                  onChange={(e) => {
                    setTyped(e.target.value);
                    setBad(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      add();
                    }
                  }}
                  onBlur={add}
                />
              </div>
            )}
            {bad && <SettingNote icon="alert">{t("browser.agent.badSite")}</SettingNote>}
            {!admin && <SettingNote icon="lock">{t("agentPage.work.browserDialog.admins")}</SettingNote>}
            {moveTo && (
              <SettingNote icon="arrowRight" live>
                {t("agentPage.work.browserDialog.moves", {
                  ...g,
                  computer: computerNameOf(t, org.name, moveTo.name, isPersonal(org)),
                })}
              </SettingNote>
            )}
            {noComputer && (
              <SettingNote
                icon="alert"
                action={
                  blocked && inDesktopApp() && <ThisMacButton orgId={org.id} canPair={canDo(org, "pair_computers")} />
                }
              >
                {edition === "cloud"
                  ? t("agentPage.work.browserDialog.noComputerCloud", {
                      computer: t(modeKey(org, "computerSetup.titleInSentence"), { org: org.name }),
                    })
                  : t("agentPage.work.browserDialog.noComputer")}
              </SettingNote>
            )}
            {on && (moveTo ? !ready(moveTo) : work.browser.data?.reason === "switched_off") && (
              <BrowserSteps
                computer={moveTo?.name ?? work.browser.data?.machine?.name ?? ""}
                machineId={moveTo?.id ?? work.browser.data?.machine?.id}
              />
            )}
            {on && !withProfiles && <SettingNote icon="lock">{t("browser.agent.signedIn", g)}</SettingNote>}
            {on && withProfiles && (
              <div className="ac-field">
                <span className="ac-field__label" id="agent-browser-profile">
                  {t("browser.profiles.agentChoice", g)}
                </span>
                <OptionList
                  aria-labelledby="agent-browser-profile"
                  value={profile}
                  onValueChange={setProfile}
                  options={[
                    {
                      value: OWN_BROWSER,
                      leading: lead("person"),
                      title: t("browser.profiles.own", g),
                      description: t("browser.profiles.ownText", g),
                      ...(savedProfile === null ? { tag: t("browser.profiles.default") } : {}),
                    },
                    ...mine.map((p) => {
                      const holder = p.holder?.type === "agent" ? dir.agentById.get(p.holder.agentId)?.name : undefined;
                      return {
                        value: p.id,
                        leading: lead("globe"),
                        title: p.name,
                        description: p.holder
                          ? t("browser.profiles.inUsePerson", {
                              name:
                                holder ??
                                (p.holder.type === "person" ? dir.memberById.get(p.holder.userId)?.name : "") ??
                                "",
                            })
                          : t("browser.profiles.free"),
                        ...(savedProfile === p.id ? { tag: t("browser.profiles.default") } : {}),
                      };
                    }),
                  ]}
                />
                {!canDo(org, "manage_connectors") && (
                  <div className="row">
                    <Button
                      size="sm"
                      icon="plus"
                      loading={profileActions.request.isPending}
                      onClick={() =>
                        profileActions.request.mutate(agent.id, {
                          onSuccess: () => toast.show(t("browser.profiles.asked")),
                          onError: () => toast.show(t("browser.profiles.failed"), "error"),
                        })
                      }
                    >
                      {t("browser.profiles.askMore")}
                    </Button>
                    <span className="small muted">{t("browser.profiles.askHelp", g)}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </DialogBody>
      </Locked>
      <Footer
        disabled={unchanged || blocked}
        busy={busy}
        primary={t("agentPage.work.use")}
        onClose={onClose}
        onUse={() => void use()}
      />
    </Dialog>
  );
}
