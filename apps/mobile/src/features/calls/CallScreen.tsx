import { useChannelMembers, useChannels, useStageLinger } from "@agenteschat/client";
import { CALL_AI_ICON, callAiShort } from "@agenteschat/client/lib/call-ai";
import { fitSquares, raisedHands, screenOrder } from "@agenteschat/client/lib/call-grid";
import { callInvitees, INVITE_BUSY_KEY } from "@agenteschat/client/lib/call-invite";
import { rejoinIsOver } from "@agenteschat/client/lib/call-reconnect";
import { type CallSeatState, callSeats, seatedIn, whoDidNotPickUp } from "@agenteschat/client/lib/call-seat";
import { RING_EVERY_MS } from "@agenteschat/client/lib/call-sounds";
import { answerWithin, errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { ConversationSeat, useSeatFor } from "@agenteschat/client/lib/seat-context";
import { playSound } from "@agenteschat/client/lib/sounds";
import { mixHex } from "@agenteschat/ui/agent/engine";
import { useQueryClient } from "@tanstack/react-query";
import { useKeepAwake } from "expo-keep-awake";
import { LinearGradient } from "expo-linear-gradient";
import { useIsFocused } from "expo-router";
import { type ComponentProps, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AccessibilityInfo,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  Vibration,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LivePause } from "@/agent/live";
import { INACTIVE_GRACE_MS, useAppActive } from "@/lib/useAppActive";
import { useOrg } from "@/providers/org";
import { useRealtime } from "@/providers/realtime";
import {
  AgentAvatar,
  Button,
  CHROME_MAX_SCALE,
  ICON_BUTTON_SIZE,
  IconButton,
  Notice,
  PersonAvatar,
  Text,
  TextCap,
  useReducedMotion,
  useTheme,
  useToast,
  weights,
} from "@/ui";
import { closeToHome, goBack, router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { SHEET_TOP } from "@/ui/Sheet";
import { ThemeSchemeOverride } from "@/ui/theme";
import { CONTENT_MAX_SCALE } from "@/ui/type-scale";
import { openComputer } from "../computer/AgentComputerRow";
import { AgentFace, Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { leaveHeldScreens } from "../shared/hold-screen";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { pickOne, showActionSheet } from "../shared/PickerSheet";
import { usePersonPhoto } from "../shared/photo";
import { usePickerShown } from "../shared/sheet-up";
import { CallAiCard, useCallAiBefore } from "./CallAi";
import { CallElsewhere } from "./CallElsewhere";
import { CallWorkRow, CallWorkView, useStageWork } from "./CallWork";
import { CAPTIONS_H, Captions } from "./Captions";
import { useCallElsewhere, useCallPlace, useCallRing, useJoinCall, useStartCall } from "./entry";
import {
  CALL_END_WORDS,
  callClock,
  callDropOf,
  callDropWords,
  clockStart,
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
import { callPageCloses } from "./page";
import { CallControls, CallMark, CallPerson, CallTile, CallVideo, Clock, MicControl, RoundControl } from "./parts";
import { findWorkspace, useCall, useCalls, useCallsTakeGuests } from "./queries";
import { RecordingMark, useRecordingControl, useRecordingJoinNotice } from "./RecordingMark";
import { CallPages, type FaceAt, RingPage, useBigFace, useCallSky } from "./RingPage";
import { isCapturing, liveRecordingOf } from "./recording";
import { endRing, holdRing, isRinging, type RingHeard, takeRingAlong, useRing } from "./rings";
import { ScreenAgain, SharedScreen } from "./SharedScreen";
import { SoundControl } from "./SoundControl";
import {
  type CallSession,
  flipCamera,
  forgetCall,
  hereInCall,
  holdCallInFront,
  leaveCall,
  markActive,
  myHand,
  reconnectCall,
  setAgentCamera,
  setCamera,
  setCaptions,
  setDeafened,
  setHand,
  silence,
  useCallSession,
  useInCall,
} from "./session";
import { ringIsHere, ringIsOver } from "./system-ring";
import type { CallView } from "./types";

/** A tile in the people's strip under live work: room for the face, the name and the ring. */
const STRIP_TILE = 88;
/** Lower than this, the work or the screen has the stage alone: a small phone with large text and a notice over it. */
const STRIP_FROM = 240;

/** A face on the stage's "+N" tile. */
const MORE_FACE = 28;
/** A page at least this tall has room for the captions under the words, where they move nothing. */
const TALL_PAGE = 620;
/** My own camera beside whoever fills the page. */
const MINE = { width: 96, height: 128 };
/** An ordinary end stays this long before its page goes by itself, as over the lock screen (`LockedCall`). */
const ENDED_MS = 3_000;

/** Closes the call page, its place free at once: a call that rings as it goes opens another. */
const closePage = () => {
  callPageCloses();
  goBack();
};

/** Said aloud each time it changes, for who doesn't see the screen: a clock's own ticks never are. */
function useSaid(words: string) {
  useEffect(() => AccessibilityInfo.announceForAccessibility(words), [words]);
}

/**
 * A call, over everything (ADR 0297): it rings here (Decline, Answer), it is on and this phone may join it, this
 * phone is in it (the stage), or it ended. Pulled down, the call goes on and its bar over the pages brings it back.
 * `answer`: how many times Answer was pressed on its notification, each press an answer of its own.
 */
export function CallScreen(call: { callId: string; answer?: number }) {
  // A menu or a list over the call: the stage's faces and skies hold still under it, so the sheet slides in smoothly.
  const sheetUp = usePickerShown();
  return (
    <LivePause paused={sheetUp}>
      <CallPages>
        <CallNow {...call} />
      </CallPages>
    </LivePause>
  );
}

function CallNow({ callId, answer = 0 }: { callId: string; answer?: number }) {
  const session = useCallSession();
  const mine = session?.callId === callId ? session : null;
  const orgId = useOrgId();
  // Another workspace's ring: this one has no such call to ask about.
  const there = (useRing(callId)?.orgId ?? orgId) !== orgId;
  const elsewhere = useCallElsewhere(mine);
  // Opened there it goes to the call's own; left up as the app goes elsewhere, it never takes it back.
  const [goes] = useState(elsewhere);
  const call = useCall(there || elsewhere ? null : callId);
  const { ring, rings, called } = useCallRing(callId, call);
  /** It rang here last: once that stops it goes, never turning into "Join". */
  const rang = useRef(false);
  /** Answer was pressed on this ring's notification, also once put away here: never the answer to the call's next ring. */
  const answers = useRef(false);
  const pressed = useRef(0);
  /** Whom the call's page last showed alone, for the page of its end. */
  const alone = useRef<Alone | null>(null);
  if (answer !== pressed.current) {
    pressed.current = answer;
    answers.current = answer > 0;
  }
  const dir = useDirectory();
  useEffect(() => () => forgetCall(), []);
  useEffect(() => hereInCall(callId), [callId]);
  if (mine && mine.status !== "ended") {
    rang.current = false;
    answers.current = false;
    if (elsewhere) return <CallElsewhere session={mine} goes={goes} />;
    return (
      // The right hand's screen in here is the place its work in this conversation is on.
      <ConversationSeat
        orgId={orgId}
        channelId={mine.channelId}
        rightHandId={dir.agents.find(isRightHand)?.id}
        dm={call.data?.kind === "dm"}
      >
        <Stage session={mine} call={call.data} alone={alone} />
      </ConversationSeat>
    );
  }
  rang.current ||= rings || (answers.current && called);
  if (ring && rang.current)
    return <Ring ring={ring} over={!rings} there={there} answer={answers.current ? answer : 0} onOver={closePage} />;
  if (mine) return <Ended session={mine} call={call.data} elsewhere={elsewhere} alone={alone.current} />;
  if (call.isPending) return null;
  // Not mine to see (any more): a guest taken out while it rang, or whose call ended. The last answer stays in the cache.
  if (call.isError && rejoinIsOver(call.error)) return <Ended session={null} call={undefined} />;
  if (!call.data) return <LoadFailed onRetry={() => void call.refetch()} />;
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
  answer: number;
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
  const [answering, setAnswering] = useState(answer > 0);
  useEffect(() => {
    if (answer) setAnswering(true);
  }, [answer]);
  const [finding, setFinding] = useState(false);
  const { from, callId, channelId, ringId } = ring;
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
    void join(callId, channelId, "ring").finally(() => {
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
    ringIsOver(ringId);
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
  // Away, the call's end can't reach this screen, and Android goes on with the vibration by itself: the system's
  // notification rings meanwhile, or the repeated push. In a call, a ring whose screen was under it makes no sound over
  // people talking.
  const inCall = useInCall();
  const rings = useAppActive(INACTIVE_GRACE_MS) && !busy && focused && !inCall;
  useEffect(() => {
    if (rings) ringIsHere(ringId);
  }, [rings, ringId]);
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
    ringIsOver(ringId);
    declined.current = true;
    setAnswering(false);
    setDeclining(true);
    try {
      await answerWithin(calls.decline(ring.orgId, callId), JOIN_LIMIT_MS);
      endRing(ring);
    } catch (error) {
      declined.current = false;
      if (isRinging(ring)) failed.current(error);
    } finally {
      setDeclining(false);
    }
  };
  // From the press on, not once the call says so itself.
  const connecting = (answering || pending || finding) && !declining;
  const agent = from?.kind === "agent";
  // One of a workspace not on screen has the look its ring brought.
  const look = from && agent ? agentLook(dir.anyAgent(from.id) ?? from) : null;
  return (
    <RingPage
      agent={agent}
      color={look?.color}
      face={
        from
          ? (size) =>
              look ? (
                <AgentAvatar agent={look} size={size} />
              ) : known ? (
                <Face who={{ type: from.kind, id: from.id }} size={size} />
              ) : (
                <PersonAvatar name={name || "?"} size={size} photo={photo} />
              )
          : null
      }
      actions={
        <>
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
        </>
      }
    >
      <Text variant="display2" style={styles.centred}>
        {name || place || ring.orgName}
      </Text>
      {ring.reason ? (
        <Text maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.centred}>
          {ring.reason}
        </Text>
      ) : null}
      {connecting ? (
        <Text variant="callout" tone="muted" style={styles.centred} accessibilityLiveRegion="polite">
          {t("mobile.phoneCall.connecting")}
        </Text>
      ) : ring.reason && !there ? null : (
        <Text
          variant="callout"
          tone="muted"
          maxFontSizeMultiplier={ring.reason ? CHROME_MAX_SCALE : undefined}
          style={styles.centred}
        >
          {where
            ? t("mobile.phoneCall.ringingIn", { place: where })
            : t(there || channelId ? "mobile.phoneCall.ringing" : "call.guestName")}
        </Text>
      )}
    </RingPage>
  );
}

/**
 * A second on, a second off, over and over. An iPhone reads every number as a wait before its own fixed buzz, so the
 * same pattern buzzes there once a second.
 */
const RING_VIBRATION = [0, 1000, 1000];

/** Who a call this phone is out of is with, or was, where that is one other. */
const otherOf = (call: CallView | undefined, meId: string) => {
  const others = (call?.participants ?? []).filter((x) => x.kind !== "person" || x.id !== meId);
  return others.length === 1 ? (others[0] ?? null) : null;
};

/** What fills the page of a call this phone isn't in: the one other's face in their sky, or the call's own mark. */
function useWhole(who: { kind: "person" | "agent"; id: string } | null, saved?: string) {
  const dir = useDirectory();
  const agent = who?.kind === "agent";
  return {
    agent,
    color: agent ? agentLook(dir.anyAgent(who.id)).color : undefined,
    rings: false,
    face: (size: number) =>
      !who ? (
        <CallMark face={saved} size={size} />
      ) : agent ? (
        <AgentFace agentId={who.id} size={size} mode="idle" aura={false} />
      ) : (
        <Face who={{ type: "person", id: who.id }} size={size} />
      ),
  };
}

function Join({ call }: { call: CallView }) {
  const { t } = useTranslation();
  const place = useCallPlace(call.channelId, call.guest);
  const { join, pending } = useJoinCall();
  const meId = useMeId() ?? "";
  const count = seatedIn(call, meId).length;
  const recording = liveRecordingOf(call);
  return (
    <RingPage
      {...useWhole(call.kind === "dm" ? otherOf(call, meId) : null)}
      actions={
        <>
          <RoundControl icon="x" label={t("mobile.phoneCall.close")} onPress={closePage} />
          <RoundControl
            icon="call"
            label={t("mobile.phoneCall.joinCall")}
            on
            disabled={pending}
            onPress={() => void join(call.id, call.channelId)}
          />
        </>
      }
    >
      <Text variant="display2" numberOfLines={2} style={styles.centred}>
        {place}
      </Text>
      <Text variant="callout" tone="muted" style={styles.centred}>
        {pending ? t("mobile.phoneCall.connecting") : t("mobile.phoneCall.liveHere", { count })}
      </Text>
      {isCapturing(recording) ? <RecordingMark startedAt={recording.startedAt} /> : null}
    </RingPage>
  );
}

/** The one other person or agent who fills the call's page, and where their face is while it is drawn. */
interface Alone {
  kind: "person" | "agent";
  id: string;
  at: FaceAt | null;
}

/**
 * How the call ended, on the page it had: whom it was with where they were, why under their name, and what can be done
 * where its buttons stood. `elsewhere`: the call was of another workspace or account than the one on screen, which knows
 * nobody of it and can't join or start it.
 */
function Ended({
  session,
  call,
  elsewhere = false,
  alone = null,
}: {
  session: CallSession | null;
  call: CallView | undefined;
  elsewhere?: boolean;
  alone?: Alone | null;
}) {
  const { t } = useTranslation();
  const { join, pending: joining } = useJoinCall();
  const { start, pending: starting } = useStartCall();
  const end = session?.end ?? "ended";
  const failed = end === "failed";
  const moved = end === "moved";
  const dir = useDirectory();
  const meId = useMeId() ?? "";
  const { since } = callSeats(call, null, meId);
  const length = session ? callClock(Date.now() - clockStart({ since }, session.startedAt)) : null;
  /** Who a direct call rang and never got. */
  const rang = whoDidNotPickUp(call, meId);
  // Call again is what the line is for: a guest nobody can ring any more isn't named.
  const takesGuests = useCallsTakeGuests();
  const noAnswer = session && end === "ended" && !(rang?.guest && !takesGuests) ? rang : null;
  // An ordinary end says so and goes. What failed, or what the person has to know or may do something about, stays.
  const focused = useIsFocused();
  const ordinary = end === "left" || end === "ended";
  const goes = focused && !noAnswer && session !== null && ordinary;
  useEffect(() => {
    if (!goes) return;
    const gone = setTimeout(closePage, ENDED_MS);
    return () => clearTimeout(gone);
  }, [goes]);
  const who = elsewhere ? null : (noAnswer ?? alone ?? otherOf(call, meId));
  const whole = useWhole(who, session?.face);
  const place = useCallPlace(elsewhere ? undefined : (session ?? call)?.channelId, (session ?? call)?.guest);
  const name = (who && dir.nameOf({ type: who.kind, id: who.id })) || place || session?.name;
  const why = noAnswer
    ? t("call.ended.noAnswer", { name: dir.nameOf({ type: noAnswer.kind, id: noAnswer.id }) })
    : t(CALL_END_WORDS[end]);
  const more = failed
    ? t("mobile.phoneCall.failedText")
    : // Hung up while it rang: it had no length to tell.
      !ordinary || noAnswer || (rang && !since && end === "left")
      ? null
      : length
        ? t("mobile.phoneCall.endedLength", { time: length })
        : t("mobile.phoneCall.endedOther");
  const pending = joining || starting;
  const says = pending ? t("mobile.phoneCall.connecting") : why;
  useSaid(says);
  return (
    <RingPage
      {...whole}
      at={who && alone?.at}
      actions={
        <>
          <RoundControl icon="x" label={t("mobile.phoneCall.close")} onPress={closePage} />
          {(moved || failed || noAnswer) && session && !elsewhere ? (
            <RoundControl
              icon="call"
              label={t(noAnswer ? "call.ended.again" : moved ? "mobile.phoneCall.joinHere" : "call.problem.tryAgain")}
              on
              disabled={pending}
              // The one I started ended as I left it, alone in it: trying again starts it again.
              onPress={() =>
                void (noAnswer || (failed && session.started)
                  ? start(session.channelId, noAnswer?.guest ? noAnswer.id : undefined)
                  : join(session.callId, session.channelId))
              }
            />
          ) : null}
        </>
      }
    >
      {name ? (
        <Text variant="display2" style={styles.centred}>
          {name}
        </Text>
      ) : null}
      <View style={styles.why}>
        <Text variant={name ? "callout" : "display2"} tone={name ? "muted" : undefined} style={styles.centred}>
          {says}
        </Text>
        {more && !pending ? (
          <Text variant="subhead" tone="muted" style={styles.centred}>
            {more}
          </Text>
        ) : null}
      </View>
    </RingPage>
  );
}

/** The call this phone is in: who is there, captions, "Still here?", and the controls. */
function Stage({
  session,
  call,
  alone,
}: {
  session: CallSession;
  call: CallView | undefined;
  alone: RefObject<Alone | null>;
}) {
  const { t, i18n } = useTranslation();
  const { colors, scheme } = useTheme();
  const { fontScale } = useWindowDimensions();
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
  const focused = useIsFocused();
  useEffect(() => (focused ? holdCallInFront(session.callId) : undefined), [focused, session.callId]);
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
  // Only a table shows its contents on the phone's stage: a file of another kind is a row to open it by, over the people.
  const shownWork = useStageWork(useStageLinger(call));
  const work = shownWork?.kind === "spreadsheet" ? shownWork : null;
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
  // One other fills the page, as where the call rang; so do I while nobody else is here.
  const others = tiles.filter((x) => !x.me);
  const one = !work && !screen && others.length <= 1;
  const person = one ? (others[0] ?? tiles[0]) : undefined;
  const filmed = person?.camera === true;
  const mine = one && person?.me !== true ? tiles.find((x) => x.me && x.camera) : undefined;
  const [page, setPage] = useState({ width: 0, height: 0 });
  const [mainTop, setMainTop] = useState(SHEET_TOP + ICON_BUTTON_SIZE + SPACE[3]);
  const [mainTall, setMainTall] = useState(STRIP_FROM);
  const [faceAt, setFaceAt] = useState<number | null>(null);
  /** The face itself is drawn: a page short of room keeps the words alone. */
  const [faced, setFaced] = useState(true);
  const [wordsTall, setWordsTall] = useState(0);
  const { org } = useOrg();
  /** No camera, nor what More offers, until the call connects. */
  const joining = session.status === "connecting";
  const captions = session.captions ? session.captionLines : [];
  const captionsShown = captions.length > 0;
  // A soft sound as "Still here?" comes up.
  useEffect(() => {
    if (session.idle === "prompt") playSound("attention");
  }, [session.idle]);

  /** The line in place of the chat, for a guest, whose the conversation isn't. */
  const [chatNote, setChatNote] = useState(false);
  /** A card over the controls, which can't scroll as what is said at the page's top does. */
  const asks = tipFor !== null || chatNote || session.idle === "prompt";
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
    // Its room isn't drawn where its face fills the page.
    const actions = tileActions(tile, may)
      .filter((action) => action !== "camera" || !one)
      .map((action) => offer[action]);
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
  const dropWords = callDropWords(session.status, session.onHold);
  const drop = dropWords ? t(dropWords) : line.ringing ? t("call.ringing") : null;
  const count = t("call.people", { count: seated.length });
  useSaid(drop ?? count);
  const clock = <Clock from={clockStart(line, session.startedAt)} />;
  const captionsBox = captionsShown ? <Captions lines={captions} /> : null;
  // Under the words where the page is tall enough, so the face never moves as somebody is first quoted.
  const captionsUnder = one && page.height >= TALL_PAGE * fontScale;
  const faceSize = useBigFace(captionsShown && !captionsUnder);
  const color = person?.kind === "agent" ? agentLook(dir.anyAgent(person.id)).color : undefined;
  const middle = !filmed && faced && faceAt !== null ? mainTop + faceAt : null;
  useCallSky(
    !one || filmed ? null : faceAt === null || page.height === 0 ? undefined : (mainTop + faceAt) / page.height,
    color,
  );
  const { kind, id } = person ?? {};
  useEffect(() => {
    if (!kind || !id) alone.current = null;
    // The last one gone, nobody is left to show but me, a moment before the call ends.
    else if (id !== meId)
      alone.current = {
        kind,
        id,
        at: middle !== null && page.height > 0 ? { size: faceSize, middle, page: page.height } : null,
      };
  }, [alone, kind, id, meId, middle, faceSize, page.height]);
  const troubles = [
    session.status === "reconnecting" ? (
      <Trouble key="drop" icon="wifi">
        <Text variant="small" tone="ink2">
          <Text variant="small" style={styles.dropTitle}>
            {`${t("call.drop.title")} `}
            <Clock from={session.droppedAt ?? Date.now()} />
          </Text>
          {`  ${t("call.drop.body")}`}
        </Text>
      </Trouble>
    ) : session.status === "lost" ? (
      <Trouble
        key="drop"
        tone="danger"
        icon="wifi"
        action={{ label: t("call.problem.tryAgain"), onPress: reconnectCall }}
      >
        <Text variant="small" tone="ink2">
          <Text variant="small" style={styles.dropTitle}>
            {t("call.drop.lost")}
          </Text>
          {`  ${t("call.drop.lostBody")}`}
        </Text>
      </Trouble>
    ) : null,
    session.cameraStuck && session.camera ? (
      <Trouble key="link" tone="danger" icon="videoOff">
        {t("call.tile.cameraStuck")}
      </Trouble>
    ) : session.poorLink && session.status === "connected" ? (
      <Trouble key="link" icon="wifi">
        {t("call.tile.poorLink")}
      </Trouble>
    ) : null,
    session.micBlocked ? (
      <Trouble
        key="mic"
        tone="danger"
        icon="micOff"
        action={{ label: t("mobile.phoneCall.openSettings"), onPress: () => void Linking.openSettings() }}
      >
        {t("mobile.phoneCall.micBlocked")}
      </Trouble>
    ) : session.micTrouble && session.status === "connected" ? (
      <Trouble
        key="mic"
        tone="danger"
        icon="micOff"
        action={{ label: t("call.problem.tryAgain"), onPress: reconnectCall }}
      >
        <Text variant="small" tone="ink2">
          <Text variant="small" style={styles.dropTitle}>
            {t(`call.micTrouble.${session.micTrouble}`)}
          </Text>
          {`  ${t("mobile.phoneCall.micTroubleBody")}`}
        </Text>
      </Trouble>
    ) : null,
  ].filter((x) => x !== null);
  const tipTile = tipFor ? tiles.find((x) => x.kind === "agent" && x.id === tipFor) : undefined;
  const tipName = tipFor ? (dir.anyAgent(tipFor)?.name ?? "") : "";
  const backOn = new Intl.DateTimeFormat(i18n.language, { month: "long", day: "numeric", timeZone: "UTC" }).format(
    voiceBackOn(new Date()),
  );

  return (
    <ThemeSchemeOverride scheme={filmed ? "dark" : scheme}>
      {session.camera || screen || tiles.some((x) => x.camera) ? <Awake /> : null}
      <View
        style={[styles.stage, { paddingBottom: insets.bottom + SPACE[8] }]}
        onTouchStart={markActive}
        onLayout={({ nativeEvent: { layout } }) => setPage({ width: layout.width, height: layout.height })}
      >
        {filmed && person ? (
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            <CallVideo
              identity={person.identity}
              mirror={person.me && session.facing !== "environment"}
              width={page.width}
            />
            <LinearGradient colors={["#000000a6", "#00000000"]} style={styles.over} />
            <LinearGradient colors={["#00000000", "#000000b3", "#000000cc"]} style={styles.under} />
          </View>
        ) : null}
        <View style={styles.head}>
          <IconButton icon="chev" label={t("mobile.phoneCall.minimize")} onPress={closePage} />
          <View style={styles.title}>
            <TextCap max={CHROME_MAX_SCALE}>
              {/* Who fills the page has their name there, unless the page is their camera. */}
              {!person || filmed || call?.kind !== "dm" ? (
                <Text variant="title" numberOfLines={1} style={styles.centred}>
                  {place || session.name}
                </Text>
              ) : null}
              <View style={styles.subline}>
                {!person || filmed ? (
                  <Text variant="footnote" tone="muted" style={styles.centred}>
                    {drop ?? clock}
                    {drop || person ? null : ` · ${count}`}
                  </Text>
                ) : null}
                {isCapturing(recording) ? <RecordingMark startedAt={recording.startedAt} /> : null}
              </View>
            </TextCap>
          </View>
          <IconButton icon="members" label={t("call.page.people")} onPress={() => void people()} />
        </View>
        {troubles.length > 0 ? (
          // However large the text, it never pushes Leave off the page.
          <ScrollView style={styles.troubles} contentContainerStyle={styles.troublesInner} alwaysBounceVertical={false}>
            <TextCap max={CONTENT_MAX_SCALE}>{troubles}</TextCap>
          </ScrollView>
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
        {shownWork && !work ? <CallWorkRow work={shownWork} /> : null}
        <View
          // Who it is with, and what they do, stay in sight: what is said at the page's top scrolls sooner.
          style={[styles.main, one && !asks && { minHeight: Math.min(wordsTall, page.height / 3) }]}
          onLayout={({ nativeEvent: { layout } }) => {
            setMainTop(layout.y);
            setMainTall(layout.height);
          }}
        >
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
          {one ? (
            <>
              {person ? (
                <TextCap max={CONTENT_MAX_SCALE}>
                  <CallPerson
                    tile={person}
                    face={session.faces[person.identity]}
                    viewer={session.me}
                    still={reduced}
                    dropped={callDropOf(session.status)}
                    silenced={session.silenced.includes(person.identity)}
                    handPlace={hands.indexOf(person.identity) + 1}
                    drop={drop}
                    clock={clock}
                    size={faceSize}
                    filmed={
                      filmed && {
                        paddingRight: mine ? MINE.width + SPACE[2] : 0,
                        paddingBottom: captionsUnder && captionsShown ? CAPTIONS_H + SPACE[2] : 0,
                      }
                    }
                    // As much under them as there is over them: on the page's own middle, where the ring's stand,
                    // whatever is said at its top meanwhile.
                    room={mainTop - SPACE[3]}
                    onFace={(y, drawn, words) => {
                      setFaceAt(y);
                      setFaced(drawn);
                      setWordsTall(words);
                    }}
                    onWhy={explain}
                    onMenu={() => tileMenu(person)}
                    onWatch={watch}
                  />
                </TextCap>
              ) : null}
              {mine ? (
                <View
                  style={[styles.mine, captionsUnder && captionsShown && { bottom: CAPTIONS_H + SPACE[2] }]}
                  accessible
                  accessibilityLabel={t("mobile.phoneCall.you")}
                >
                  <CallVideo identity={mine.identity} mirror={session.facing !== "environment"} width={MINE.width} />
                </View>
              ) : null}
              {captionsUnder ? <View style={styles.captionsUnder}>{captionsBox}</View> : null}
            </>
          ) : work || screen ? (
            // The people in a strip under live work or a shared screen.
            mainTall < STRIP_FROM ? null : (
              <ScrollView
                horizontal
                style={styles.strip}
                contentContainerStyle={styles.stripInner}
                showsHorizontalScrollIndicator={false}
                accessibilityLabel={t("call.work.people")}
              >
                {tiles.map((tile) => tileOf(tile, STRIP_TILE))}
              </ScrollView>
            )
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
        {captionsUnder ? null : captionsBox}
        {tipFor && tipTile?.ai && !(voiceTip && tipTile.capped) ? (
          <CallAiCard agentId={tipFor} ai={tipTile.ai} onClose={() => setTipFor(null)} />
        ) : tipFor && tipTile?.capped ? (
          <Panel title={t("mobile.phoneCall.capTitle", { name: tipName })}>
            <Text variant="subhead" tone="muted">
              {t("mobile.phoneCall.capTip", { name: tipName, date: backOn })}
            </Text>
            <View style={styles.cardActions}>
              <Button variant="secondary" label={t("mobile.phoneCall.close")} onPress={() => setTipFor(null)} />
              <Button variant="primary" label={t("mobile.phoneCall.openChat")} onPress={openChat} />
            </View>
          </Panel>
        ) : chatNote ? (
          <Panel title={t("call.page.chat")}>
            <Text variant="subhead" tone="muted">
              {t("call.guestChat")}
            </Text>
            <Button variant="secondary" wide label={t("mobile.phoneCall.close")} onPress={() => setChatNote(false)} />
          </Panel>
        ) : session.idle === "prompt" ? (
          <Panel title={t("mobile.phoneCall.stillHereTitle")}>
            <Text variant="subhead" tone="muted">
              {t("mobile.phoneCall.stillHereText")}
            </Text>
            <Button variant="primary" wide label={t("mobile.phoneCall.stay")} onPress={markActive} />
          </Panel>
        ) : null}
        <CallControls>
          <MicControl session={session} />
          <RoundControl
            icon={session.camera ? "video" : "videoOff"}
            label={t("mobile.phoneCall.camera")}
            checked={session.camera}
            on={session.camera}
            disabled={joining}
            onPress={() => void camera()}
          />
          <SoundControl disabled={joining} />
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
              closePage();
            }}
          />
        </CallControls>
      </View>
    </ThemeSchemeOverride>
  );
}

/** The screen stays on while there is something on it to watch: never for voices alone. */
function Awake() {
  useKeepAwake();
  return null;
}

/** What troubles the call, on the page's own ground: the sky's stars never show through its words. */
function Trouble({ tone, ...props }: ComponentProps<typeof Notice>) {
  const { colors } = useTheme();
  const backgroundColor = tone === "danger" ? mixHex(colors.grouped, colors.danger, 0.09) : colors.grouped;
  return <Notice {...props} {...(tone && { tone })} style={[styles.trouble, { backgroundColor }]} />;
}

/** What the call asks or explains, over the controls. */
function Panel({ title, children }: { title: string; children: ReactNode }) {
  const { colors, shadows } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.raised, boxShadow: shadows.e2 }]}>
      <TextCap max={CONTENT_MAX_SCALE}>
        <Text variant="title">{title}</Text>
        {children}
      </TextCap>
    </View>
  );
}

const styles = StyleSheet.create({
  centred: { textAlign: "center" },
  why: { gap: SPACE[1] },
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
  trouble: { marginBottom: 0 },
  troubles: { flexGrow: 0, flexShrink: 1 },
  troublesInner: { gap: SPACE[3] },
  dropTitle: { fontWeight: weights.semibold },
  captionsUnder: { position: "absolute", left: 0, right: 0, bottom: 0 },
  mine: { position: "absolute", right: 0, bottom: 0, ...MINE, borderRadius: SPACE[4], overflow: "hidden" },
  // Under the head and the controls, whose words are read over any picture.
  over: { position: "absolute", top: 0, left: 0, right: 0, height: SPACE[8] * 4 },
  under: { position: "absolute", bottom: 0, left: 0, right: 0, height: SPACE[8] * 7 },
  // Over the stage: the floating elevation, whose ring is its edge.
  card: { borderRadius: SPACE[4], padding: SPACE[4], gap: SPACE[2] },
  cardActions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE[2] },
});
