import { desktopStatusState, PICTURE_WORKING_MS, previewGivesUp, useDesktopStatus } from "@agenteschat/client";
import { DEFAULT_DESKTOP } from "@agenteschat/client/lib/screen-view";
import { useIsFocused } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { INACTIVE_GRACE_MS, useAppActive } from "@/lib/useAppActive";
import { CHROME_MAX_SCALE, LineIcon, PictureEdge, Text, TextCap, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { Cover } from "../computer/Cover";
import { ScreenWatch } from "../computer/ScreenWatch";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { chipText, type Tile } from "./logic";
import { CallVideo, useWatchable } from "./parts";
import { videoOf } from "./session";
import { ZoomScreen } from "./ZoomScreen";

const RADIUS = SPACE[3];
/** How long a screen that should show but didn't is left before it is tried again, out of sight. */
const AGAIN_MS = 10_000;

/**
 * A screen shared in the call, in the stage's main place: whole and in its own shape, with who shares it under the
 * picture, never on it. It zooms for this person alone. An agent's is its computer's live view, which a tap opens for
 * who may open that computer (`useWatchable`); it says to the stage when its picture is up (`onLive`), and that this
 * person can't watch it (`onGone`). `opening`: not in the main place yet, it opens over
 * the same room out of sight and out of reach, so its picture is there the moment it shows.
 */
export function SharedScreen({
  tile,
  viewer,
  opening = false,
  onWatch,
  onLive,
  onGone,
}: {
  tile: Tile;
  /** This phone's own identity in the call. */
  viewer: string;
  opening?: boolean;
  onWatch: (agentId: string) => void;
  onLive: () => void;
  onGone: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const dir = useDirectory();
  const name =
    dir.nameOf({ type: tile.kind, id: tile.id }) ||
    t(tile.kind === "agent" ? "channel.unknownAgent" : "channel.unknownPerson");
  const { mayOpen, busy } = useWatchable(tile.id, tile.kind === "agent");
  const gone = useRef(onGone);
  gone.current = onGone;
  // Hidden for the agent's other work: the tiles have the stage at once, not after the stream has tried again.
  useEffect(() => {
    if (busy) gone.current();
  }, [busy]);
  const front = useAppActive(INACTIVE_GRACE_MS);
  const focused = useIsFocused();
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [words, setWords] = useState(0);
  const [shape, setShape] = useState(DEFAULT_DESKTOP.width / DEFAULT_DESKTOP.height);
  const width = Math.max(0, Math.floor(Math.min(room.width, (room.height - words) * shape)));
  const size = { width, height: width / shape };
  return (
    <View
      style={opening ? styles.opening : styles.room}
      pointerEvents={opening ? "none" : undefined}
      accessibilityElementsHidden={opening}
      importantForAccessibility={opening ? "no-hide-descendants" : undefined}
      onLayout={({ nativeEvent: { layout } }) => setRoom({ width: layout.width, height: layout.height })}
    >
      <View style={[styles.picture, { width, aspectRatio: shape, backgroundColor: colors.sunken }]}>
        {tile.kind === "agent" ? (
          <ZoomScreen
            size={size}
            shape={shape}
            label={mayOpen ? t("mobile.phoneCall.watchScreen", { name }) : `${name}, ${t("call.roster.screen")}`}
            onPress={mayOpen ? () => onWatch(tile.id) : undefined}
          >
            <ScreenWatch
              agentId={tile.id}
              connect={front && focused}
              onState={(state) => {
                if (state === "live") onLive();
                else if (previewGivesUp(state)) onGone();
              }}
              onShape={setShape}
              radius={RADIUS}
              style={{ width }}
            />
          </ZoomScreen>
        ) : (
          <>
            <ZoomScreen size={size} shape={shape} label={`${name}, ${t("call.roster.screen")}`}>
              <CallVideo identity={tile.identity} name="screen" width={width} onShape={setShape} />
            </ZoomScreen>
            <PictureEdge radius={RADIUS} />
            {videoOf(tile.identity, "screen") ? null : <Cover fill spinner text={t("devices.screen.opening")} />}
          </>
        )}
      </View>
      <TextCap max={CHROME_MAX_SCALE}>
        <View style={styles.who} onLayout={(e) => setWords(e.nativeEvent.layout.height)}>
          <Text variant="label" numberOfLines={2} style={styles.words}>
            {name}
          </Text>
          <View style={styles.sharing}>
            <LineIcon variant="caption" name={tile.controlledBy ? "person" : "laptop"} size={16} color={colors.muted} />
            <Text variant="caption" tone="muted" style={styles.words}>
              {chipText(t, { ...tile, chip: "sharing" }, viewer, (id) => dir.nameOf({ type: "person", id }))}
            </Text>
          </View>
        </View>
      </TextCap>
    </View>
  );
}

/**
 * An agent's shared screen this phone couldn't show, out of the stage: its computer is asked for, which wakes it as the
 * web's call does, and `onBack` says it can show now though it couldn't a moment ago, or tries it again now and then
 * where nothing says why it didn't (as many people watched it as its computer takes).
 */
export function ScreenAgain({ agentId, onBack }: { agentId: string; onBack: () => void }) {
  const meId = useMeId() ?? "";
  const status = useDesktopStatus(useOrgId(), agentId, { wake: true, poll: PICTURE_WORKING_MS });
  const shows = status.isFetchedAfterMount
    ? status.isSuccess && status.data.running && desktopStatusState(status.data, meId) === null
    : null;
  const before = useRef(shows);
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    if (before.current === false && shows) back.current();
    before.current = shows;
    if (!shows) return;
    const again = setTimeout(() => back.current(), AGAIN_MS);
    return () => clearTimeout(again);
  }, [shows]);
  return null;
}

const styles = StyleSheet.create({
  room: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  // Laid out at its full size, never a point wide: the page draws its picture before it is seen.
  opening: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", opacity: 0 },
  picture: { borderRadius: RADIUS, overflow: "hidden" },
  who: { maxWidth: "100%", alignItems: "center", gap: SPACE[1], paddingTop: SPACE[2] },
  sharing: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[1] },
  words: { flexShrink: 1, textAlign: "center" },
});
