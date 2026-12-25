import type { Agent } from "@agenteschat/client";
import {
  browserOnlyWhy,
  controlledBy,
  isWaitingHandoff,
  useBrowserHandoffMutations,
  useDesktopPicture,
  useMachineOutages,
} from "@agenteschat/client";
import {
  asksMe,
  type ComputerSurface,
  cantShow,
  dockSubLine,
  entryLine,
  entryState,
  liveSubLine,
  surfaceOf,
} from "@agenteschat/client/lib/agent-computer";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { computerName, READY_FLASH_MS, WORKSPACE_COMPUTER_KIND } from "@agenteschat/client/lib/computer";
import {
  maintenanceDetails,
  maintenanceLine,
  maintenanceOf,
  maintenanceShort,
} from "@agenteschat/client/lib/computer-maintenance";
import { helpingDevices, withHelping } from "@agenteschat/client/lib/devices";
import { clockAt } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { computerKind, computerShape, isPaused } from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { useSeat } from "@agenteschat/client/lib/seat-context";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { Button, ComputerPortrait, cx, Dialog, gradientOf, Icon, NightGround, SkyStrip } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { type EntrySignal, QueueButton, useAgentMachineId } from "@/components/ComputerQueue";
import { useDirectory } from "@/hooks/useDirectory";
import { useNow } from "@/hooks/useNow";
import { lookOf } from "@/lib/look";
import { useSaid, useToast } from "@/lib/toast";
import { BrowserCard, CaptchaStatus, Cover, stepText, useRunCaptcha } from "../browser/BrowserCard";
import { DesktopView } from "../desktop/DesktopView";
import { useDevices } from "../devices/queries";
import { MachineToolButton, useToolOneClick } from "../devices/ToolOneClick";
import { SwitchComputerDialog } from "../MachineOutages";
import { useOrg } from "../org-context";
import { colorOf } from "../Sky";
import { SetupWait, useWaitReader } from "../WorkspaceComputer";
import { CantShowCover, ScreenNotice, Stage } from "./covers";
import { ComputerDock } from "./dock";
import { type AgentComputerView, useAgentComputer } from "./facts";
import { DialogHead, DialogHeadContext, type DialogHeadSlots, type KeptPicture } from "./head";
import { KeptRunningButton } from "./KeptRunning";
import { markFrom, morph } from "./morph";
import { type OpenComputerOptions, useOpenComputer } from "./open";
import "./computer.css";

/**
 * The agent's computer in one dialog (web): watch it live, take control, hand back, full screen, close. A
 * computer with screens shows the agent's screen, its browser a window on it; one without (a Mac) the
 * agent's page; a person helping with a browser request gets the page, never the whole screen.
 */

/** How often the screen's state is asked while the dialog shows no live screen (the screen asks its own). */
const POLL_MS = 5_000;
/** While the page shows: it has a stream of its own; the screen may come on meanwhile. */
const PAGE_POLL_MS = 30_000;

/** The line under the screen the full screen's night stays dark at: the run's steps, else what programs there see. */
const wordsUnder = (host: HTMLElement) =>
  [...host.querySelectorAll(".cmp-body > .cmp-steps-row, .cmp-body .dsk-line")]
    .reverse()
    .find((line) => line.getClientRects().length > 0);
/**
 * What the night holds, which no pixel agent passes in front of and a click on is theirs: the screen or the page and
 * its bar, a cover over them, what is said under them, a banner, the dock.
 */
const HELD_ON_NIGHT =
  ".dsk-screen, .cmp-stage__box, .brw-dim, .brw-ac__page, .brw-go, .cmp-asked, .cmp-steps, .dsk-line > *, .cmp-banner, .cmp-prep, .brw-ac__foot, .cmp-dock";
const heldOnNight = (host: HTMLElement) => [...host.querySelectorAll(HELD_ON_NIGHT)];
/**
 * "Pronto" for a moment when the computer it was waiting for gets ready, then it opens by itself. A hold also
 * ends the wait's stage, and the computer isn't ready then.
 */
function useReadyFlash(surface: ComputerSurface | null) {
  const [flashing, setFlashing] = useState(false);
  const was = useRef(surface);
  useEffect(() => {
    if (was.current === "preparing" && surface && surface !== "preparing" && surface !== "held") setFlashing(true);
    was.current = surface;
  }, [surface]);
  useEffect(() => {
    if (!flashing) return;
    const id = setTimeout(() => setFlashing(false), READY_FLASH_MS);
    return () => clearTimeout(id);
  }, [flashing]);
  return flashing;
}

/**
 * The dialog. Closing it in control of a take over hands it back at once; the agent's own request keeps its
 * 2 minutes of grace, and says so. Full screen fills the app's window, never the display (ADR 0058 §19): the screen
 * as large as the window allows, its head a dock in a band under it (`ComputerDock`), coming and going as one movement
 * (`morph`). Opened from a card's full screen (`start.from`), leaving full screen closes it back into that card and
 * keeps the control the person holds there. Esc: in control it goes to the computer, full screen or not; otherwise it
 * dismisses the screen's question first, then leaves full screen, then closes.
 */
export function ComputerDialog({
  agent,
  open,
  onClose,
  start,
}: {
  agent: Agent;
  open: boolean;
  onClose: () => void;
  start?: OpenComputerOptions;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const actions = useBrowserHandoffMutations(org.id);
  const [poll, setPoll] = useState<number | false>(POLL_MS);
  const view = useAgentComputer(agent, { poll: open ? poll : false, runs: true, wake: true });
  const surface = view.facts ? surfaceOf(view.facts) : null;
  useEffect(() => setPoll(surface === "screen" ? false : surface === "page" ? PAGE_POLL_MS : POLL_MS), [surface]);
  // The head's slots in the window, the dock's in full screen: each view says its line and actions in one of them.
  const [headSub, setHeadSub] = useState<HTMLElement | null>(null);
  const [headActs, setHeadActs] = useState<HTMLElement | null>(null);
  const [dockSub, setDockSub] = useState<HTMLElement | null>(null);
  const [dockActs, setDockActs] = useState<HTMLElement | null>(null);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const [full, setFullNow] = useState(Boolean(start?.full));
  const from = start?.from ?? null;
  const setFull = useCallback(
    (next: boolean) => {
      if (next) morph("open", () => setFullNow(true));
      // Grown out of a card: back into it, the dialog gone and the person's control where it was.
      else if (from?.isConnected)
        morph("shrink", onClose, {
          before: () => markFrom(from, "behind"),
          after: () => markFrom(from, "frame"),
          done: () => markFrom(from, null),
        });
      else morph("close", () => setFullNow(false));
    },
    [from, onClose],
  );
  const [dismissAsk, setDismissAsk] = useState<(() => void) | null>(null);
  const setAsk = useCallback((dismiss: (() => void) | null) => setDismissAsk(() => dismiss), []);
  const picture = useRef<KeptPicture | null>(null);
  // Its shared place says so wherever the dialog names whose computer it is.
  const name = useSeat(agent.id) ? t("rightHand.sharedName", { name: agent.name }) : agent.name;
  const g = agentGrammar(agent.name, name);
  const who = { name, appearance: lookOf(agent) };
  const handoff = view.facts?.handoff ?? null;
  const mine = controlledBy(handoff, me.user.id);
  const color = colorOf(agent);
  const working = Boolean(view.facts?.working);
  // An action that failed, in place of the sub-line for a moment (`useSayFailed`).
  const { said, say } = useSaid();
  const line = (setRef: (el: HTMLElement | null) => void) => (
    <>
      {said && (
        <span key={said.at} className="cmp-said ac-iconline" role="alert">
          <Icon name="alert" size={14} />
          <span>{said.text}</span>
        </span>
      )}
      <span ref={setRef} className="cmp-sub" hidden={said !== null} />
    </>
  );
  const kept = view.ready && !view.forbidden && <KeptRunningButton agentId={agent.id} />;
  const close = () => {
    onClose();
    if (!mine || !handoff) return;
    // The dialog is gone by the time the answer comes: a promise, not the mutation's own callbacks.
    if (handoff.kind === "takeover") {
      actions.done.mutateAsync(handoff.id).then(
        () => toast.show({ text: t("browser.now.handedBack", g), who }),
        () => toast.show(t("browser.live.actionFailed"), "error"),
      );
    } else toast.show({ text: t("agentComputer.closeAsk", g), who });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("agentComputer.title", g)}
      leading={
        <span className="cmp-face">
          <AgentAvatar agentId={agent.id} name={agent.name} size="sm" />
        </span>
      }
      subtitle={line(setHeadSub)}
      actions={
        <>
          {/* What the agent keeps running there (ADR 0176), whatever the stage shows. */}
          {kept}
          <span ref={setHeadActs} className="cmp-acts ac-acts" />
        </>
      }
      closeLabel={t("common.close")}
      size="full"
      className={cx("cmp-dialog", full && "is-full")}
      onEscapeKeyDown={(e) => {
        // In control Esc is the computer's: full screen has its own way out on the dock.
        if (mine) e.preventDefault();
        else if (dismissAsk) {
          e.preventDefault();
          dismissAsk();
        } else if (full) {
          e.preventDefault();
          setFull(false);
        }
      }}
    >
      {/* Full screen stands on the agent's night: its color, its team, stars (ADR 0058 §19). */}
      {full && (
        <NightGround
          color={color}
          mode={mine ? "held" : working ? "working" : "idle"}
          words={wordsUnder}
          clear={heldOnNight}
        />
      )}
      <SkyStrip className="cmp-strip" color={color} muted={mine} moving={working && !mine} />
      <ComputerStage
        agent={agent}
        view={view}
        surface={surface}
        slots={{
          sub: full ? dockSub : headSub,
          actions: full ? dockActs : headActs,
          foot: full ? foot : null,
          full,
          setFull,
          setAsk,
          say: (text) => say(text, true),
          picture,
        }}
        onLeave={close}
      />
      {full && (
        <ComputerDock
          agent={agent}
          name={name}
          mine={mine}
          line={line(setDockSub)}
          kept={kept}
          setActs={setDockActs}
          setFoot={setFoot}
          run={view.run}
          onShrink={() => setFull(false)}
          // Grown out of a card, its way out is back into it: no close beside it.
          {...(from ? {} : { onClose: close })}
        />
      )}
    </Dialog>
  );
}

/**
 * What the stage shows, by `surfaceOf`, with the banners over a live one. The head's sub-line says only what a cover or
 * a banner doesn't: the window says each thing once. Also the Code page's Screen tab (ADR 0215), with its own slots.
 */
export function ComputerStage({
  agent,
  view,
  surface,
  slots,
  onLeave,
}: {
  agent: Agent;
  view: AgentComputerView;
  surface: ComputerSurface | null;
  slots: Omit<DialogHeadSlots, "watching" | "last">;
  /** Going to the agent's page from here closes the dialog. */
  onLeave: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const actions = useBrowserHandoffMutations(org.id);
  const navigate = useNavigate();
  const outages = useMachineOutages(org.id, managesAgent(agent));
  const [switching, setSwitching] = useState(false);
  // The screen's own held cover says it all: no pause line over it.
  const [screenHeld, setScreenHeld] = useState(false);
  const f = view.facts;
  const g = agentGrammar(agent.name);
  const color = colorOf(agent);
  const waitingFor = f?.handoff && isWaitingHandoff(f.handoff) ? f.handoff : null;
  const now = useNow(waitingFor ? 15_000 : false);
  const flashing = useReadyFlash(surface);
  // The agent's automatic verification: the page's card says it, the screen's line does here.
  const captcha = useRunCaptcha({ agentId: agent.id });
  const reader = useWaitReader();
  const machine = view.machine;
  const oneClick = useToolOneClick(machine);
  const browserOneClick = Boolean(machine && oneClick && oneClick.kind !== "outdated");
  const computer = computerName(t, org.name, machine, isPersonal(org));
  // Away, the computers that help take its new work (ADR 0233): said under the cover. Never the right hand's.
  const devices = useDevices(org.id).data;
  const helping = isRightHand(agent) ? [] : helpingDevices(devices, agent.ownerUserId, machine?.id ?? null);
  // Its owner: the person, or whoever holds the role that answers for it (ADR 0085, addendum of 2026-11-21).
  const owns = ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id));
  const manages = managesAgent(agent) || owns;
  // Whose role gives no browser here gets Fechar, never "Assumir o navegador" (ADR 0085 §12).
  const mayBrowser = can(org, owns ? "own_browsers" : "control_browsers");
  const person = (id: string | null) => (id ? dir.memberById.get(id)?.name : undefined) ?? t("channel.unknownPerson");
  const paused = f?.edition === "selfhost" && machine && isPaused(machine, now) ? machine.paused : null;
  const waiting = waitingFor && isWaitingHandoff(waitingFor, now) ? waitingFor : null;
  const mine = controlledBy(f?.handoff, me.user.id);
  // In full screen the dock's words after the name: who else holds the computer, or nothing (ADR 0058 §19).
  const watching = slots.full
    ? dockSubLine(t, f, { person })
    : f
      ? liveSubLine(t, f, { name: agent.name, person, nowMs: now })
      : t("agentComputer.sub.watching");
  // A picture kept for a view that doesn't come (a cover took the stage) is for none that comes later.
  const kept = slots.picture;
  useLayoutEffect(() => {
    if (surface !== "screen" && surface !== "page") kept.current = null;
  }, [surface, kept]);
  const picture = useDesktopPicture(org.id, agent.id, { enabled: view.ready && !view.forbidden, once: true });
  const others = f?.handoff?.status === "active" && !mine;
  const last = picture && !others && !view.forbidden ? `data:image/jpeg;base64,${picture.data}` : null;
  const head: DialogHeadSlots = { ...slots, watching, last };
  const refused = (err: unknown) =>
    slots.say((err as { status?: number }).status === 409 ? t("browser.card.busy") : t("browser.card.openFailed"));
  const help = () => waiting && actions.takeControl.mutate(waiting.id, { onError: refused });
  const takeBrowser = () => actions.takeover.mutate(agent.id, { onError: refused });
  const retry = () => void view.desktopQ.refetch();
  const canTakeOver = !f?.held && !paused && !waiting;
  const goTo = (search: { tab: "access" } | { tab: "settings"; sec: "computer" }) => {
    onLeave();
    void navigate({ to: "/org/$orgId/agents/$agentId", params: { orgId: org.id, agentId: agent.id }, search });
  };
  const openTools = () => goTo({ tab: "access" });
  // The right hand's computer is the workspace's own, never chosen (the server refuses it).
  const chooses = manages && !isRightHand(agent);
  const choose = () => goTo({ tab: "settings", sec: "computer" });

  // Under a cover the screen opens from by itself, the screen's line, its words already there (where its internet goes
  // out): the screen opens where its cover was, and the row under it is never an empty band. The covers that stay
  // until someone acts take its room.
  const notice = <ScreenNotice name={agent.name} machine={machine} />;
  let body: ReactNode;
  let steps: ReactNode = null;
  if (!f || !view.ready) {
    body = (
      <>
        <DialogHead sub="" />
        <Stage>
          <Cover color={color} sky spinner text={t("agentComputer.state.opening", g)} />
        </Stage>
        {notice}
      </>
    );
  } else if (view.forbidden) {
    body = (
      <>
        <DialogHead sub="" />
        <Stage>
          <Cover
            color={color}
            icon="lock"
            text={t(can(org, "own_browsers") ? "agentComputer.state.forbidden" : "agentComputer.state.noRole")}
          />
        </Stage>
      </>
    );
  } else if (flashing) {
    body = (
      <>
        <DialogHead sub="" />
        <Stage>
          <Cover color={color} sky icon="check" text={t("agentComputer.state.ready")} />
        </Stage>
        {notice}
      </>
    );
  } else if (surface === "held") {
    body = (
      <>
        <DialogHead sub="" />
        <Stage>
          <Cover
            color={color}
            icon="pause"
            text={t("agentComputer.state.held", g)}
            help={t("agentComputer.state.heldHelp")}
          />
        </Stage>
        {notice}
      </>
    );
  } else if (surface === "preparing" && f.setup) {
    // The head names it and says where it is; the card says only the rest.
    body = (
      <>
        <DialogHead sub={t(f.setup.chipKey)} />
        <div className="cmp-prep">
          <ComputerPortrait kind={WORKSPACE_COMPUTER_KIND} state="paused" size={96} />
          <SetupWait view={f.setup} reader={reader} said />
        </div>
      </>
    );
  } else if (surface === "screen" || surface === "page") {
    body = (
      <>
        {f.held ? (
          !(surface === "screen" && screenHeld) && (
            <Banner tone="pause" text={t("agentComputer.state.held", g)} help={t("agentComputer.state.heldHelp")} />
          )
        ) : paused ? (
          <Banner
            tone="pause"
            text={
              paused.until
                ? t("agentComputer.state.paused", { computer, time: clockAt(i18n.language, paused.until) })
                : t("agentComputer.state.pausedPlain", { computer })
            }
            help={t("machines.pausedHint")}
          />
        ) : (
          waiting && (
            <Banner
              tone="warn"
              text={
                asksMe(waiting, me.user.id)
                  ? t("agentComputer.ask.banner", {
                      ...g,
                      ask: waiting.instructions,
                    })
                  : t("agentComputer.ask.bannerOther", {
                      ...g,
                      person: person(waiting.requestedForUserId),
                      ask: waiting.instructions,
                    })
              }
              action={
                (asksMe(waiting, me.user.id) || manages) && (
                  <Button size="sm" variant="primary" loading={actions.takeControl.isPending} onClick={help}>
                    {t("agentComputer.help")}
                  </Button>
                )
              }
            />
          )
        )}
        {surface === "screen" ? (
          <DesktopView
            agentId={agent.id}
            name={agent.name}
            computer={computer}
            edition={f.edition}
            machine={machine}
            canTakeOver={canTakeOver}
            working={Boolean(f.working) && !mine}
            onHeld={setScreenHeld}
            {...(manages && mayBrowser && f.browser && !view.desktop?.canControl ? { onTakeBrowser: takeBrowser } : {})}
          />
        ) : (
          <>
            {((mine && view.desktop?.available && !view.desktop.canControl) ||
              view.desktop?.reason === "browser_only") && (
              // A computer with a screen whose browser alone this person drives: the page, labeled, not the screen.
              <Banner tone="info" text={t("desktop.browserOnly.title")} help={t(browserOnlyWhy(view.desktop), g)} />
            )}
            <BrowserCard
              agentId={agent.id}
              name={agent.name}
              handoff={f.handoff}
              surface
              canTakeOver={canTakeOver}
              opens={!f.held && !paused}
              working={f.working}
            />
          </>
        )}
      </>
    );
    steps =
      surface === "screen" && captcha ? (
        <div className="cmp-steps">
          <CaptchaStatus captcha={captcha} color={color} />
        </div>
      ) : (
        f.working &&
        !mine &&
        view.steps.length > 0 && (
          <ol className="cmp-steps" aria-label={t("browser.watch.title")}>
            {view.steps.slice(-3).map((s) => (
              <li key={s.id}>{stepText(t, s, s.screen)}</li>
            ))}
          </ol>
        )
      );
  } else if (machine && !machine.online && !machine.standby) {
    const since = machine.lastSeenAt ? clockAt(i18n.language, machine.lastSeenAt) : null;
    const outage = outages.data?.outages.find((o) => o.machineId === machine.id);
    const away = maintenanceOf(machine);
    body = away?.away ? (
      <>
        <DialogHead sub={maintenanceShort(t, away)} />
        <Stage>
          <Cover
            color={color}
            art={<ComputerPortrait kind={WORKSPACE_COMPUTER_KIND} state="paused" size={96} />}
            text={maintenanceLine(t, away)}
            help={maintenanceDetails(t, away)[0]}
          />
        </Stage>
        {notice}
      </>
    ) : f.edition === "cloud" ? (
      <>
        <DialogHead sub={t("agentComputer.sub.notAnswering")} />
        <Stage>
          <Cover
            color={color}
            art={<ComputerPortrait kind={WORKSPACE_COMPUTER_KIND} state="offline" size={96} />}
            text={t("agentComputer.state.notAnsweringHelp")}
            help={withHelping(t, t("desktop.state.retrying"), helping)}
          />
        </Stage>
        {notice}
      </>
    ) : (
      <>
        <DialogHead sub={since ? t("agentComputer.sub.offline", { time: since }) : t("machines.offline")} />
        <Stage>
          <Cover
            color={color}
            art={<ComputerPortrait kind={computerShape(machine)} state="offline" size={96} />}
            text={t("agentComputer.state.offline", { computer })}
            // The head already says since when.
            help={withHelping(t, t("agentComputer.state.offlineHelpPlain", g), helping)}
            action={
              manages &&
              outage &&
              outages.data && (
                <Button size="sm" onClick={() => setSwitching(true)}>
                  {t("outage.switch")}
                </Button>
              )
            }
          />
        </Stage>
        {notice}
        {switching && outage && outages.data && (
          <SwitchComputerDialog open onOpenChange={setSwitching} outage={outage} data={outages.data} />
        )}
      </>
    );
  } else if ((!machine && f.edition === "cloud") || machine?.standby) {
    // The workspace's computer is ready and this agent gets it at its first hello, or it wakes: a moment more.
    body = (
      <>
        <DialogHead sub="" />
        <Stage>
          <Cover color={color} sky spinner text={t("agentComputer.state.opening", g)} />
        </Stage>
        {notice}
      </>
    );
  } else if (!machine) {
    body = (
      <>
        <DialogHead sub={t("agentComputer.status.noComputer")} />
        <Stage>
          <Cover
            color={color}
            {...(chooses
              ? {
                  action: (
                    <Button size="sm" icon="computer" onClick={choose}>
                      {t("agentComputer.choose")}
                    </Button>
                  ),
                }
              : { icon: "computer", text: t("agentComputer.state.noComputer", g) })}
          />
        </Stage>
      </>
    );
  } else if (view.desktop?.reason === "no_desktop" && !f.browserGranted) {
    body = (
      <>
        <DialogHead sub="" />
        <Stage>
          <Cover
            color={color}
            icon="dash"
            text={t("agentComputer.state.noScreen", g)}
            action={
              manages && (
                <Button size="sm" onClick={openTools}>
                  {t("agentComputer.openAccess")}
                </Button>
              )
            }
          />
        </Stage>
      </>
    );
  } else if (computerKind(machine.os) === "mac" && view.browserSettings?.reason === "switched_off") {
    // A Mac shows no screen, only the agent's page: what's missing is its browser, which only the Mac turns on.
    body = (
      <>
        <DialogHead sub="" />
        <Stage>
          <Cover
            color={color}
            icon="globe"
            text={t("agentComputer.state.browserOff", { ...g, computer })}
            help={
              browserOneClick ? undefined : t("browser.machine.offHelp", { device: t("machines.thisMac.device.mac") })
            }
            action={browserOneClick && machine ? <MachineToolButton machine={machine} tool="browser" /> : undefined}
          />
        </Stage>
      </>
    );
  } else {
    body = (
      <>
        <DialogHead sub="" />
        <Stage>
          <CantShowCover
            edition={f.edition}
            machine={machine}
            computer={computer}
            name={agent.name}
            reason={view.desktop?.reason ?? null}
            detail={view.desktop?.detail ?? null}
            cause={cantShow(f)}
            color={color}
            onRetry={retry}
          />
        </Stage>
      </>
    );
  }
  return (
    <DialogHeadContext.Provider value={head}>
      <div className="cmp-body">
        {body}
        {/* Under whatever holds the screen's place, kept empty too, so nothing moves when a line comes. */}
        <div className="cmp-steps-row">{steps}</div>
      </div>
    </DialogHeadContext.Provider>
  );
}

/** A line over the live stage: the agent held, its computer paused, or a request waiting for someone. */
function Banner({
  tone,
  text,
  help,
  action,
}: {
  tone: "pause" | "warn" | "info";
  text: string;
  help?: string;
  action?: ReactNode;
}) {
  return (
    <div className="cmp-banner" data-tone={tone} role="status">
      <span className="cmp-banner__t">
        <b>{text}</b>
        {help && <span>{help}</span>}
      </span>
      {action}
    </div>
  );
}

/**
 * The computer in the agent's DM header: while turns wait for its computer, "Computador · 4 aguardando" opening the
 * line (with a way on to the computer for whoever may watch it), else, for whoever may watch it, the computer's icon
 * opening the same dialog in place, with a dot while the agent needs someone (amber) or works on it (its color).
 * `queueOnly`: just that line. `opener`: just that line too, and how the computer opens for a phone header's ⋯.
 */
export function ComputerButton({
  agent,
  queueOnly,
  opener,
}: {
  agent: Agent;
  queueOnly?: boolean;
  opener?: RefObject<(() => void) | null> | undefined;
}) {
  const view = useAgentComputer(agent);
  const openComputer = useOpenComputer();
  const signal = useEntrySignal(agent, view);
  const watch = view.ready && !view.forbidden && view.facts;
  if (opener) opener.current = watch ? () => openComputer(agent.id) : null;
  return (
    <QueueButton
      machineId={useAgentMachineId(agent.id)}
      signal={watch ? signal : undefined}
      idle={watch && !queueOnly && !opener ? <WatchButton agent={agent} signal={signal} /> : null}
      onOpenComputer={watch ? () => openComputer(agent.id) : undefined}
    />
  );
}

/** What the DM header's computer button signals: its dot's state and the line a screen reader hears with it. */
function useEntrySignal(agent: Agent, view: AgentComputerView): EntrySignal {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const f = view.facts;
  if (!f) return {};
  const entry = entryState(f);
  const state =
    entry.kind === "needsYou" || entry.kind === "needsOther"
      ? "waiting"
      : entry.kind === "working" || entry.kind === "you" || entry.kind === "other"
        ? "live"
        : undefined;
  if (!state) return {};
  return {
    state,
    style: state === "live" ? ({ "--dot": gradientOf(colorOf(agent))[0] } as CSSProperties) : undefined,
    line: entryLine(t, entry, {
      edition: f.edition,
      locale: i18n.language,
      computer: computerName(t, org.name, view.machine, isPersonal(org)),
      lastSeenAt: null,
      person: (id) => dir.memberById.get(id)?.name ?? t("channel.unknownPerson"),
      step: null,
      emailPromised: false,
    }),
  };
}

function WatchButton({ agent, signal }: { agent: Agent; signal: EntrySignal }) {
  const { t } = useTranslation();
  const openComputer = useOpenComputer();
  return (
    <Button
      variant="ghost"
      iconOnly
      icon="computer"
      className="channel__icon dm-computer"
      aria-label={t("agentComputer.button")}
      // Its state for screen readers off the keys' focus too; the kit's tip says name and state on hover and focus.
      aria-description={signal.line}
      title={signal.line ? `${t("agentComputer.button")}\n${signal.line}` : undefined}
      data-state={signal.state}
      style={signal.style}
      onClick={() => openComputer(agent.id)}
    />
  );
}

export { ComputerDialogProvider } from "./provider";
