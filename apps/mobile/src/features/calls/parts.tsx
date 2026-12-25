import { refusesComputer, useDesktopStatus } from "@agenteschat/client";
import { CALL_AI_ICON, callAiSilent } from "@agenteschat/client/lib/call-ai";
import { NAME_WAIT_MS } from "@agenteschat/client/lib/call-card";
import { cameraSceneMeta } from "@agenteschat/ui/camera/catalog";
import type { OfficeView } from "@agenteschat/ui/camera/office";
import type { TFunction } from "i18next";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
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
  Icon,
  type IconName,
  InkOrbit,
  InlineIcon,
  Pressable,
  PressScale,
  Text,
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
import { chipText, faceGaze, gazeOf, nameMarks, rippleModeOf, type Tile, tileRing } from "./logic";
import type { VideoName } from "./room-sfu";
import { type FaceState, videoOf, watchVideo } from "./session";

/** A round call control: 56 across, its words under it; on while `on` (it keeps its plate), red for leaving. */
export const CONTROL = 56;
/** Narrower than this (the strip), a tile says why an AI can't answer with its icon alone: the words are a press away. */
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
  style,
  children,
}: {
  agent: boolean;
  size: number;
  rings?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const still = useReducedMotion();
  return (
    <View style={[{ width: size, height: size }, style]}>
      {rings && !still ? (
        <>
          <RingOut delay={0} size={size} agent={agent} />
          <RingOut delay={600} size={size} agent={agent} />
        </>
      ) : null}
      {children}
    </View>
  );
}

function RingOut({ delay, size, agent }: { delay: number; size: number; agent: boolean }) {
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
        { borderColor: colors.outline, borderRadius: size * 0.3 },
        agent && { borderBottomLeftRadius: size * 0.09 },
        style,
      ]}
    />
  );
}

export function RoundControl({
  icon,
  label,
  on = false,
  danger = false,
  disabled = false,
  onPress,
}: {
  icon: IconName;
  label: string;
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
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: on, disabled }}
        style={[styles.circle, { backgroundColor: fill, opacity: disabled ? 0.5 : 1 }]}
        contentStyle={styles.center}
      >
        <Icon name={icon} size={24} color={ink} />
      </PressScale>
      <Text variant="caption" tone="muted" numberOfLines={2} style={styles.controlLabel}>
        {label}
      </Text>
    </View>
  );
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

/**
 * One tile of the call: a person's camera or face, an agent's live face looking where its worker says, the name and
 * its chip under it, a ring while speaking, and the marks: a person's microphone off, an agent's voice used up for the
 * month (a tap explains it). An agent whose AI can't answer says why in the chip, and a tap on it explains.
 */
export function CallTile({
  t,
  tile,
  width,
  face,
  viewer,
  still,
  dropped,
  silenced = false,
  onWhy,
  onMenu,
  onWatch,
  handPlace = 0,
  office = null,
  backCamera = false,
}: {
  t: TFunction;
  tile: Tile;
  /** This phone films with its back camera: its own tile isn't mirrored as a selfie view is. */
  backCamera?: boolean;
  /** Its raised hand's place in the line of hands (0: none). */
  handPlace?: number;
  /** Its desk in a shared office, when it sits in one. */
  office?: OfficeView | null;
  width: number;
  face: FaceState | undefined;
  viewer: string;
  /** Reduced motion: faces keep their eyes and gaze, never a smile that comes and goes. */
  still: boolean;
  /** This phone lost the call's connection: the tile dims under the loader while it reconnects, a mark once it gave up. */
  dropped?: "trying" | "lost";
  /** Turned down on this phone only ("Mute for me"). */
  silenced?: boolean;
  /** What stops an agent pressed, its AI or its voice time (`voice`): its explanation opens. */
  onWhy: (agentId: string, voice?: boolean) => void;
  /** A long press: what can be done to them (the web's ⋯). */
  onMenu?: () => void;
  /** An agent showing its screen: a tap opens its computer. */
  onWatch: (agentId: string) => void;
}) {
  const { colors, scheme } = useTheme();
  const { language } = useTranslation().i18n;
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
  const chip = chipText(t, tile, viewer, (id) => dir.nameOf({ type: "person", id }), language);
  const { controlledBy } = tile;
  const opens = useWatchable(tile.id, tile.kind === "agent" && tile.screen).mayOpen;
  const down = dropped ?? (tile.chip === "reconnecting" || tile.chip === "connecting" ? "trying" : undefined);
  const look = agent ? agentLook(agent) : null;
  // The agent's own tone: its colour's name ("sky", "violet") is no colour React Native draws as ours.
  const ring = tileRing(tile.speaking, tile.hand !== null, look?.color, scheme === "dark", colors);
  const size = Math.round(width * 0.4);
  const now = Date.now();
  const why = tile.chip === "ai" ? tile.ai : null;
  // It answers nobody here: it follows nobody either.
  const gaze = face && !callAiSilent(tile.ai) ? gazeOf(face.gaze, viewer, tile.identity) : undefined;
  const hand =
    tile.hand !== null
      ? handPlace
        ? t("call.tile.handPlace", { name, place: handPlace })
        : t("call.tile.handRaised", { name })
      : null;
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
  const { micOff, weak, cameraOn } = nameMarks(tile);
  const scene = cameraSceneMeta(tile.scene) ?? cameraSceneMeta(agent?.cameraScene);
  const reacting = !still && face?.reaction && now - face.reaction.at < REACTION_MS ? face.reaction.id : undefined;
  const expression = reactionFace(reacting) ?? (!still && face && face.happyUntil > now ? "happy" : undefined);
  return (
    <Pressable
      accessible={!opens}
      accessibilityLabel={[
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
        .join(", ")}
      accessibilityActions={onMenu ? [{ name: "longpress", label: t("call.tile.actions", { name }) }] : undefined}
      onAccessibilityAction={(e) => e.nativeEvent.actionName === "longpress" && onMenu?.()}
      {...(why && !opens && { onPress: () => onWhy(tile.id), accessibilityRole: "button" as const })}
      onLongPress={onMenu}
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
            nodKey={still ? undefined : face?.nodAt}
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
                  nodKey={still ? undefined : face?.nodAt}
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
      <View style={[styles.words, onCamera && [styles.wordsOnCamera, { backgroundColor: withAlpha(colors.bg, 0.86) }]]}>
        <Text variant="label" numberOfLines={2}>
          {silenced ? <InlineIcon name="mute" variant="label" color={colors.muted} /> : null}
          {weak ? <InlineIcon name="wifi" variant="label" color={colors.muted} /> : null}
          {micOff ? <InlineIcon name="micOff" variant="label" color={colors.muted} /> : null}
          {cameraOn ? <InlineIcon name="video" variant="label" color={colors.muted} /> : null}
          {naming ? <View style={[styles.naming, { backgroundColor: colors.plate }]} /> : name}
        </Text>
        {chip ? (
          <View style={styles.chip}>
            {controlledBy ? (
              <Face who={{ type: "person", id: controlledBy }} size={16} live={false} />
            ) : tile.atWork ? (
              <InkOrbit size={12} />
            ) : tile.chip === "sharing" ? (
              <Icon name="laptop" size={16} color={colors.muted} />
            ) : why ? (
              <Icon name={CALL_AI_ICON[why.code]} size={16} color={colors.amberInk} />
            ) : null}
            {why && !controlledBy && width < WORDS_FROM ? null : (
              <Text variant="caption" tone="muted" numberOfLines={2} style={styles.chipWords}>
                {chip}
              </Text>
            )}
          </View>
        ) : null}
      </View>
      {hand ? (
        <View style={styles.hand}>
          <HandChip
            place={handPlace || undefined}
            color={tile.kind === "agent" ? look?.color : undefined}
            label={hand}
          />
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
          accessibilityActions={onMenu ? [{ name: "longpress", label: t("call.tile.actions", { name }) }] : undefined}
          onAccessibilityAction={(e) => e.nativeEvent.actionName === "longpress" && onMenu?.()}
          onLongPress={onMenu}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  control: { flex: 1, minWidth: 0, alignItems: "center", gap: SPACE[1] },
  circle: { width: CONTROL, height: CONTROL, borderRadius: CONTROL / 2, overflow: "hidden" },
  center: { alignItems: "center", justifyContent: "center" },
  controlLabel: { textAlign: "center" },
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
  hand: { position: "absolute", top: SPACE[2], left: SPACE[2] },
});
