import { gradientOf } from "@agenteschat/ui/agent/engine";
import type { TFunction } from "i18next";
import { StyleSheet, View } from "react-native";
import { RippleSky } from "@/sky/Sky";
import { Icon, type IconName, InkOrbit, PressScale, Text, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { AgentFace, Face } from "../shared/Face";
import { useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { gazeOf, rippleModeOf, type Tile } from "./logic";
import { type FaceState, videoOf } from "./session";

/** A round call control: 56 across, its words under it; on while `on` (it keeps its plate), red for leaving. */
export const CONTROL = 56;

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

/** A person's camera in a tile, drawn by the call's video library (loaded with the call). */
function CallVideo({ identity, mirror }: { identity: string; mirror: boolean }) {
  const track = videoOf(identity);
  if (!track) return null;
  const { VideoView } = require("@livekit/react-native") as typeof import("@livekit/react-native");
  return <VideoView videoTrack={track} style={StyleSheet.absoluteFill} objectFit="cover" mirror={mirror} />;
}

/** What a tile says under the name: an agent's state, someone ringing or still joining. */
export function chipText(t: TFunction, tile: Tile, name: string): string | null {
  if (!tile.chip) return null;
  if (tile.chip === "joining") return t("mobile.phoneCall.chip.joining", { name });
  return t(`mobile.phoneCall.chip.${tile.chip}`);
}

/**
 * One tile of the call: a person's camera or face, an agent's live face looking where its worker says, the name and
 * its chip under it, a ring while speaking, and the marks: a person's microphone off, an agent's voice used up for the
 * month (a tap explains it).
 */
export function CallTile({
  t,
  tile,
  width,
  face,
  viewer,
  still,
  dropped,
  onCapped,
}: {
  t: TFunction;
  tile: Tile;
  width: number;
  face: FaceState | undefined;
  viewer: string;
  /** Reduced motion: faces keep their eyes and gaze, never a smile that comes and goes. */
  still: boolean;
  /** This phone lost the call's connection: the tile dims under the loader while it reconnects, a mark once it gave up. */
  dropped?: "trying" | "lost";
  onCapped: (agentId: string) => void;
}) {
  const { colors } = useTheme();
  const dir = useDirectory();
  const agent = tile.kind === "agent" ? dir.anyAgent(tile.id) : undefined;
  const name = tile.me
    ? t("mobile.phoneCall.you")
    : (tile.kind === "agent" ? agent?.name : dir.memberById.get(tile.id)?.name) || t("channel.unknownPerson");
  const chip = chipText(t, tile, name);
  const look = agent ? agentLook(agent) : null;
  // The agent's own tone: its colour's name ("sky", "violet") is no colour React Native draws as ours.
  const ring = tile.speaking ? (look ? gradientOf(look.color)[0] : colors.ink) : colors.line;
  const size = Math.round(width * 0.4);
  const now = Date.now();
  const gaze = face ? gazeOf(face.gaze, viewer, tile.identity) : undefined;
  return (
    <View
      accessible
      accessibilityLabel={[name, chip, dropped && t(dropped === "trying" ? "call.reconnecting" : "call.drop.lost")]
        .filter(Boolean)
        .join(", ")}
      style={[styles.tile, { width, minHeight: width, borderColor: ring, backgroundColor: colors.raised }]}
    >
      {look && !tile.camera ? (
        <RippleSky color={look.color} mode={rippleModeOf(tile)} style={StyleSheet.absoluteFill} />
      ) : null}
      <View style={[styles.faceRoom, (tile.chip === "joining" || dropped) && styles.joining]}>
        {tile.camera ? (
          <CallVideo identity={tile.identity} mirror={tile.me} />
        ) : tile.kind === "agent" ? (
          <AgentFace
            agentId={tile.id}
            size={size}
            mode={tile.chip === "thinking" ? "think" : "idle"}
            aura={false}
            gaze={gaze}
            expression={!still && face && face.happyUntil > now ? "happy" : undefined}
          />
        ) : (
          <Face who={{ type: "person", id: tile.id }} size={size} />
        )}
      </View>
      {dropped ? (
        <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
          {dropped === "trying" ? <InkOrbit size={24} /> : <Icon name="wifi" size={24} color={colors.muted} />}
        </View>
      ) : null}
      <View style={styles.words}>
        <Text variant="label" numberOfLines={2}>
          {name}
        </Text>
        {chip ? (
          <View style={styles.chip}>
            {tile.chip === "thinking" ? <InkOrbit size={12} /> : null}
            <Text variant="caption" tone="muted" numberOfLines={2} style={styles.chipWords}>
              {chip}
            </Text>
          </View>
        ) : null}
      </View>
      {tile.muted ? (
        <View style={[styles.mark, styles.center, { backgroundColor: colors.bg }]}>
          <Icon name="micOff" size={16} color={colors.muted} />
        </View>
      ) : tile.capped ? (
        <PressScale
          onPress={() => onCapped(tile.id)}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.phoneCall.capMark", { name })}
          style={[styles.mark, { backgroundColor: colors.bg }]}
          contentStyle={styles.center}
          hitSlop={SPACE[3]}
        >
          <Icon name="micOff" size={16} color={colors.amberInk} />
        </PressScale>
      ) : null}
    </View>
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
  joining: { opacity: 0.5 },
  words: { gap: SPACE[1] },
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
});
