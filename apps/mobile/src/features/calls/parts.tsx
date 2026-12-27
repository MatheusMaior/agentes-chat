import { refusesComputer, useDesktopStatus } from "@agenteschat/client";
import { CALL_AI_ICON, callAiSilent } from "@agenteschat/client/lib/call-ai";
import { NAME_WAIT_MS } from "@agenteschat/client/lib/call-card";
import { cameraSceneMeta } from "@agenteschat/ui/camera/catalog";
import type { OfficeView } from "@agenteschat/ui/camera/office";
import { Image } from "expo-image";
import type { TFunction } from "i18next";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { RippleSky } from "@/sky/Sky";
import {
  Button,
  CHROME_MAX_SCALE,
  Icon,
  type IconName,
  InkOrbit,
  InlineIcon,
  LineIcon,
  Pressable,
  PressScale,
  Text,
  TextCap,
  useReducedMotion,
  useTheme,
} from "@/ui";
import { withAlpha } from "@/ui/palette";
import { SPACE } from "@/ui/rhythm";
import { AgentFace, Face } from "../shared/Face";
import { useDirectory, useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { AgentCamera, reactionFace } from "./AgentCamera";
import { HandChip, HandFace } from "./hand";
import { callClock, chipText, faceGaze, gazeOf, nameMarks, rippleModeOf, type Tile, tileRing } from "./logic";
import type { VideoName } from "./room-sfu";
import { type CallSession, type FaceState, setMic, videoOf, watchVideo } from "./session";

/** A round call control: 56 across, its words under it. */
export const CONTROL = 56;
/** One long word ("Lautsprecher") among five controls with large text gets smaller, never broken: down to this. */
const LABEL_MIN_SCALE = 0.6;
/** Narrower than this (the strip), a tile has no room for what they do under the name: its mark alone, in the corner. */
const WORDS_FROM = 120;
/** A reaction plays on an agent's face this long (the web's run 1 to 3 s). */
const REACTION_MS = 2000;
/** Picked up, the camera fades in this long over the sky the tile rang on. */
const ARRIVE_MS = 300;
const ARRIVES = FadeIn.duration(ARRIVE_MS);

/**
 * A face with rings going out from it while it rings, as on the web; still with reduced motion. The rings take the
 * face's corners: an agent's body has its small bottom-left one.
 */
export function RingingFace({
  agent,
  size,
  rings = true,
  color,
  children,
}: {
  agent: boolean;
  size: number;
  rings?: boolean;
  /** The rings', where an outline's own wouldn't be seen on what is behind them. */
  color?: string;
  children: ReactNode;
}) {
  const still = useReducedMotion();
  return (
    <View style={{ width: size, height: size }}>
      {rings && !still ? (
        <>
          <RingOut delay={0} size={size} agent={agent} color={color} />
          <RingOut delay={600} size={size} agent={agent} color={color} />
        </>
      ) : null}
      {children}
    </View>
  );
}

function RingOut({
  delay,
  size,
  agent,
  color,
}: {
  delay: number;
  size: number;
  agent: boolean;
  color: string | undefined;
}) {
  const { colors } = useTheme();
  const k = useSharedValue(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: started once, as it mounts.
  useEffect(() => {
    k.value = withDelay(delay, withRepeat(withTiming(1, { duration: 2000, easing: Easing.out(Easing.cubic) }), -1));
  }, []);
  const style = useAnimatedStyle(() => ({ opacity: 0.7 * (1 - k.value), transform: [{ scale: 1 + 0.45 * k.value }] }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.ringOut,
        { borderColor: color ?? colors.outline, borderRadius: size * 0.3 },
        agent && { borderBottomLeftRadius: size * 0.09 },
        style,
      ]}
    />
  );
}

/**
 * A call control. One that turns something on and off keeps one label, the thing's name ("Microphone"), and says which
 * it is in `checked`: a screen reader hears a switch. Its circle is filled while `on`, what the person should notice:
 * the loudspeaker on, the microphone off. Red (`danger`) for leaving.
 */
export function RoundControl({
  icon,
  label,
  hint,
  checked,
  on = false,
  danger = false,
  disabled = false,
  onPress,
}: {
  icon: IconName;
  label: string;
  /** Read after its label by a screen reader, where the label alone doesn't say what a press does. */
  hint?: string;
  checked?: boolean;
  on?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const fill = danger ? colors.danger : on ? colors.ink : colors.tonal;
  const ink = danger || on ? colors.bg : colors.ink;
  return (
    <View style={styles.control}>
      <PressScale
        onPress={onPress}
        disabled={disabled}
        accessibilityRole={checked === undefined ? "button" : "switch"}
        accessibilityLabel={label}
        accessibilityHint={hint}
        accessibilityState={{ ...(checked === undefined ? { selected: on } : { checked }), disabled }}
        style={[styles.circle, { backgroundColor: fill, opacity: disabled ? 0.5 : 1 }]}
        contentStyle={styles.center}
      >
        <Icon name={icon} size={24} color={ink} />
      </PressScale>
      <Text
        variant="caption"
        tone="muted"
        numberOfLines={label.includes(" ") ? 2 : 1}
        adjustsFontSizeToFit
        minimumFontScale={LABEL_MIN_SCALE}
        style={styles.controlLabel}
      >
        {label}
      </Text>
    </View>
  );
}

/** The call's controls, in their one place on every page of it: no farther apart than a thumb goes, on a wide one too. */
export const CallControls = ({ children }: { children: ReactNode }) => <View style={styles.controls}>{children}</View>;

/** The face of a call that has no one other's to show: the one it saved of whom it is with, or the call's own mark. */
export function CallMark({ face, size }: { face?: string | undefined; size: number }) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.callMark, { width: size, height: size, borderRadius: size * 0.3, backgroundColor: colors.raised }]}
    >
      {face ? (
        <Image source={face} style={StyleSheet.absoluteFill} />
      ) : (
        <Icon name="call" size={size * 0.4} color={colors.ink} />
      )}
    </View>
  );
}

/** My microphone, which turns off and on from the first moment, connected or not. */
export function MicControl({ session: { mic, micBlocked } }: { session: CallSession }) {
  const { t } = useTranslation();
  return (
    <RoundControl
      icon={mic ? "mic" : "micOff"}
      label={t("mobile.phoneCall.microphone")}
      checked={mic}
      on={!mic}
      disabled={micBlocked}
      onPress={() => void setMic(!mic)}
    />
  );
}

/** The time since `from`, as words: its own piece, so a second drawn draws nothing else again. */
export function Clock({ from }: { from: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return callClock(Math.max(0, now - from));
}

/** A person's camera in a tile, or their screen, drawn by the call's video library (loaded with the call). */
export function CallVideo({
  identity,
  name = "camera",
  mirror = false,
  width,
  onShape,
}: {
  identity: string;
  name?: VideoName;
  mirror?: boolean;
  width: number;
  /** Its width over its height, once its first picture is in and whenever it changes. */
  onShape?: (shape: number) => void;
}) {
  useEffect(() => watchVideo(identity, width, name), [identity, width, name]);
  const source = videoOf(identity, name);
  if (!source) return null;
  const { RTCView } = require("@livekit/react-native-webrtc") as typeof import("@livekit/react-native-webrtc");
  return (
    <RTCView
      streamURL={source.streamURL}
      style={StyleSheet.absoluteFill}
      objectFit={name === "screen" ? "contain" : "cover"}
      mirror={mirror}
      onDimensionsChange={onShape && (({ nativeEvent: e }) => e.height > 0 && onShape(e.width / e.height))}
    />
  );
}

/**
 * An agent's shared screen as its computer's state says: whether a tap may open that computer, once known (someone who
 * sees it through this call alone has no page to open), and whether it is hidden for the agent's other work.
 */
export function useWatchable(agentId: string, shares: boolean) {
  const status = useDesktopStatus(useOrgId(), agentId, { enabled: shares });
  return {
    mayOpen: shares && status.isFetched && !refusesComputer(status),
    // Not a last share's answer, which stays here past the refusal that ended it.
    busy: shares && status.isSuccess && status.isFetchedAfterMount && status.data.reason === "busy_elsewhere",
  };
}

interface Seen {
  tile: Tile;
  face: FaceState | undefined;
  /** This phone's own identity in the call. */
  viewer: string;
  /** Reduced motion: faces keep their eyes and gaze, never a smile that comes and goes. */
  still: boolean;
  /** This phone lost the call's connection: the face dims while it reconnects. */
  dropped?: "trying" | "lost" | undefined;
  /** Turned down on this phone only ("Mute for me"). */
  silenced?: boolean;
  /** Its raised hand's place in the line of hands (0: none). */
  handPlace?: number;
  /** What stops an agent pressed, its AI or its voice time (`voice`): its explanation opens. */
  onWhy: (agentId: string, voice?: boolean) => void;
  /** A long press: what can be done to them (the web's ⋯). */
  onMenu?: () => void;
  /** An agent showing its screen: a tap opens its computer. */
  onWatch: (agentId: string) => void;
}

/** Someone in the call as this phone knows them now, in a tile or filling the page: their look, their words, their press. */
function useSeen({ tile, face, viewer, still, dropped, silenced = false, handPlace = 0, onWhy, onMenu }: Seen) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const agent = tile.kind === "agent" ? dir.anyAgent(tile.id) : undefined;
  const known = tile.me ? t("mobile.phoneCall.you") : dir.nameOf({ type: tile.kind, id: tile.id });
  const name = known || t(tile.kind === "agent" ? "channel.unknownAgent" : "channel.unknownPerson");
  // A name still on its way: a bar holds its place, until it stays unknown.
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (known) return;
    const timer = setTimeout(() => setLate(true), NAME_WAIT_MS);
    return () => clearTimeout(timer);
  }, [known]);
  const naming = !known && !late;
  const chip = chipText(t, tile, viewer, (id) => dir.nameOf({ type: "person", id }), i18n.language);
  const opens = useWatchable(tile.id, tile.kind === "agent" && tile.screen).mayOpen;
  const down = dropped ?? (tile.chip === "reconnecting" || tile.chip === "connecting" ? "trying" : undefined);
  const now = Date.now();
  const why = tile.chip === "ai" ? tile.ai : null;
  const hand =
    tile.hand !== null
      ? handPlace
        ? t("call.tile.handPlace", { name, place: handPlace })
        : t("call.tile.handRaised", { name })
      : null;
  const { micOff, weak, cameraOn } = nameMarks(tile);
  const reacting = !still && face?.reaction && now - face.reaction.at < REACTION_MS ? face.reaction.id : undefined;
  return {
    look: agent ? agentLook(agent) : null,
    cameraScene: agent?.cameraScene,
    name,
    naming,
    chip,
    opens,
    down,
    why,
    hand,
    micOff,
    weak,
    cameraOn,
    // It answers nobody here: it follows nobody either.
    gaze: face && !callAiSilent(tile.ai) ? gazeOf(face.gaze, viewer, tile.identity) : undefined,
    expression: reactionFace(reacting) ?? (!still && face && face.happyUntil > now ? "happy" : undefined),
    nodKey: still ? undefined : face?.nodAt,
    press: {
      accessibilityLabel: [
        !naming && name,
        silenced && t("call.tile.mutedForYou"),
        weak && t("call.tile.weakLink", { name }),
        micOff && t("call.micOff"),
        cameraOn && t("call.roster.camera"),
        hand,
        chip,
        dropped && t(dropped === "trying" ? "call.reconnecting" : "call.drop.lost"),
      ]
        .filter(Boolean)
        .join(", "),
      accessibilityActions: onMenu ? [{ name: "longpress", label: t("call.tile.actions", { name }) }] : undefined,
      onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
        if (e.nativeEvent.actionName === "longpress") onMenu?.();
      },
      ...(why && !opens && { onPress: () => onWhy(tile.id), accessibilityRole: "button" as const }),
      onLongPress: onMenu,
    },
  } as const;
}

/**
 * One tile of the call: a person's camera or face, an agent's live face looking where its worker says, the name and
 * its chip under it, a ring while speaking, and the marks: a person's microphone off, an agent's voice used up for the
 * month (a tap explains it). An agent whose AI can't answer says why in the chip, and a tap on it explains.
 */
export function CallTile({
  t,
  width,
  office = null,
  backCamera = false,
  ...seen
}: Seen & {
  t: TFunction;
  /** This phone films with its back camera: its own tile isn't mirrored as a selfie view is. */
  backCamera?: boolean;
  /** Its desk in a shared office, when it sits in one. */
  office?: OfficeView | null;
  width: number;
}) {
  const { tile, still, silenced, handPlace, onWhy, onMenu, onWatch } = seen;
  const { colors, scheme } = useTheme();
  const { look, name, naming, chip, opens, down, why, hand, micOff, weak, cameraOn, gaze, expression, nodKey, ...is } =
    useSeen(seen);
  const { controlledBy } = tile;
  // The agent's own tone: its colour's name ("sky", "violet") is no colour React Native draws as ours.
  const ring = tileRing(tile.speaking, tile.hand !== null, look?.color, scheme === "dark", colors);
  const size = Math.round(width * 0.4);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const onCamera = tile.agentCamera;
  const ringing = tile.chip === "ringing";
  // Picked up: the camera fades in over the sky it rang on.
  const [rang, setRang] = useState(ringing);
  if (ringing && !rang) setRang(true);
  const arriving = rang && !ringing;
  useEffect(() => {
    if (!arriving) return;
    const timer = setTimeout(() => setRang(false), ARRIVE_MS);
    return () => clearTimeout(timer);
  }, [arriving]);
  const scene = cameraSceneMeta(tile.scene) ?? cameraSceneMeta(is.cameraScene);
  const small = width < WORDS_FROM;
  const mark = controlledBy ? (
    <Face who={{ type: "person", id: controlledBy }} size={16} live={false} />
  ) : tile.atWork ? (
    <InkOrbit size={12} />
  ) : tile.chip === "sharing" ? (
    <Icon name="laptop" size={16} color={colors.muted} />
  ) : why ? (
    <Icon name={CALL_AI_ICON[why.code]} size={16} color={colors.amberInk} />
  ) : null;
  return (
    <Pressable
      accessible={!opens}
      {...is.press}
      onLayout={(e) => setBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
      style={[styles.tile, { width, minHeight: width, borderColor: ring, backgroundColor: colors.raised }]}
    >
      {look && !tile.camera && (!onCamera || arriving) ? (
        <RippleSky color={look.color} mode={rippleModeOf(tile)} style={StyleSheet.absoluteFill} />
      ) : null}
      {onCamera && tile.kind === "agent" ? (
        <Animated.View entering={arriving && !still ? ARRIVES : undefined} style={StyleSheet.absoluteFill}>
          <AgentCamera
            agentId={tile.id}
            scene={scene?.id ?? "office"}
            width={box.width}
            height={box.height}
            thinking={tile.chip === "thinking"}
            gaze={gaze}
            expression={expression}
            handUp={tile.hand !== null}
            color={look?.color}
            office={office}
            nodKey={nodKey}
          />
        </Animated.View>
      ) : null}
      <View style={[styles.faceRoom, (tile.chip === "connecting" || down) && styles.waiting]}>
        {tile.camera ? (
          <CallVideo identity={tile.identity} mirror={tile.me && !backCamera} width={width} />
        ) : onCamera ? null : (
          <RingingFace agent={tile.kind === "agent"} size={size} rings={ringing}>
            {tile.kind === "agent" ? (
              <HandFace up={tile.hand !== null} color={look?.color} size={size}>
                <AgentFace
                  agentId={tile.id}
                  size={size}
                  mode={tile.atWork ? "think" : "idle"}
                  aura={tile.atWork}
                  gaze={faceGaze(tile.hand !== null, tile.speaking, gaze)}
                  expression={expression}
                  nodKey={nodKey}
                />
              </HandFace>
            ) : (
              <Face who={{ type: "person", id: tile.id }} size={size} />
            )}
          </RingingFace>
        )}
      </View>
      {down ? (
        <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
          {down === "trying" ? <InkOrbit size={24} /> : <Icon name="wifi" size={24} color={colors.muted} />}
        </View>
      ) : null}
      <TextCap max={CHROME_MAX_SCALE}>
        <View
          style={[styles.words, onCamera && [styles.wordsOnCamera, { backgroundColor: withAlpha(colors.bg, 0.86) }]]}
        >
          <Text variant="label" numberOfLines={2}>
            {silenced ? <InlineIcon name="mute" variant="label" color={colors.muted} /> : null}
            {weak ? <InlineIcon name="wifi" variant="label" color={colors.muted} /> : null}
            {micOff ? <InlineIcon name="micOff" variant="label" color={colors.muted} /> : null}
            {cameraOn ? <InlineIcon name="video" variant="label" color={colors.muted} /> : null}
            {naming ? <View style={[styles.naming, { backgroundColor: colors.plate }]} /> : name}
          </Text>
          {chip && !small ? (
            <View style={styles.chip}>
              {mark}
              <Text variant="caption" tone="muted" numberOfLines={2} style={styles.chipWords}>
                {chip}
              </Text>
            </View>
          ) : null}
        </View>
      </TextCap>
      {hand ? (
        <View style={styles.hand}>
          <HandChip
            place={handPlace || undefined}
            color={tile.kind === "agent" ? look?.color : undefined}
            label={hand}
          />
        </View>
      ) : null}
      {small && mark && !(tile.capped && !micOff) ? (
        <View
          style={[styles.corner, onCamera && [styles.cornerOnCamera, { backgroundColor: withAlpha(colors.bg, 0.86) }]]}
        >
          {mark}
        </View>
      ) : null}
      {tile.capped && !micOff ? (
        <PressScale
          onPress={() => onWhy(tile.id, true)}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.phoneCall.capMark", { name })}
          style={[styles.mark, { backgroundColor: colors.bg }]}
          contentStyle={styles.center}
          hitSlop={SPACE[3]}
        >
          <Icon name="micOff" size={16} color={colors.amberInk} />
        </PressScale>
      ) : null}
      {opens ? (
        // The whole tile opens the agent's computer, as its screen shares in a person's call do on the web.
        <PressScale
          onPress={() => onWatch(tile.id)}
          accessibilityRole="button"
          accessibilityLabel={[name, hand, chip, t("mobile.phoneCall.watchScreen", { name })]
            .filter(Boolean)
            .join(", ")}
          accessibilityActions={is.press.accessibilityActions}
          onAccessibilityAction={is.press.onAccessibilityAction}
          onLongPress={onMenu}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </Pressable>
  );
}

/**
 * The one other person or agent of a call, who fills its page: their face in the sky the page draws, their name and what
 * happens under it, as where the call rang (`RingPage`) and as Android draws it over the lock screen.
 */
export function CallPerson({
  drop,
  clock,
  size,
  room,
  filmed,
  onFace,
  ...seen
}: Seen & {
  /** The call's own trouble, in place of what they do: connecting, reconnecting. */
  drop: string | null;
  /** The clock, while nothing else is to say. */
  clock: ReactNode;
  size: number;
  /** Kept free under them, so they stand on the middle of more than their own place. */
  room: number;
  /** Their camera is the page: their name at its foot, clear of what else stands there, and no face over the picture. */
  filmed: false | { paddingRight: number; paddingBottom: number };
  /**
   * Where the middle of the face is, or of the words where they have no room for it (`drawn`), from this view's top,
   * and how tall the words are.
   */
  onFace: (y: number, drawn: boolean, words: number) => void;
}) {
  const { t } = useTranslation();
  const { tile, handPlace, onWhy, onWatch } = seen;
  const { colors, scheme } = useTheme();
  const { look, name, naming, chip, opens, down, why, hand, micOff, weak, gaze, expression, nodKey, press } =
    useSeen(seen);
  const { controlledBy } = tile;
  // On a small phone with large text the room under them gives way before their words do.
  const [place, setPlace] = useState(0);
  const [tall, setTall] = useState(0);
  // Where a notice in large text leaves no room for both, who it is and what happens come before their face.
  const faced = size + SPACE[4] * 3;
  const [words, setWords] = useState(0);
  const face = place === 0 || words + faced <= place;
  const under = place > 0 && tall > 0 ? Math.max(0, Math.min(room, place - tall)) : room;
  const says =
    drop ??
    (tile.chip === "thinking" && !controlledBy
      ? t("mobile.phoneCall.thinking", { name })
      : (chip ?? (tile.speaking && !tile.me ? t("mobile.phoneCall.speaking", { name }) : null)));
  const marks = (
    <>
      {weak ? <LineIcon name="wifi" variant="callout" size={16} color={colors.muted} /> : null}
      {micOff ? <LineIcon name="micOff" variant="callout" size={16} color={colors.muted} /> : null}
    </>
  );
  const raised = hand ? (
    <HandChip place={handPlace || undefined} color={tile.kind === "agent" ? look?.color : undefined} label={hand} />
  ) : null;
  if (filmed)
    return (
      <Pressable {...press} style={[styles.filmed, filmed]}>
        {raised}
        <View style={styles.says}>
          {marks}
          <Text variant="callout" style={styles.chipWords}>
            {naming ? "" : name}
          </Text>
        </View>
      </Pressable>
    );
  return (
    <ScrollView
      alwaysBounceVertical={false}
      focusable={false}
      showsVerticalScrollIndicator={false}
      onLayout={(e) => setPlace(e.nativeEvent.layout.height)}
      contentContainerStyle={[styles.person, { paddingBottom: under }]}
    >
      <Pressable
        {...press}
        {...(opens && {
          onPress: () => onWatch(tile.id),
          accessibilityRole: "button" as const,
          accessibilityHint: t("mobile.phoneCall.watchScreen", { name }),
        })}
        onLayout={({ nativeEvent: { layout } }) => {
          setTall(layout.height);
          const said = layout.height - (face ? faced : 0);
          setWords(said);
          onFace(layout.y + (face ? SPACE[4] + size / 2 : layout.height / 2), face, said);
        }}
        style={styles.who}
      >
        {face ? (
          <View style={[styles.bigFace, down && styles.waiting]}>
            <RingingFace
              agent={tile.kind === "agent"}
              size={size}
              rings={tile.chip === "ringing"}
              // An outline's gray is all but the tone of the sky behind it.
              color={scheme === "dark" ? colors.ink : colors.muted}
            >
              {tile.kind === "agent" ? (
                <HandFace up={tile.hand !== null} color={look?.color} size={size}>
                  <AgentFace
                    agentId={tile.id}
                    size={size}
                    mode={tile.atWork ? "think" : "idle"}
                    aura={false}
                    gaze={faceGaze(tile.hand !== null, tile.speaking, gaze)}
                    expression={expression}
                    nodKey={nodKey}
                  />
                </HandFace>
              ) : (
                <Face who={{ type: "person", id: tile.id }} size={size} />
              )}
            </RingingFace>
          </View>
        ) : null}
        <Text variant="display2" style={styles.centred}>
          {naming ? <View style={[styles.naming, { backgroundColor: colors.plate }]} /> : name}
        </Text>
        <View style={styles.says}>
          {marks}
          {controlledBy ? (
            <Face who={{ type: "person", id: controlledBy }} size={16} live={false} />
          ) : why ? (
            <LineIcon name={CALL_AI_ICON[why.code]} variant="callout" size={16} color={colors.amberInk} />
          ) : null}
          <Text variant="callout" tone="muted" style={[styles.centred, styles.chipWords, styles.clock]}>
            {says ?? clock}
          </Text>
        </View>
      </Pressable>
      {raised}
      {tile.capped ? (
        <Button
          size="sm"
          variant="secondary"
          icon="micOff"
          label={t("mobile.phoneCall.capMark", { name })}
          onPress={() => onWhy(tile.id, true)}
        />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  controls: { flexDirection: "row", width: "100%", maxWidth: 420, alignSelf: "center" },
  control: { flex: 1, minWidth: 0, alignItems: "center", gap: SPACE[1] },
  circle: { width: CONTROL, height: CONTROL, borderRadius: CONTROL / 2, overflow: "hidden" },
  center: { alignItems: "center", justifyContent: "center" },
  controlLabel: { textAlign: "center" },
  callMark: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
  tile: {
    borderRadius: SPACE[4],
    // Always 2 wide, only its colour changes: a tile never moves as someone starts speaking.
    borderWidth: 2,
    overflow: "hidden",
    padding: SPACE[3],
    justifyContent: "space-between",
  },
  faceRoom: { flex: 1, alignItems: "center", justifyContent: "center" },
  waiting: { opacity: 0.5 },
  // The ring's own column (`RingPage`), so nothing moves as it is answered.
  person: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: SPACE[4], paddingHorizontal: SPACE[2] },
  who: { alignItems: "center", gap: SPACE[4] },
  filmed: { flex: 1, alignItems: "flex-start", justifyContent: "flex-end", gap: SPACE[2] },
  bigFace: { marginVertical: SPACE[4] },
  centred: { textAlign: "center" },
  clock: { fontVariant: ["tabular-nums"] },
  says: { flexDirection: "row", alignItems: "flex-start", justifyContent: "center", gap: SPACE[2] },
  ringOut: { ...StyleSheet.absoluteFill, borderWidth: 2 },
  words: { gap: SPACE[1] },
  // Over a camera's room, the name on a plate of the page's color, so it reads on any room.
  wordsOnCamera: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    paddingHorizontal: SPACE[2],
    paddingVertical: SPACE[1],
    borderRadius: SPACE[2],
  },
  naming: { width: SPACE[8] * 2, height: SPACE[3], borderRadius: SPACE[1] },
  chip: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  chipWords: { flexShrink: 1 },
  mark: {
    position: "absolute",
    top: SPACE[2],
    right: SPACE[2],
    width: SPACE[8],
    height: SPACE[8],
    borderRadius: SPACE[4],
  },
  corner: { position: "absolute", top: SPACE[2], right: SPACE[2] },
  cornerOnCamera: { padding: SPACE[1], borderRadius: SPACE[2] },
  hand: { position: "absolute", top: SPACE[2], left: SPACE[2] },
});
