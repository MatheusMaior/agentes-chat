import { useChannelMembers, useChannels, useStageLinger } from "@agenteschat/client";
import { CALL_AI_ICON, callAiShort } from "@agenteschat/client/lib/call-ai";
import { captionWaiting } from "@agenteschat/client/lib/call-faces";
import { fitSquares, raisedHands, screenOrder } from "@agenteschat/client/lib/call-grid";
import { callInvitees, INVITE_BUSY_KEY } from "@agenteschat/client/lib/call-invite";
import { rejoinIsOver } from "@agenteschat/client/lib/call-reconnect";
import { type CallSeatState, callSeats, seatedIn, whoDidNotPickUp } from "@agenteschat/client/lib/call-seat";
import { RING_EVERY_MS } from "@agenteschat/client/lib/call-sounds";
import { captionsFollow } from "@agenteschat/client/lib/call-store";
import { answerWithin, errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { ConversationSeat, useSeatFor } from "@agenteschat/client/lib/seat-context";
import { playSound } from "@agenteschat/client/lib/sounds";
import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Vibration, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LivePause } from "@/agent/live";
import { INACTIVE_GRACE_MS, useAppActive } from "@/lib/useAppActive";
import { useOrg } from "@/providers/org";
import { useRealtime } from "@/providers/realtime";
import {
  Button,
  IconButton,
  Notice,
  PersonAvatar,
  SheetSurface,
  Text,
  useReducedMotion,
  useTheme,
  useToast,
  weights,
} from "@/ui";
import { closeToHome, goBack, router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { SHEET_TOP } from "@/ui/Sheet";
import { RecordingBars } from "../chat/LiveRows";
import { openComputer } from "../computer/AgentComputerRow";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { leaveHeldScreens } from "../shared/hold-screen";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { pickOne, showActionSheet } from "../shared/PickerSheet";
import { usePersonPhoto } from "../shared/photo";
import { usePickerShown } from "../shared/sheet-up";
import { CallAiCard, useCallAiBefore } from "./CallAi";
import { CallWorkView, useStageWork } from "./CallWork";
import { useCallPlace, useCallRing, useJoinCall, useStartCall } from "./entry";
import {
  callClock,
  callDropOf,
  clockStart,
  identityOf,
  JOIN_LIMIT_MS,
  officeViewsOf,
  roomIdentities,
  stageScreens,
  stageTiles,
  type Tile,
  type TileAction,
  tileActions,
  tilesOf,
  tileWaits,
  voiceBackOn,
  walksKey,
} from "./logic";
import { CallTile, RingingFace, RoundControl } from "./parts";
import { findWorkspace, useCall, useCalls, useCallsTakeGuests } from "./queries";
import { RecordingMark, useRecordingControl, useRecordingJoinNotice } from "./RecordingMark";
import { isCapturing, liveRecordingOf } from "./recording";
import { endRing, holdCallScreen, holdRing, isRinging, type RingHeard, takeRingAlong, useRing } from "./rings";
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
  useInCall,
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
  const orgId = useOrgId();
  // Another workspace's ring: this one has no such call to ask about.
  const there = (useRing(callId)?.orgId ?? orgId) !== orgId;
  const call = useCall(there ? null : callId);
  const { ring, rings, called } = useCallRing(callId, call);
  /** It rang here last: once that stops it goes, never turning into "Join". */
  const rang = useRef(false);
  /** Answer was pressed on this ring's notification, also once put away here: never the answer to the call's next ring. */
  const answers = useRef(answer);
  const letGo = useRef(() => {});
  useEffect(() => {
    letGo.current = holdCallScreen(callId);
    return () => letGo.current();
  }, [callId]);
  const dir = useDirectory();
  // A menu or a list over the call: the stage's faces and skies hold still under it, so the sheet slides in smoothly.
  const sheetUp = usePickerShown();
  useEffect(() => () => forgetCall(), []);
  if (mine && mine.status !== "ended") {
    rang.current = false;
    answers.current = false;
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
  }
  rang.current ||= rings || (answers.current && called);
  if (ring && rang.current) {
    // Its own screen from here on: the call rung again as this one closes opens another.
    const close = () => {
      letGo.current();
      goBack();
    };
    return <Ring ring={ring} over={!rings} there={there} answer={answers.current} onOver={close} />;
  }
  if (mine) return <Ended session={mine} call={call.data} />;
  if (call.isPending) return <SheetSurface>{null}</SheetSurface>;
  // Not mine to see (any more): a guest taken out while it rang, or whose call ended. The last answer stays in the cache.
  if (call.isError && rejoinIsOver(call.error)) return <Ended session={null} call={undefined} />;
  if (!call.data) return <SheetSurface>{<LoadFailed onRetry={() => void call.refetch()} />}</SheetSurface>;
  if (call.data.state === "live") return <Join call={call.data} />;
  return <Ended session={null} call={call.data} />;
}

/**
 * A call ringing me, in this workspace or another (`there`), whose people and conversations aren't here: drawn from what
 * the ring itself says. Answer goes to that workspace first, and joins this very call.
 */
function Ring({
  ring,
  over,
  there,
  answer,
  onOver,
}: {
  ring: RingHeard;
  over: boolean;
  there: boolean;
  answer: boolean;
  onOver: () => void;
}) {
  const { t, i18n } = useTranslation();
  const calls = useCalls();
  const { orgId, setOrgId } = useOrg();
  const qc = useQueryClient();
  const live = useRealtime();
  const meId = useMeId();
  const toast = useToast();
  const dir = useDirectory();
  const focused = useIsFocused();
  const { join, pending } = useJoinCall();
  const [declining, setDeclining] = useState(false);
  // Answer pressed on the notification, or here before moving to the call's workspace: answered as the screen opens.
  const [answering, setAnswering] = useState(answer);
  const [finding, setFinding] = useState(false);
  const { from, callId, channelId } = ring;
  const photo = usePersonPhoto(from?.image);
  const known = there || !from ? "" : dir.nameOf({ type: from.kind, id: from.id });
  const name = known || from?.name || "";
  const place = useCallPlace(there ? undefined : channelId);
  const where = there ? ring.orgName : ring.kind === "channel" ? place : "";
  // The call's events come over its own workspace's connection.
  const ready = !there && meId !== null && (!live.connection || live.orgId === orgId);
  const joining = useRef(false);
  useEffect(() => {
    if (!answering || !ready || joining.current) return;
    joining.current = true;
    void join(callId, channelId).finally(() => {
      joining.current = false;
      setAnswering(false);
    });
  }, [answering, ready, join, callId, channelId]);
  const last = useRef(ring);
  last.current = ring;
  useEffect(() => holdRing(() => last.current), []);
  const failed = useRef((_: unknown) => {});
  failed.current = (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" });
  // Opened to answer in a workspace this phone doesn't know yet: it comes on screen once found.
  const lost = answering && there;
  useEffect(() => {
    if (!lost) return;
    let gone = false;
    findWorkspace(qc, ring.orgId).catch((error) => {
      if (gone) return;
      setAnswering(false);
      failed.current(error);
    });
    return () => {
      gone = true;
    };
  }, [lost, qc, ring.orgId]);
  /** Decline, pressed while an Answer still finds its way there, is the last word. */
  const declined = useRef(false);
  const accept = async () => {
    if (!there) return setAnswering(true);
    setFinding(true);
    try {
      await findWorkspace(qc, ring.orgId);
    } catch (error) {
      if (isRinging(ring)) failed.current(error);
      return;
    } finally {
      setFinding(false);
    }
    leaveHeldScreens(() => {
      // Over while something not saved was asked about, or sent.
      if (declined.current || !isRinging(ring)) return;
      takeRingAlong(callId);
      setOrgId(ring.orgId);
      closeToHome();
      router.push(`/call/${callId}?answer=1`);
    });
  };
  // Answered or declined on another device, or over. My own answer or no may be what stopped it: it waits for that.
  const acting = pending || declining || (answering && !there);
  const done = over && !acting && focused;
  const close = useRef(onOver);
  close.current = onOver;
  useEffect(() => {
    if (done) close.current();
  }, [done]);
  const busy = acting || answering || finding || over;
  // Away, the call's end can't reach this screen, and Android goes on with the vibration by itself: the repeated push
  // rings meanwhile. In a call, a ring whose screen was under it makes no sound over people talking.
  const inCall = useInCall();
  const rings = useAppActive(INACTIVE_GRACE_MS) && !busy && focused && !inCall;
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
    declined.current = true;
    setAnswering(false);
    setDeclining(true);
    try {
      await answerWithin(calls.decline(ring.orgId, callId), JOIN_LIMIT_MS);
      endRing(ring);
    } catch (error) {
      declined.current = false;
      failed.current(error);
    } finally {
      setDeclining(false);
    }
  };
  return (
    <SheetSurface>
      <View style={styles.centre}>
        {from ? (
          <RingingFace agent={from.kind === "agent"} size={RING_FACE} style={styles.ringFace}>
            {known || from.kind === "agent" ? (
              <Face who={{ type: from.kind, id: from.id }} size={RING_FACE} />
            ) : (
              <PersonAvatar name={name || "?"} size={RING_FACE} photo={photo} />
            )}
          </RingingFace>
        ) : null}
        <Text variant="display2" numberOfLines={2} style={styles.centred}>
          {name || place || ring.orgName}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {where
            ? t("mobile.phoneCall.ringingIn", { place: where })
            : t(there || channelId ? "mobile.phoneCall.ringing" : "call.guestName")}
        </Text>
      </View>
      <View style={styles.ringActions}>
        <RoundControl
          icon="callEnd"
          label={t("mobile.phoneCall.decline")}
          danger
          disabled={acting || over}
          onPress={() => void decline()}
        />
        <RoundControl
          icon="call"
          label={t("mobile.phoneCall.answer")}
          on
          disabled={busy}
          onPress={() => void accept()}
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

function Join({ call }: { call: CallView }) {
  const { t } = useTranslation();
  const place = useCallPlace(call.channelId, call.guest);
  const { join, pending } = useJoinCall();
  const count = seatedIn(call, useMeId() ?? "").length;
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

function Ended({ session, call }: { session: CallSession | null; call: CallView | undefined }) {
  const { t } = useTranslation();
  const { join, pending: joining } = useJoinCall();
  const { start, pending: starting } = useStartCall();
  const failed = session?.end === "failed";
  const moved = session?.end === "moved";
  // The call goes on without me: never "Call ended" over it.
  const removed = session?.end === "removed";
  const dir = useDirectory();
  const meId = useMeId() ?? "";
  const { since } = callSeats(call, null, meId);
  const length = session ? callClock(Date.now() - clockStart({ since }, session.startedAt)) : null;
  /** Who a direct call rang and never got. */
  const rang = whoDidNotPickUp(call, meId);
  // Call again is what the line is for: a guest nobody can ring any more isn't named.
  const takesGuests = useCallsTakeGuests();
  const noAnswer = session?.end === "ended" && !(rang?.guest && !takesGuests) ? rang : null;
  return (
    <SheetSurface>
      <View style={styles.centre}>
        <Text variant="display2" style={styles.centred}>
          {noAnswer
            ? t("call.ended.noAnswer", { name: dir.nameOf({ type: noAnswer.kind, id: noAnswer.id }) })
            : t(
                failed
                  ? "mobile.phoneCall.failedTitle"
                  : moved
                    ? "mobile.phoneCall.movedTitle"
                    : removed
                      ? "mobile.phoneCall.endedRemoved"
                      : "mobile.phoneCall.endedTitle",
              )}
        </Text>
        {/* Hung up while it rang: it had no length to tell. */}
        {noAnswer || removed || (rang && !since && session?.end === "left") ? null : (
          <Text variant="callout" tone="muted" style={styles.centred}>
            {failed
              ? t("mobile.phoneCall.failedText")
              : moved
                ? t("mobile.phoneCall.movedText")
                : session?.end === "idle"
                  ? t("mobile.phoneCall.endedIdle")
                  : length
                    ? t("mobile.phoneCall.endedLength", { time: length })
                    : t("mobile.phoneCall.endedOther")}
          </Text>
        )}
        {(moved || failed || noAnswer) && session && (
          <Button
            variant="primary"
            wide
            label={t(noAnswer ? "call.ended.again" : moved ? "mobile.phoneCall.joinHere" : "call.problem.tryAgain")}
            loading={joining || starting}
            // The one I started ended as I left it, alone in it: trying again starts it again.
            onPress={() =>
              void (noAnswer || (failed && session.started)
                ? start(session.channelId, true, noAnswer?.guest ? noAnswer.id : undefined)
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
  const place = useCallPlace(session.channelId, session.guest);
  const members = useChannelMembers(orgId, session.channelId, !session.guest);
  const channel = useChannels(orgId).data?.find((c) => c.id === session.channelId);
  const guests = useCallsTakeGuests();
  const record = useRecordingControl(session, call);
  useRecordingJoinNotice(session, call);
  const recording = liveRecordingOf(call);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const cantAnswer = useCallAiBefore();
  const [tipFor, setTipFor] = useState<string | null>(null);
  /** The open explanation is of its voice time, on a tile whose AI can't answer either. */
  const [voiceTip, setVoiceTip] = useState(false);
  const explain = (agentId: string, voice = false) => {
    setTipFor(agentId);
    setVoiceTip(voice);
  };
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
  const line = callSeats(call, roomIdentities(session.members), meId);
  const waiting = tiles.filter(tileWaits);
  const seated = tiles.filter((x) => !tileWaits(x));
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
  /** The agents' screens whose picture is up here (one that drops keeps its place while it comes back). */
  const [live, setLive] = useState<readonly string[]>([]);
  const { main: screen, opening } = stageScreens(
    sharers.current.filter((who) => !unseen.includes(who)),
    tiles,
    live,
  );
  const screens = work ? [] : [screen, opening].filter((x) => x !== null);
  // One no longer drawn here opens anew the next time.
  const drawn = screens.map((x) => x.identity).join(" ");
  useEffect(() => {
    const still = (who: string) => drawn.split(" ").includes(who);
    setLive((was) => (was.every(still) ? was : was.filter(still)));
  }, [drawn]);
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

  /** The line in place of the chat, for a guest, whose the conversation isn't. */
  const [chatNote, setChatNote] = useState(false);
  const openChat = () => {
    if (!session.guest) return router.push(`/chat/${session.channelId}?end=1`);
    setTipFor(null);
    setChatNote(true);
  };
  // As the web's dialog: the conversation's people, then the agents, under one search; a person rings on every device
  // of theirs, an agent joins. Who is in the call already, or on their way, comes last, off, with why: left out, they
  // would read as missing.
  const invite = async () => {
    const choices = callInvitees({
      me: meId,
      people: [...dir.memberById.values()],
      agents: dir.agents.filter((a) => !a.former),
      members: members.data,
      mayAdd: channel?.can?.manage === true,
      dm: call?.kind === "dm",
      guests,
      seats: line.seats,
    });
    const off = (busy: CallSeatState) => ({
      sub: t(INVITE_BUSY_KEY[busy]),
      subLines: 0,
      section: t("call.page.inCall"),
      disabled: true,
    });
    const options = [
      ...choices.people.map((p) => ({
        key: `person:${p.userId}`,
        label: p.name,
        ...(p.guest ? { sub: t("call.inviteGuest"), subLines: 0 } : p.joins ? { sub: t("call.inviteJoins") } : {}),
        leading: { kind: "person" as const, userId: p.userId },
        section: t("call.invitePeople"),
      })),
      ...choices.agents.map((a) => ({
        key: `agent:${a.id}`,
        label: a.name,
        ...(cantAnswer(a.id) || a.role.trim() ? { sub: cantAnswer(a.id) ?? a.role.trim() } : {}),
        leading: { kind: "agent" as const, agentId: a.id },
        section: t("call.inviteAgents"),
      })),
      ...choices.here.people.map((p) => ({
        key: `person:${p.userId}`,
        label: p.name,
        leading: { kind: "person" as const, userId: p.userId },
        ...off(p.busy),
      })),
      ...choices.here.agents.map((a) => ({
        key: `agent:${a.id}`,
        label: a.name,
        leading: { kind: "agent" as const, agentId: a.id },
        ...off(a.busy),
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
    const may = {
      talk: dir.anyAgent(tile.id)?.canTalk !== false,
      manage: can(org, "manage_members"),
      guest: session.guest,
    };
    const offer: Record<TileAction, Parameters<typeof showActionSheet>[1][number]> = {
      why: {
        label: tile.ai ? callAiShort(t, tile.ai, i18n.language) : "",
        icon: tile.ai ? CALL_AI_ICON[tile.ai.code] : "info",
        onPress: () => explain(tile.id),
      },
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
      // Whatever its computer is doing, one that froze too: the screen leaves the call, not the computer.
      screen: {
        label: t("call.tile.stopScreen", { name }),
        icon: "laptop",
        onPress: () => void calls.stopAgentScreen(orgId, session.callId, tile.id).catch(failed),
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
    showActionSheet(name || t("mobile.phoneCall.more"), actions, tile.guest ? t("call.guestMark") : undefined);
  };
  /** Who is in the call, raised hands first in the order raised; a pick opens what can be done to them. */
  const people = async () => {
    markActive();
    const row = (tile: Tile, section: string, key: string) => {
      const place = key.startsWith("hand:") ? hands.indexOf(tile.identity) + 1 : 0;
      const sub = [
        place ? t("call.roster.handPlace", { place }) : null,
        tile.guest ? t("call.guestMark") : null,
        tileWaits(tile)
          ? t(tile.chip === "ringing" ? "call.ringing" : "call.connecting")
          : tile.kind !== "agent"
            ? null
            : tile.ai
              ? callAiShort(t, tile.ai, i18n.language)
              : t("call.page.agent"),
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
        ...[...seated, ...waiting].map((x) => row(x, t("call.page.inCall"), x.identity)),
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
        ...(session.guest
          ? []
          : [
              {
                key: "invite",
                label: t("mobile.phoneCall.inviteAgent"),
                leading: { kind: "icon" as const, name: "plus" as const },
              },
            ]),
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
      onWhy={explain}
      onMenu={() => tileMenu(tile)}
      onWatch={watch}
      handPlace={hands.indexOf(tile.identity) + 1}
      office={offices.get(tile.identity) ?? null}
    />
  );
  const tipTile = tipFor ? tiles.find((x) => x.kind === "agent" && x.id === tipFor) : undefined;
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
                      : line.ringing
                        ? t("call.ringing")
                        : `${callClock(Date.now() - clockStart(line, session.startedAt))} · ${t("call.people", { count: seated.length })}`}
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
        <View style={styles.main}>
          {screens.map((x) => (
            // In one place whether it opens or shows, so its picture isn't lost on the way.
            <SharedScreen
              key={x.identity}
              tile={x}
              viewer={session.me}
              opening={x === opening}
              onWatch={watch}
              onLive={() => setLive((was) => (was.includes(x.identity) ? was : [...was, x.identity]))}
              onGone={() => setUnseen((was) => [...was, x.identity])}
            />
          ))}
          {work ? <CallWorkView work={work} /> : null}
          {work || screen ? (
            // The people in a strip under live work or a shared screen.
            <ScrollView
              horizontal
              style={styles.strip}
              contentContainerStyle={styles.stripInner}
              showsHorizontalScrollIndicator={false}
              accessibilityLabel={t("call.work.people")}
            >
              {tiles.map((tile) => tileOf(tile, STRIP_TILE))}
            </ScrollView>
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
        </View>
        {captionsShown ? (
          // About four lines from its first one, so the stage never moves as it fills, the newest at the bottom. It
          // follows the newest unless the person scrolled up to read.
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
        {tipFor && tipTile?.ai && !(voiceTip && tipTile.capped) ? (
          <CallAiCard agentId={tipFor} ai={tipTile.ai} onClose={() => setTipFor(null)} />
        ) : tipFor && tipTile?.capped ? (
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
        ) : chatNote ? (
          <View style={[styles.card, { backgroundColor: colors.raised, boxShadow: shadows.e2 }]}>
            <Text variant="title">{t("call.page.chat")}</Text>
            <Text variant="subhead" tone="muted">
              {t("call.guestChat")}
            </Text>
            <Button variant="secondary" wide label={t("mobile.phoneCall.close")} onPress={() => setChatNote(false)} />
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
  ringFace: { marginVertical: SPACE[4] },
  ringActions: { flexDirection: "row", justifyContent: "space-around", paddingBottom: SPACE[8] },
  // The sheet's grabber (Android's handle band) sits over the top: the title starts below it.
  stage: { flex: 1, paddingTop: SHEET_TOP, paddingHorizontal: SPACE[4], gap: SPACE[3] },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  title: { flex: 1, minWidth: 0 },
  subline: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", gap: SPACE[3] },
  main: { flex: 1, minHeight: 0, gap: SPACE[3] },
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
  captions: { flexGrow: 0, height: SPACE[8] * 4, borderRadius: SPACE[3] },
  captionsInner: { flexGrow: 1, justifyContent: "flex-end", padding: SPACE[3], gap: SPACE[2] },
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
