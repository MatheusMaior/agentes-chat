import { useChannelMembers, useChannels, useStageLinger } from "@agenteschat/client";
import { captionWaiting } from "@agenteschat/client/lib/call-faces";
import { fitSquares, raisedHands, screenOrder } from "@agenteschat/client/lib/call-grid";
import { callInvitees } from "@agenteschat/client/lib/call-invite";
import { RING_EVERY_MS } from "@agenteschat/client/lib/call-sounds";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { ConversationSeat, useSeatFor } from "@agenteschat/client/lib/seat-context";
import { playSound } from "@agenteschat/client/lib/sounds";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Vibration, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LivePause } from "@/agent/live";
import { INACTIVE_GRACE_MS, useAppActive } from "@/lib/useAppActive";
import { useOrg } from "@/providers/org";
import { Button, IconButton, Notice, SheetSurface, Text, useReducedMotion, useTheme, useToast, weights } from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { SHEET_TOP } from "@/ui/Sheet";
import { RecordingBars } from "../chat/LiveRows";
import { openComputer } from "../computer/AgentComputerRow";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { pickOne, showActionSheet } from "../shared/PickerSheet";
import { usePickerShown } from "../shared/sheet-up";
import { CallWorkView, useStageWork } from "./CallWork";
import { useCallPlace, useJoinCall, useStartCall } from "./entry";
import {
  callClock,
  callDropOf,
  callerOf,
  captionsFollow,
  identityOf,
  inCall,
  mainScreen,
  officeViewsOf,
  ringsHere,
  stageTiles,
  type Tile,
  type TileAction,
  tileActions,
  tilesOf,
  voiceBackOn,
  walksKey,
} from "./logic";
import { CallTile, RoundControl } from "./parts";
import { useCall, useCalls } from "./queries";
import { RecordingMark, useRecordingControl, useRecordingJoinNotice } from "./RecordingMark";
import { isCapturing, liveRecordingOf } from "./recording";
import { ScreenAgain, SharedScreen } from "./SharedScreen";
import {
  type CallSession,
  flipCamera,
  forgetCall,
  leaveCall,
  markActive,
  myHand,
  reconnectCall,
  setAgentCamera,
  setCamera,
  setCaptions,
  setDeafened,
  setHand,
  setMic,
  setSpeaker,
  silence,
  useCallSession,
} from "./session";
import type { CallView } from "./types";

/** A tile in the people's strip under live work: room for the face, the name and the ring. */
const STRIP_TILE = 88;

/** A caption line's face: the height of its first line, so the words start level with it. */
const CAPTION_FACE = 20;
/** A face on the stage's "+N" tile. */
const MORE_FACE = 28;

/**
 * A call, over everything (ADR 0297): it rings here (Decline, Answer), it is on and this phone may join it, this
 * phone is in it (the stage), or it ended. Pulled down, the call goes on and the line over the tabs brings it back.
 */
export function CallScreen({ callId, answer = false }: { callId: string; answer?: boolean }) {
  const session = useCallSession();
  const mine = session?.callId === callId ? session : null;
  const call = useCall(callId);
  const meId = useMeId() ?? "";
  const orgId = useOrgId();
  const dir = useDirectory();
  // A menu or a list over the call: the stage's faces and skies hold still under it, so the sheet slides in smoothly.
  const sheetUp = usePickerShown();
  useEffect(() => () => forgetCall(), []);
  if (mine && mine.status !== "ended")
    return (
      <LivePause paused={sheetUp}>
        {/* The right hand's screen in here is the place its work in this conversation is on. */}
        <ConversationSeat
          orgId={orgId}
          channelId={mine.channelId}
          rightHandId={dir.agents.find(isRightHand)?.id}
          dm={call.data?.kind === "dm"}
        >
          <Stage session={mine} call={call.data} />
        </ConversationSeat>
      </LivePause>
    );
  if (mine) return <Ended session={mine} />;
  if (call.isPending) return <SheetSurface>{null}</SheetSurface>;
  if (!call.data) return <SheetSurface>{<LoadFailed onRetry={() => void call.refetch()} />}</SheetSurface>;
  if (ringsHere(call.data, meId)) return <Ring call={call.data} meId={meId} answer={answer} />;
  if (call.data.state === "live") return <Join call={call.data} />;
  return <Ended session={null} />;
}

function Ring({ call, meId, answer }: { call: CallView; meId: string; answer: boolean }) {
  const { t, i18n } = useTranslation();
  const calls = useCalls();
  const orgId = useOrgId();
  const toast = useToast();
  const dir = useDirectory();
  const { join, pending } = useJoinCall();
  const [declining, setDeclining] = useState(false);
  const caller = callerOf(call, meId);
  const name = caller ? dir.nameOf({ type: caller.kind, id: caller.id }) : "";
  const place = useCallPlace(call.channelId);
  // Answer pressed on the notification: answered once, as the screen opens.
  const answered = useRef(false);
  useEffect(() => {
    if (!answer || answered.current) return;
    answered.current = true;
    void join(call.id, call.channelId);
  }, [answer, join, call.id, call.channelId]);
  const busy = pending || declining;
  // Away, the call's end can't reach this screen, and Android goes on with the vibration by itself: the repeated push
  // rings meanwhile.
  const rings = useAppActive(INACTIVE_GRACE_MS) && !busy;
  useEffect(() => {
    if (!rings) return;
    playSound("ring");
    Vibration.vibrate(RING_VIBRATION, true);
    const ring = setInterval(() => playSound("ring"), RING_EVERY_MS);
    return () => {
      clearInterval(ring);
      Vibration.cancel();
    };
  }, [rings]);
  const decline = async () => {
    setDeclining(true);
    try {
      await calls.decline(orgId, call.id);
      goBack();
    } catch (error) {
      toast({ title: errorText(t, error, i18n.language), icon: "x" });
    } finally {
      setDeclining(false);
    }
  };
  return (
    <SheetSurface>
      <View style={styles.centre}>
        {caller ? (
          <RingingFace agent={caller.kind === "agent"}>
            <Face who={{ type: caller.kind, id: caller.id }} size={RING_FACE} />
          </RingingFace>
        ) : null}
        <Text variant="display2" numberOfLines={2} style={styles.centred}>
          {name || place}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {call.kind === "dm" ? t("mobile.phoneCall.ringing") : t("mobile.phoneCall.ringingIn", { place })}
        </Text>
      </View>
      <View style={styles.ringActions}>
        <RoundControl
          icon="callEnd"
          label={t("mobile.phoneCall.decline")}
          danger
          disabled={busy}
          onPress={() => void decline()}
        />
        <RoundControl
          icon="call"
          label={t("mobile.phoneCall.answer")}
          on
          disabled={busy}
          onPress={() => void join(call.id, call.channelId)}
        />
      </View>
    </SheetSurface>
  );
}

const RING_FACE = 120;
/**
 * A second on, a second off, over and over. An iPhone reads every number as a wait before its own fixed buzz, so the
 * same pattern buzzes there once a second.
 */
const RING_VIBRATION = [0, 1000, 1000];

/**
 * The caller's face with rings going out from it, as the web's ring dialog; still with reduced motion. The rings take
 * the face's corners: an agent's body has its small bottom-left one.
 */
function RingingFace({ agent, children }: { agent: boolean; children: ReactNode }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  return (
    <View style={styles.ringFace}>
      {reduced ? null : (
        <>
          <RingOut delay={0} color={colors.outline} agent={agent} />
          <RingOut delay={600} color={colors.outline} agent={agent} />
        </>
      )}
      {children}
    </View>
  );
}

function RingOut({ delay, color, agent }: { delay: number; color: string; agent: boolean }) {
  const k = useSharedValue(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: started once, as it mounts.
  useEffect(() => {
    k.value = withDelay(delay, withRepeat(withTiming(1, { duration: 2000, easing: Easing.out(Easing.cubic) }), -1));
  }, []);
  const style = useAnimatedStyle(() => ({ opacity: 0.7 * (1 - k.value), transform: [{ scale: 1 + 0.45 * k.value }] }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.ringOut, { borderColor: color }, agent && styles.ringOutAgent, style]}
    />
  );
}

function Join({ call }: { call: CallView }) {
  const { t } = useTranslation();
  const place = useCallPlace(call.channelId);
  const { join, pending } = useJoinCall();
  const count = call.participants.filter(inCall).length;
  const recording = liveRecordingOf(call);
  return (
    <SheetSurface>
      <View style={styles.centre}>
        <Text variant="display2" numberOfLines={2} style={styles.centred}>
          {place}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {t("mobile.phoneCall.liveHere", { count })}
        </Text>
        {isCapturing(recording) ? <RecordingMark startedAt={recording.startedAt} /> : null}
        <Button
          variant="primary"
          wide
          label={t("mobile.phoneCall.joinCall")}
          loading={pending}
          onPress={() => void join(call.id, call.channelId)}
        />
      </View>
    </SheetSurface>
  );
}

function Ended({ session }: { session: CallSession | null }) {
  const { t } = useTranslation();
  const { join, pending: joining } = useJoinCall();
  const { start, pending: starting } = useStartCall();
  const failed = session?.end === "failed";
  const moved = session?.end === "moved";
  const length = session ? callClock(Date.now() - session.startedAt) : null;
  return (
    <SheetSurface>
      <View style={styles.centre}>
        <Text variant="display2" style={styles.centred}>
          {t(
            failed
              ? "mobile.phoneCall.failedTitle"
              : moved
                ? "mobile.phoneCall.movedTitle"
                : "mobile.phoneCall.endedTitle",
          )}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {failed
            ? t("mobile.phoneCall.failedText")
            : moved
              ? t("mobile.phoneCall.movedText")
              : session?.end === "removed"
                ? t("mobile.phoneCall.endedRemoved")
                : session?.end === "idle"
                  ? t("mobile.phoneCall.endedIdle")
                  : length
                    ? t("mobile.phoneCall.endedLength", { time: length })
                    : t("mobile.phoneCall.endedOther")}
        </Text>
        {(moved || failed) && session && (
          <Button
            variant="primary"
            wide
            label={t(moved ? "mobile.phoneCall.joinHere" : "call.problem.tryAgain")}
            loading={joining || starting}
            // The one I started ended as I left it, alone in it: trying again starts it again.
            onPress={() =>
              void (failed && session.started
                ? start(session.channelId, true)
                : join(session.callId, session.channelId))
            }
          />
        )}
        <Button variant="secondary" wide label={t("mobile.phoneCall.close")} onPress={() => goBack()} />
      </View>
    </SheetSurface>
  );
}

/** The call this phone is in: who is there, captions, "Still here?", and the controls. */
function Stage({ session, call }: { session: CallSession; call: CallView | undefined }) {
  const { t, i18n } = useTranslation();
  const { colors, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const dir = useDirectory();
  const calls = useCalls();
  const orgId = useOrgId();
  const toast = useToast();
  const meId = useMeId() ?? "";
  const place = useCallPlace(session.channelId);
  const members = useChannelMembers(orgId, session.channelId);
  const channel = useChannels(orgId).data?.find((c) => c.id === session.channelId);
  const record = useRecordingControl(session, call);
  useRecordingJoinNotice(session, call);
  const recording = liveRecordingOf(call);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [tipFor, setTipFor] = useState<string | null>(null);
  const tiles = useMemo(() => tilesOf(call, session.members, meId), [call, session.members, meId]);
  // Shared offices on camera: rebuilt only when a walk, a room or who speaks changes, not on every face event.
  const walks = walksKey(session.faces);
  const offices = useMemo(
    () =>
      officeViewsOf(
        tiles,
        (x) => {
          const agent = dir.anyAgent(x.id);
          return { scene: x.scene ?? agent?.cameraScene, color: agentLook(agent).color };
        },
        JSON.parse(walks),
        call ? Date.parse(call.startedAt) : 0,
      ),
    [tiles, walks, dir, call],
  );
  const hands = raisedHands(tiles).map((x) => x.identity);
  const work = useStageWork(useStageLinger(call));
  const sharers = useRef<string[]>([]);
  sharers.current = screenOrder(
    sharers.current,
    tiles.map((x) => ({ identity: x.identity, screenOn: x.screen })),
  );
  /** The agents' screens this phone couldn't show, until they can or their sharing ends: the tiles have the stage. */
  const [unseen, setUnseen] = useState<readonly string[]>([]);
  useEffect(() => {
    const still = (who: string) => tiles.some((x) => x.identity === who && x.screen);
    setUnseen((was) => (was.every(still) ? was : was.filter(still)));
  }, [tiles]);
  const screen = mainScreen(
    sharers.current.filter((who) => !unseen.includes(who)),
    tiles,
  );
  // The tiles as big as the stage allows, six at most: a "+N" tile stands for the rest.
  const { shown, more } = useMemo(() => stageTiles(tiles), [tiles]);
  const tileWidth = box.width > 0 ? fitSquares(box, shown.length + (more.length ? 1 : 0), SPACE[2]).width : 0;
  const hasAgent = tiles.some((x) => x.kind === "agent");
  const { org } = useOrg();
  /** Nothing to turn on or off until the call connects: only leaving works. */
  const joining = session.status === "connecting";
  const captions = session.captions ? session.captionLines : [];
  const captionBox = useRef<ScrollViewInstance>(null);
  const captionsAt = useRef({ follows: true, top: 0 });
  const captionsShown = captions.length > 0;
  // A caption box that just appeared (captions turned back on) opens on the newest line, whatever was scrolled before.
  useLayoutEffect(() => {
    if (captionsShown) captionsAt.current = { follows: true, top: 0 };
  }, [captionsShown]);
  // The clock in the bar.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  // A soft sound as "Still here?" comes up.
  useEffect(() => {
    if (session.idle === "prompt") playSound("attention");
  }, [session.idle]);

  const openChat = () => router.push(`/chat/${session.channelId}?end=1`);
  // As the web's dialog: the conversation's people, then the agents, under one search; a person rings on every device
  // of theirs, an agent joins. No empty sheet when everyone is here.
  const invite = async () => {
    const choices = callInvitees({
      me: meId,
      people: [...dir.memberById.values()],
      agents: dir.agents.filter((a) => !a.former),
      members: members.data,
      mayAdd: channel?.can?.manage === true,
      participants: call?.participants ?? [],
    });
    const options = [
      ...choices.people.map((p) => ({
        key: `person:${p.userId}`,
        label: p.name,
        ...(p.joins ? { sub: t("call.inviteJoins") } : {}),
        leading: { kind: "person" as const, userId: p.userId },
        section: t("call.invitePeople"),
      })),
      ...choices.agents.map((a) => ({
        key: `agent:${a.id}`,
        label: a.name,
        ...(a.role.trim() ? { sub: a.role.trim() } : {}),
        leading: { kind: "agent" as const, agentId: a.id },
        section: t("call.inviteAgents"),
      })),
    ];
    if (options.length === 0) {
      toast({ title: t("call.inviteNone") });
      return;
    }
    const picked = await pickOne({ title: t("mobile.phoneCall.inviteTitle"), options, search: true });
    if (!picked) return;
    const [kind, id = ""] = picked.split(":");
    try {
      if (kind === "person") await calls.invitePerson(orgId, session.callId, id);
      else await calls.addAgent(orgId, session.callId, id);
    } catch (error) {
      toast({ title: errorText(t, error, i18n.language), icon: "x" });
    }
  };
  const handUp = myHand(session) !== null;
  /** A tile's long press: what can be done to them, as the web's ⋯. */
  const tileMenu = (tile: Tile) => {
    markActive();
    const name =
      tile.kind === "agent" ? (dir.anyAgent(tile.id)?.name ?? "") : dir.nameOf({ type: "person", id: tile.id });
    const silenced = session.silenced.includes(tile.identity);
    const failed = (error: unknown) => toast({ title: errorText(t, error, i18n.language), icon: "x" });
    const may = { talk: dir.anyAgent(tile.id)?.canTalk !== false, manage: can(org, "manage_members") };
    const offer: Record<TileAction, Parameters<typeof showActionSheet>[1][number]> = {
      hand: {
        label: handUp ? t("call.tile.lowerHand") : t("call.raiseHand"),
        icon: "hand",
        onPress: () => void setHand(!handUp),
      },
      quiet: {
        label: tile.quiet ? t("call.tile.letSpeak") : t("call.tile.stopSpeaking"),
        icon: tile.quiet ? "sound" : "stop",
        onPress: () => void calls.quietAgent(orgId, session.callId, tile.id, !tile.quiet).catch(failed),
      },
      camera: {
        label: t(tile.agentCamera ? "call.cameraOffFor" : "call.cameraOnFor", { name }),
        icon: tile.agentCamera ? "videoOff" : "video",
        onPress: () => void setAgentCamera(tile.id, !tile.agentCamera),
      },
      mute: {
        label: t("call.tile.muteForAll"),
        icon: "micOff",
        onPress: () => void calls.mutePerson(orgId, session.callId, tile.id).catch(failed),
      },
      silence: {
        label: silenced ? t("call.tile.unmuteForMe") : t("call.tile.muteForMe"),
        icon: silenced ? "sound" : "mute",
        onPress: () => silence(tile.identity, !silenced),
      },
      profile: { label: t("profile.viewProfile"), icon: "agent", onPress: () => router.push(`/agent/${tile.id}`) },
      remove: {
        label: t("call.tile.remove"),
        icon: "out",
        destructive: true,
        onPress: () =>
          void (
            tile.kind === "agent"
              ? calls.removeAgent(orgId, session.callId, tile.id)
              : calls.removePerson(orgId, session.callId, tile.id)
          ).catch(failed),
      },
    };
    const actions = tileActions(tile, may).map((action) => offer[action]);
    showActionSheet(name || t("mobile.phoneCall.more"), actions);
  };
  /** Who is in the call, raised hands first in the order raised; a pick opens what can be done to them. */
  const people = async () => {
    markActive();
    const row = (tile: Tile, section: string, key: string) => {
      const place = key.startsWith("hand:") ? hands.indexOf(tile.identity) + 1 : 0;
      const sub = [
        place ? t("call.roster.handPlace", { place }) : null,
        tile.kind === "agent" ? t("call.page.agent") : null,
        tile.muted ? t("call.micOff") : null,
        tile.chip === "reconnecting" ? t("call.reconnecting") : null,
      ]
        .filter(Boolean)
        .join(", ");
      return {
        key,
        label: tile.me
          ? t("mobile.phoneCall.you")
          : tile.kind === "agent"
            ? (dir.anyAgent(tile.id)?.name ?? "")
            : dir.nameOf({ type: "person", id: tile.id }),
        ...(sub ? { sub } : {}),
        leading:
          tile.kind === "agent"
            ? { kind: "agent" as const, agentId: tile.id }
            : { kind: "person" as const, userId: tile.id },
        section,
      };
    };
    const picked = await pickOne({
      title: t("call.page.people"),
      options: [
        ...raisedHands(tiles).map((x) => row(x, t("call.page.hands"), `hand:${x.identity}`)),
        ...tiles.map((x) => row(x, t("call.page.inCall"), x.identity)),
      ],
    });
    const tile = tiles.find((x) => picked === x.identity || picked === `hand:${x.identity}`);
    if (tile) tileMenu(tile);
  };
  const moreActions = async () => {
    markActive();
    const key = await pickOne({
      title: t("mobile.phoneCall.more"),
      options: [
        {
          key: "hand",
          label: handUp ? t("call.tile.lowerHand") : t("call.raiseHand"),
          leading: { kind: "icon", name: "hand" },
        },
        {
          key: "deafen",
          label: session.deafened ? t("call.voice.undeafen") : t("call.voice.deafen"),
          leading: { kind: "icon", name: session.deafened ? "sound" : "mute" },
        },
        { key: "invite", label: t("mobile.phoneCall.inviteAgent"), leading: { kind: "icon", name: "plus" } },
        // The phone's side of the web's camera panel: which camera, while it is on (its own tile is the preview).
        ...(session.camera
          ? [{ key: "flip", label: t("mobile.plus.flip"), leading: { kind: "icon" as const, name: "replay" as const } }]
          : []),
        ...(hasAgent
          ? [
              {
                key: "captions",
                label: t(session.captions ? "mobile.phoneCall.captionsOff" : "mobile.phoneCall.captionsOn"),
                leading: { kind: "icon" as const, name: "captions" as const },
              },
            ]
          : []),
        ...(record.shown
          ? [
              {
                key: "record",
                label: record.label,
                leading: { kind: "icon" as const, name: "record" as const },
                disabled: record.busy,
              },
            ]
          : []),
        { key: "chat", label: t("mobile.phoneCall.openChat"), leading: { kind: "icon", name: "message" } },
      ],
    });
    if (key === "hand") void setHand(!handUp);
    if (key === "deafen") void setDeafened(!session.deafened);
    if (key === "record") record.toggle();
    if (key === "invite") void invite();
    if (key === "flip") void flipCamera();
    if (key === "captions") setCaptions(!session.captions);
    if (key === "chat") openChat();
  };
  const camera = async () => {
    const ok = await setCamera(!session.camera);
    if (ok === false) toast({ title: t("mobile.phoneCall.cameraBlocked"), icon: "x" });
  };
  // Its screen as this call shows it: control taken there is shared with everyone here.
  const seatOf = useSeatFor();
  const watch = (agentId: string) => {
    // Absent from a server that shares no control.
    const shares = call?.participants.some((p) => p.id === agentId && p.controlledBy !== undefined);
    openComputer(agentId, seatOf(agentId), shares ? session.callId : undefined);
  };
  const tileOf = (tile: Tile, size: number) => (
    <CallTile
      key={tile.identity}
      t={t}
      tile={tile}
      width={size}
      face={session.faces[tile.identity]}
      viewer={session.me}
      backCamera={session.facing === "environment"}
      still={reduced}
      dropped={tile.identity === session.me ? callDropOf(session.status) : undefined}
      silenced={session.silenced.includes(tile.identity)}
      onCapped={setTipFor}
      onMenu={() => tileMenu(tile)}
      onWatch={watch}
      handPlace={hands.indexOf(tile.identity) + 1}
      office={offices.get(tile.identity) ?? null}
    />
  );
  const tipName = tipFor ? (dir.anyAgent(tipFor)?.name ?? "") : "";
  const backOn = new Intl.DateTimeFormat(i18n.language, { month: "long", day: "numeric", timeZone: "UTC" }).format(
    voiceBackOn(new Date()),
  );

  return (
    <SheetSurface>
      <View style={[styles.stage, { paddingBottom: insets.bottom + SPACE[4] }]} onTouchStart={markActive}>
        <View style={styles.head}>
          <IconButton icon="chev" label={t("mobile.phoneCall.minimize")} onPress={() => goBack()} />
          <View style={styles.title}>
            <Text variant="title" numberOfLines={1} style={styles.centred}>
              {place}
            </Text>
            <View style={styles.subline}>
              <Text variant="footnote" tone="muted" style={styles.centred}>
                {joining
                  ? t("mobile.phoneCall.connecting")
                  : session.status === "reconnecting"
                    ? t("mobile.phoneCall.reconnecting")
                    : session.status === "lost"
                      ? t("call.drop.lost")
                      : `${callClock(Date.now() - session.startedAt)} · ${t("call.people", { count: tiles.length })}`}
              </Text>
              {isCapturing(recording) ? <RecordingMark startedAt={recording.startedAt} /> : null}
            </View>
          </View>
          <IconButton icon="members" label={t("call.page.people")} onPress={() => void people()} />
        </View>
        {session.status === "reconnecting" ? (
          <Notice icon="wifi">
            <Text variant="small" tone="ink2">
              <Text variant="small" style={styles.dropTitle}>
                {`${t("call.drop.title")} ${callClock(Date.now() - (session.droppedAt ?? Date.now()))}`}
              </Text>
              {`  ${t("call.drop.body")}`}
            </Text>
          </Notice>
        ) : session.status === "lost" ? (
          <Notice tone="danger" icon="wifi" action={{ label: t("call.problem.tryAgain"), onPress: reconnectCall }}>
            <Text variant="small" tone="ink2">
              <Text variant="small" style={styles.dropTitle}>
                {t("call.drop.lost")}
              </Text>
              {`  ${t("call.drop.lostBody")}`}
            </Text>
          </Notice>
        ) : null}
        {session.cameraStuck && session.camera ? (
          <Notice tone="danger" icon="videoOff">
            {t("call.tile.cameraStuck")}
          </Notice>
        ) : session.poorLink && session.status === "connected" ? (
          <Notice icon="wifi">{t("call.tile.poorLink")}</Notice>
        ) : null}
        {session.micBlocked ? (
          <Notice
            tone="danger"
            icon="micOff"
            action={{ label: t("mobile.phoneCall.openSettings"), onPress: () => void Linking.openSettings() }}
          >
            {t("mobile.phoneCall.micBlocked")}
          </Notice>
        ) : session.micTrouble && session.status === "connected" ? (
          <Notice tone="danger" icon="micOff" action={{ label: t("call.problem.tryAgain"), onPress: reconnectCall }}>
            <Text variant="small" tone="ink2">
              <Text variant="small" style={styles.dropTitle}>
                {t(`call.micTrouble.${session.micTrouble}`)}
              </Text>
              {`  ${t("mobile.phoneCall.micTroubleBody")}`}
            </Text>
          </Notice>
        ) : null}
        {tiles.map((x) =>
          unseen.includes(x.identity) ? (
            <ScreenAgain
              key={x.identity}
              agentId={x.id}
              onBack={() => setUnseen((was) => was.filter((who) => who !== x.identity))}
            />
          ) : null,
        )}
        {work || screen ? (
          // Live work or a shared screen on top, the people in a strip under it.
          <>
            {work ? (
              <CallWorkView work={work} />
            ) : screen ? (
              <SharedScreen
                key={screen.identity}
                tile={screen}
                viewer={session.me}
                onWatch={watch}
                onGone={() => setUnseen((was) => [...was, screen.identity])}
              />
            ) : null}
            <ScrollView
              horizontal
              style={styles.strip}
              contentContainerStyle={styles.stripInner}
              showsHorizontalScrollIndicator={false}
              accessibilityLabel={t("call.work.people")}
            >
              {tiles.map((tile) => tileOf(tile, STRIP_TILE))}
            </ScrollView>
          </>
        ) : (
          <ScrollView
            style={styles.grid}
            contentContainerStyle={styles.gridInner}
            onLayout={(e) =>
              setBox({
                width: Math.round(e.nativeEvent.layout.width),
                height: Math.round(e.nativeEvent.layout.height),
              })
            }
            showsVerticalScrollIndicator={false}
          >
            {tileWidth > 0 ? shown.map((tile) => tileOf(tile, tileWidth)) : null}
            {tileWidth > 0 && more.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("call.page.more", { count: more.length })}
                onPress={() => void people()}
                style={[styles.moreTile, { width: tileWidth, height: tileWidth, backgroundColor: colors.raised }]}
              >
                <View style={styles.moreFaces}>
                  {more.slice(0, 3).map((x) => (
                    <Face key={x.identity} who={{ type: x.kind, id: x.id }} size={MORE_FACE} live={false} />
                  ))}
                </View>
                <Text variant="title">+{more.length}</Text>
              </Pressable>
            ) : null}
          </ScrollView>
        )}
        {captionsShown ? (
          // About four lines, the newest at the bottom; it follows the newest unless the person scrolled up to read.
          <ScrollView
            ref={captionBox}
            style={[styles.captions, { backgroundColor: colors.raised }]}
            contentContainerStyle={styles.captionsInner}
            accessibilityLiveRegion="polite"
            scrollEventThrottle={100}
            onScroll={({ nativeEvent: e }) => {
              captionsAt.current = captionsFollow(captionsAt.current, {
                scrollHeight: e.contentSize.height,
                scrollTop: e.contentOffset.y,
                clientHeight: e.layoutMeasurement.height,
              });
            }}
            onContentSizeChange={() => {
              if (captionsAt.current.follows) captionBox.current?.scrollToEnd({ animated: !reduced });
            }}
          >
            {captions.map((c) => {
              const who = identityOf(c.speaker);
              const mine = who?.kind === "person" && who.id === meId;
              const name = !who ? "" : mine ? t("mobile.phoneCall.you") : dir.nameOf({ type: who.kind, id: who.id });
              const face = <Face who={who ? { type: who.kind, id: who.id } : null} size={CAPTION_FACE} live={false} />;
              // The voice's bars until the first words, not a loader: nothing loads, someone is speaking.
              if (captionWaiting(c))
                return (
                  <View
                    key={c.id}
                    style={styles.captionLine}
                    accessibilityLabel={mine ? t("call.captionPending") : t("call.captionPendingOf", { name })}
                  >
                    {face}
                    <View style={styles.captionPending}>
                      <Text variant="subhead" style={styles.captionName}>
                        {name}
                      </Text>
                      <RecordingBars color={colors.muted} />
                    </View>
                  </View>
                );
              return (
                <View key={c.id} style={styles.captionLine}>
                  {face}
                  <Text variant="subhead" style={styles.captionWords}>
                    <Text variant="subhead" style={styles.captionName}>
                      {name ? `${name}  ` : ""}
                    </Text>
                    {c.text}
                  </Text>
                </View>
              );
            })}
          </ScrollView>
        ) : null}
        {tipFor ? (
          <View style={[styles.card, { backgroundColor: colors.raised, boxShadow: shadows.e2 }]}>
            <Text variant="title">{t("mobile.phoneCall.capTitle", { name: tipName })}</Text>
            <Text variant="subhead" tone="muted">
              {t("mobile.phoneCall.capTip", { name: tipName, date: backOn })}
            </Text>
            <View style={styles.cardActions}>
              <Button variant="secondary" label={t("mobile.phoneCall.close")} onPress={() => setTipFor(null)} />
              <Button variant="primary" label={t("mobile.phoneCall.openChat")} onPress={openChat} />
            </View>
          </View>
        ) : session.idle === "prompt" ? (
          <View style={[styles.card, { backgroundColor: colors.raised, boxShadow: shadows.e2 }]}>
            <Text variant="title">{t("mobile.phoneCall.stillHereTitle")}</Text>
            <Text variant="subhead" tone="muted">
              {t("mobile.phoneCall.stillHereText")}
            </Text>
            <Button variant="primary" wide label={t("mobile.phoneCall.stay")} onPress={markActive} />
          </View>
        ) : null}
        <View style={styles.controls}>
          <RoundControl
            icon={session.mic ? "mic" : "micOff"}
            label={t(session.mic ? "mobile.phoneCall.mute" : "mobile.phoneCall.unmute")}
            on={!session.mic}
            disabled={session.micBlocked || joining}
            onPress={() => void setMic(!session.mic)}
          />
          <RoundControl
            icon={session.camera ? "video" : "videoOff"}
            label={t(session.camera ? "mobile.phoneCall.cameraOff" : "mobile.phoneCall.cameraOn")}
            on={session.camera}
            disabled={joining}
            onPress={() => void camera()}
          />
          <RoundControl
            icon="sound"
            label={t("mobile.phoneCall.speaker")}
            on={session.speaker}
            disabled={joining}
            onPress={() => void setSpeaker(!session.speaker)}
          />
          <RoundControl
            icon="more"
            label={t("mobile.phoneCall.more")}
            disabled={joining}
            onPress={() => void moreActions()}
          />
          <RoundControl
            icon="callEnd"
            label={t("mobile.phoneCall.leave")}
            danger
            onPress={() => {
              void leaveCall("left");
              goBack();
            }}
          />
        </View>
      </View>
    </SheetSurface>
  );
}

const styles = StyleSheet.create({
  centre: { flex: 1, alignItems: "center", justifyContent: "center", gap: SPACE[4], padding: SPACE[6] },
  centred: { textAlign: "center" },
  ringFace: { width: RING_FACE, height: RING_FACE, marginVertical: SPACE[4] },
  ringOut: { ...StyleSheet.absoluteFill, borderWidth: 2, borderRadius: RING_FACE * 0.3 },
  ringOutAgent: { borderBottomLeftRadius: RING_FACE * 0.09 },
  ringActions: { flexDirection: "row", justifyContent: "space-around", paddingBottom: SPACE[8] },
  // The sheet's grabber (Android's handle band) sits over the top: the title starts below it.
  stage: { flex: 1, paddingTop: SHEET_TOP, paddingHorizontal: SPACE[4], gap: SPACE[3] },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  title: { flex: 1, minWidth: 0 },
  subline: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", gap: SPACE[3] },
  grid: { flex: 1 },
  gridInner: {
    flexGrow: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    alignContent: "center",
    gap: SPACE[2],
  },
  moreTile: { borderRadius: SPACE[4], alignItems: "center", justifyContent: "center", gap: SPACE[2] },
  moreFaces: { flexDirection: "row", gap: SPACE[1] },
  strip: { flexGrow: 0 },
  stripInner: { flexDirection: "row", gap: SPACE[2] },
  captions: { flexGrow: 0, maxHeight: SPACE[8] * 4, borderRadius: SPACE[3] },
  captionsInner: { padding: SPACE[3], gap: SPACE[2] },
  captionLine: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  captionWords: { flex: 1, minWidth: 0 },
  captionName: { fontWeight: weights.semibold },
  dropTitle: { fontWeight: weights.semibold },
  captionPending: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  // Over the stage: the floating elevation, whose ring is its edge.
  card: { borderRadius: SPACE[4], padding: SPACE[4], gap: SPACE[2] },
  cardActions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE[2] },
  controls: { flexDirection: "row", justifyContent: "space-between" },
});
