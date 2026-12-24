import { desktopStatusState, PICTURE_WORKING_MS, previewGivesUp, useDesktopStatus } from "@agenteschat/client";
import { DEFAULT_DESKTOP } from "@agenteschat/client/lib/screen-view";
import { useIsFocused } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { INACTIVE_GRACE_MS, useAppActive } from "@/lib/useAppActive";
import { LineIcon, PictureEdge, PressScale, Text, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { Cover } from "../computer/Cover";
import { ScreenWatch } from "../computer/ScreenWatch";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { chipText, type Tile } from "./logic";
import { CallVideo } from "./parts";
import { videoOf } from "./session";

const RADIUS = SPACE[3];

/**
 * A screen shared in the call, in the stage's main place: whole and in its own shape, with who shares it under the
 * picture, never on it. An agent's is its computer's live view, which a tap opens; one this person can't watch says so
 * to the stage (`onGone`).
 */
export function SharedScreen({
  tile,
  viewer,
  onWatch,
  onGone,
}: {
  tile: Tile;
  /** This phone's own identity in the call. */
  viewer: string;
  onWatch: (agentId: string) => void;
  onGone: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const dir = useDirectory();
  const name =
    dir.nameOf({ type: tile.kind, id: tile.id }) ||
    t(tile.kind === "agent" ? "channel.unknownAgent" : "channel.unknownPerson");
  const front = useAppActive(INACTIVE_GRACE_MS);
  const focused = useIsFocused();
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [words, setWords] = useState(0);
  const [shape, setShape] = useState(DEFAULT_DESKTOP.width / DEFAULT_DESKTOP.height);
  const width = Math.max(0, Math.floor(Math.min(room.width, (room.height - words) * shape)));
  return (
    <View
      style={styles.room}
      onLayout={({ nativeEvent: { layout } }) => setRoom({ width: layout.width, height: layout.height })}
    >
      <View style={[styles.picture, { width, aspectRatio: shape, backgroundColor: colors.sunken }]}>
        {tile.kind === "agent" ? (
          <>
            <ScreenWatch
              agentId={tile.id}
              connect={front && focused}
              onState={(state) => previewGivesUp(state) && onGone()}
              onShape={setShape}
              radius={RADIUS}
              style={{ width }}
            />
            <PressScale
              onPress={() => onWatch(tile.id)}
              accessibilityRole="button"
              accessibilityLabel={t("mobile.phoneCall.watchScreen", { name })}
              style={StyleSheet.absoluteFill}
            />
          </>
        ) : (
          <>
            <CallVideo identity={tile.identity} name="screen" width={width} onShape={setShape} />
            <PictureEdge radius={RADIUS} />
            {videoOf(tile.identity, "screen") ? null : <Cover fill spinner text={t("devices.screen.opening")} />}
          </>
        )}
      </View>
      <View style={styles.who} onLayout={(e) => setWords(e.nativeEvent.layout.height)}>
        <Text variant="label" numberOfLines={2} style={styles.words}>
          {name}
        </Text>
        <View style={styles.sharing}>
          <LineIcon variant="caption" name={tile.controlledBy ? "person" : "laptop"} size={16} color={colors.muted} />
          <Text variant="caption" tone="muted" style={styles.words}>
            {chipText(t, { ...tile, chip: "sharing" }, name, viewer, (id) => dir.nameOf({ type: "person", id }))}
          </Text>
        </View>
      </View>
    </View>
  );
}

/**
 * An agent's shared screen this phone couldn't show, out of the stage: its computer is asked for, which wakes it as the
 * web's call does, and `onBack` says it can show now though it couldn't a moment ago.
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
  }, [shows]);
  return null;
}

const styles = StyleSheet.create({
  room: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center" },
  picture: { borderRadius: RADIUS, overflow: "hidden" },
  who: { maxWidth: "100%", alignItems: "center", gap: SPACE[1], paddingTop: SPACE[2] },
  sharing: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[1] },
  words: { flexShrink: 1, textAlign: "center" },
});
