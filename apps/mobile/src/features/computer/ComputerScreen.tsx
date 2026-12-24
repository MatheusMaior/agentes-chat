import {
  type BrowserHandoff,
  browserOnlyWhy,
  controlledBy,
  handoffScreen,
  screenSteps,
  useBrowserHandoffActions,
  useDesktopPicture,
} from "@agenteschat/client";
import { cantShow, cantShowLine, liveSubLine } from "@agenteschat/client/lib/agent-computer";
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
import { computerShape, isPaused } from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { useSeat } from "@agenteschat/client/lib/seat-context";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { Stack, useNavigation } from "expo-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ComputerPortrait } from "@/computer/ComputerPortrait";
import { useOrg } from "@/providers/org";
import { type IconName, LineIcon, Text, useToast } from "@/ui";
import { openAgentView } from "../agents/AgentProfileScreen";
import { BrowserCard } from "../browser/BrowserCard";
import { HeaderPill, LEAD_AURA, LEAD_RADIUS } from "../chat/HeaderPill";
import { useDevices } from "../devices/queries";
import { openSwitchComputer } from "../outages/OutageNotice";
import { useMachineOutages } from "../outages/queries";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useMeId, useNow } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { ownsIn } from "../shared/owner";
import { PushedHeader } from "../shared/parts";
import { SheetHostProvider } from "../shared/SheetHost";
import { AgentScreen } from "./AgentScreen";
import { Cover, LastPictureContext } from "./Cover";
import { DockText } from "./EdgeDock";
import { useKeptRunningAction } from "./KeptRunning";
import { LiveTrail } from "./LiveTrail";
import { offersSwitch, type PhoneStage, phoneStage, setupSub } from "./logic";
import { SetupWait } from "./SetupWait";
import { useAgentComputer, useAgentRun } from "./useAgentComputer";
import { usePickComputer } from "./usePickComputer";

/** How often the screen's state is asked while no page shows; the page has a stream of its own. */
const POLL_MS = 5_000;
const PAGE_POLL_MS = 30_000;
/** The screen's bar as pushed: shown, the edge swipe going back. */
const BAR_SHOWN = { headerShown: true, gestureEnabled: true };

/**
 * An agent's computer on the phone (`/computer/<agentId>`, pushed with the opaque bar): the bar's back, the
 * conversation's pill with "Computador da Ada" and the sub-line, what it keeps running as a bar button; then the web
 * dialog's states in its words. The stage is the agent's screen where its computer serves one (`AgentScreen`), and
 * otherwise its page live (the browser card: watch, take control, tap to click, type, the keys). Leaving in control of
 * a take over (back, the edge swipe or Android's back) hands it back at once; the agent's own request keeps its 2
 * minutes. `callId`: opened from that call, whose people see what this person does in control (ADR 0298). Its sheets are its own (`SheetHostProvider`); pickers and toasts are the app's, which present over it.
 */
export function ComputerScreen({ agentId, callId }: { agentId: string; callId?: string }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  // What leaving says shows on the screen it goes back to.
  const toast = useToast();
  const actions = useBrowserHandoffActions(useOrg().orgId);
  const leave = (held: BrowserHandoff | null) => {
    if (!held) return;
    const agent = dir.agentById.get(agentId);
    const g = agentGrammar(agent?.name ?? "");
    // The toast names the agent: its face leads it.
    const face = agentLook(agent);
    if (held.kind === "takeover") {
      actions.done(held.id).then(
        () => toast({ title: t("browser.now.handedBack", g), agent: face }),
        () => toast({ title: t("mobile.app.failed"), icon: "x" }),
      );
    } else toast({ title: t("agentComputer.closeAsk", g), agent: face });
  };
  return (
    <SheetHostProvider>
      <ComputerView agentId={agentId} callId={callId} onLeave={leave} />
    </SheetHostProvider>
  );
}

/**
 * "Pronto" for a moment when the computer it was waiting for gets ready, then the stage opens by itself. A hold
 * also ends the wait's stage, and the computer isn't ready then.
 */
function useReadyFlash(stage: PhoneStage | null) {
  const [flashing, setFlashing] = useState(false);
  const was = useRef(stage);
  useEffect(() => {
    if (was.current === "preparing" && stage && stage !== "preparing" && stage !== "held") setFlashing(true);
    was.current = stage;
  }, [stage]);
  useEffect(() => {
    if (!flashing) return;
    const id = setTimeout(() => setFlashing(false), READY_FLASH_MS);
    return () => clearTimeout(id);
  }, [flashing]);
  return flashing;
}

function ComputerView({
  agentId,
  callId,
  onLeave,
}: {
  agentId: string;
  callId?: string;
  onLeave: (held: BrowserHandoff | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const meId = useMeId();
  const { org } = useOrg();
  const dir = useDirectory();
  const navigation = useNavigation();
  // Whether the page shows now: "Live" only then.
  const [pageLive, setPageLive] = useState(false);
  const [poll, setPoll] = useState<number | false>(POLL_MS);
  const view = useAgentComputer(agentId, poll, true);
  const run = useAgentRun(agentId);
  const f = view.facts;
  const stage = f ? phoneStage(f) : null;
  useEffect(() => setPoll(stage === "page" ? PAGE_POLL_MS : POLL_MS), [stage]);
  const flashing = useReadyFlash(stage);
  const outages = useMachineOutages();
  const now = useNow(15_000);
  const agent = dir.agentById.get(agentId);
  // Its shared place says so wherever the screen names whose computer it is.
  const seat = useSeat(agentId);
  const name = seat && agent ? t("rightHand.sharedName", { name: agent.name }) : (agent?.name ?? "");
  const g = agentGrammar(agent?.name ?? "", name);
  const machine = view.machine;
  const computer = computerName(t, org?.name ?? "", machine, isPersonal(org));
  // Who manages it (the server's `canManage`) or owns it (or holds the role that does, ADR 0085, addendum of
  // 2026-11-21) moves it to another computer.
  const manages = managesAgent(agent) || ownsIn(dir.memberById, meId, agent);
  const pickComputer = usePickComputer(agentId);
  // Away, the computers that help take its new work (ADR 0233): said under the cover. Never the right hand's.
  const devices = useDevices().data;
  const helping = !agent || isRightHand(agent) ? [] : helpingDevices(devices, agent.ownerUserId, machine?.id ?? null);
  const person = (id: string) => dir.nameOf({ type: "person", id }) || t("channel.unknownPerson");
  // What leaving hands back: the agent's browser or screen in this person's hands.
  const mine = f?.handoff && controlledBy(f.handoff, f.userId) ? f.handoff : null;
  const leaving = useRef(() => {});
  useEffect(() => {
    leaving.current = () => onLeave(mine);
  });
  // However the view goes (✕, Android's back, the app moving elsewhere), what it held goes back. `removed` comes
  // after this effect's cleanup, so unsubscribing waits a microtask.
  useEffect(() => {
    const off = navigation.addListener("removed", () => leaving.current());
    return () => queueMicrotask(off);
  }, [navigation]);
  // What the covers stand on while nothing is live; someone else's turn shows nothing of it.
  const picture = useDesktopPicture(org?.id ?? "", agentId, {
    enabled: Boolean(org) && view.ready && !view.forbidden,
    once: true,
  });
  const last = f?.handoff?.status === "active" && !mine ? null : (picture?.data ?? null);
  const pausedUntil = f?.edition === "selfhost" && machine && isPaused(machine, now) ? machine.paused : null;

  const pauseBanner = f?.held ? (
    <Banner icon="pause" text={t("agentComputer.state.held", g)} help={t("agentComputer.state.heldHelp")} />
  ) : pausedUntil ? (
    <Banner
      icon="pause"
      text={
        pausedUntil.until
          ? t("agentComputer.state.paused", { computer, time: clockAt(i18n.language, pausedUntil.until) })
          : t("agentComputer.state.pausedPlain", { computer })
      }
      help={t("machines.pausedHint")}
    />
  ) : null;
  // The native bar, as the conversation's: its back, the glass pill with the agent's face and sky, "Computador da
  // Ada" and the line of what goes on (on Android Material 3's app bar title: the face, the name and its line, no
  // container); what the agent keeps running there (ADR 0176) as a bar button, its list in a sheet.
  // The face round in its sky, its aura round around it, following the pill's curve (`LEAD_RADIUS`, `LEAD_AURA`), as the
  // conversation's pill's does.
  const title = t("agentComputer.title", g);
  const kept = useKeptRunningAction(agentId);
  const top = (line: string) => (
    <PushedHeader
      title={
        <HeaderPill
          lead={
            <AgentFace
              agentId={agentId}
              size={32}
              framed
              radius={LEAD_RADIUS}
              mode={f?.working ? "run" : "idle"}
              auraSize={LEAD_AURA}
            />
          }
          title={title}
          subtitle={line || undefined}
          working={Boolean(f?.working)}
          label={[title, line].filter(Boolean).join(", ")}
        />
      }
      {...(kept.action ? { actions: [kept.action] } : {})}
    />
  );

  // The agent's screen takes the whole view: there is no page to scroll.
  if (f && view.ready && !view.forbidden && !flashing && stage === "screen") {
    return (
      <LastPictureContext.Provider value={last}>
        <View style={[styles.screen, { backgroundColor: c.bg }]}>
          <AgentScreen
            agentId={agentId}
            view={view}
            run={run}
            canTakeOver={!f.held && !pausedUntil}
            callId={callId}
            banner={
              pauseBanner ??
              (f.handoff?.callId && f.handoff.status === "active" && f.handoff.controllerUserId === meId ? (
                <Banner icon="video" text={t("call.control.shared")} />
              ) : null)
            }
            top={top}
          />
          {kept.sheet}
        </View>
      </LastPictureContext.Provider>
    );
  }

  // The header's sub-line says only what a cover or a banner doesn't, as on the web: each thing once.
  let sub = "";
  let body: ReactNode;
  if (!f || !view.ready) {
    body = <Cover sky spinner color={agentLook(agent).color} text={t("agentComputer.state.opening", g)} />;
  } else if (view.forbidden) {
    body = (
      <Cover
        icon="lock"
        text={t(can(org, "own_browsers") ? "agentComputer.state.forbidden" : "agentComputer.state.noRole")}
      />
    );
  } else if (flashing) {
    body = <Cover icon="check" text={t("agentComputer.state.ready")} />;
  } else if (stage === "held") {
    body = <Cover icon="pause" text={t("agentComputer.state.held", g)} help={t("agentComputer.state.heldHelp")} />;
  } else if (stage === "preparing" && f.setup) {
    sub = setupSub(t, f.setup);
    body = <SetupWait view={f.setup} said />;
  } else if (stage === "page") {
    const controlled = f.handoff?.status === "active" && Boolean(f.handoff.controllerUserId);
    sub = pageLive || controlled ? liveSubLine(t, f, { name, person, nowMs: now }) : "";
    body = (
      <>
        {pauseBanner}
        {f.desktop?.reason === "browser_only" ? (
          <Banner icon="lock" text={t("desktop.browserOnly.title")} help={t(browserOnlyWhy(view.desktopQ.data), g)} />
        ) : null}
        <BrowserCard
          agentId={agentId}
          run={run}
          handoff={f.handoff && handoffScreen(f.handoff) === "browser" ? f.handoff : null}
          canTakeOver={!f.held && !pausedUntil}
          surface
          opens={!f.held && !pausedUntil}
          working={f.working}
          onLive={setPageLive}
          style={styles.flush}
        />
      </>
    );
  } else if (stage === "offline" && machine) {
    const since = machine.lastSeenAt ? clockAt(i18n.language, machine.lastSeenAt) : null;
    const outage = outages.outages.find((o) => o.machineId === machine.id);
    const away = maintenanceOf(machine);
    if (away?.away) {
      sub = maintenanceShort(t, away);
      body = (
        <Cover
          art={<ComputerPortrait kind={WORKSPACE_COMPUTER_KIND} state="paused" size={96} />}
          text={maintenanceLine(t, away)}
          help={maintenanceDetails(t, away)[0]}
        />
      );
    } else if (f.edition === "cloud") {
      sub = t("agentComputer.sub.notAnswering");
      body = (
        <Cover
          art={<ComputerPortrait kind={WORKSPACE_COMPUTER_KIND} state="offline" size={96} />}
          text={t("agentComputer.state.notAnsweringHelp")}
          help={withHelping(t, undefined, helping)}
        />
      );
    } else {
      sub = since ? t("agentComputer.sub.offline", { time: since }) : t("machines.offline");
      // What it did last (it may go on without the computer): its steps under the box, to see how far it got.
      const steps = screenSteps(run?.work);
      body = (
        <>
          <Cover
            art={<ComputerPortrait kind={computerShape(machine)} state="offline" size={96} />}
            text={t("agentComputer.state.offline", { computer })}
            help={withHelping(t, t("agentComputer.state.offlineHelpPlain", g), helping)}
            action={
              offersSwitch(f, manages, Boolean(outage)) ? (
                <DockText
                  icon="swap"
                  label={t("mobile.outage.switch")}
                  onPress={() => openSwitchComputer(machine.id)}
                />
              ) : null
            }
          />
          {steps.length > 0 ? <LiveTrail steps={steps} color={agentLook(agent).color} now={now} /> : null}
        </>
      );
    }
  } else if (stage === "joining") {
    // The workspace's computer is ready and this agent gets it at its first hello, or it wakes: a moment more.
    body = <Cover sky spinner color={agentLook(agent).color} text={t("agentComputer.state.opening", g)} />;
  } else if (stage === "noComputer") {
    // The cover says it (no sub-line saying it again). Who may choose one does it here, on the screen's own capsule, never sent to the website.
    body = (
      <Cover
        art={<AgentFace agentId={agentId} size={44} framed={false} live={false} mode="rest" />}
        text={t("agentComputer.state.noComputer", g)}
        action={pickComputer ? <DockText label={t("mobile.computer.pick")} onPress={pickComputer} /> : null}
      />
    );
  } else if (stage === "noScreen") {
    body = (
      <Cover
        icon="eyeoff"
        text={t("agentComputer.state.noScreen", g)}
        // Who manages it allows its screen on its Access page: said, with the way there.
        help={manages ? t("mobile.computer.noScreenHelp") : undefined}
        action={
          manages ? (
            <DockText label={t("mobile.computer.openAccess")} onPress={() => openAgentView(agentId, "access")} />
          ) : null
        }
      />
    );
  } else {
    // Why, as the entry's line says it; a self-hoster's old program gets what to do.
    const cause = cantShow(f);
    const outdated = f.edition === "selfhost" && cause === "outdated";
    body = (
      <Cover
        icon="eyeoff"
        text={
          outdated
            ? t("agentComputer.state.outdated", { ...g, computer })
            : (cantShowLine(t, cause, { edition: f.edition, computer }) ?? t("agentComputer.state.unavailable", g))
        }
        help={outdated ? undefined : t("agentComputer.state.unavailableHelp")}
        action={<DockText label={t("desktop.retry")} onPress={() => void view.desktopQ.refetch()} />}
      />
    );
  }

  return (
    <LastPictureContext.Provider value={last}>
      <View style={[styles.screen, { backgroundColor: c.bg }]}>
        {/* The bar and the edge swipe back, whatever the agent's screen left them as (sideways, in control). */}
        <Stack.Screen options={BAR_SHOWN} />
        {top(sub)}
        {kept.sheet}
        <ScrollView
          style={styles.fill}
          contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 24 }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          automaticallyAdjustKeyboardInsets
        >
          {body}
        </ScrollView>
      </View>
    </LastPictureContext.Provider>
  );
}

/** A line over the live stage: the agent held, its computer paused, or a request on its screen. */
function Banner({ icon, text, help, tone }: { icon: IconName; text: string; help?: string; tone?: "warn" }) {
  const c = useColors();
  return (
    <View style={[styles.banner, { backgroundColor: c.sunken }]} accessibilityRole="summary">
      <LineIcon variant="small" name={icon} size={18} color={tone === "warn" ? c.amber : c.muted} />
      <View style={styles.grow}>
        <Text variant="small" tone="ink" style={styles.bold}>
          {text}
        </Text>
        {help ? (
          <Text variant="caption" tone="muted">
            {help}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  bold: { fontWeight: "600" },
  grow: { flex: 1, minWidth: 0 },
  body: { paddingHorizontal: 12, paddingTop: 8, gap: 12 },
  flush: { marginTop: 0 },
  // The text and its help wrap: the icon stays on the first line instead of the block's middle.
  banner: { flexDirection: "row", alignItems: "flex-start", gap: 10, borderRadius: 14, padding: 12 },
});
