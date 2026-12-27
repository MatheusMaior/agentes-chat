import { useUsageOverview } from "@agenteschat/client";
import { USAGE_PERIODS } from "@agenteschat/client/lib/person-usage";
import { posterAlt } from "@agenteschat/client/lib/usage-parts";
import { POSTER_SIZES, type PosterData, type PosterId, postersOf } from "@agenteschat/ui/usage/posters";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { useOrgId } from "@/providers/org";
import { Button, IconButton, useReducedMotion } from "@/ui";
import { goBack } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { ThemeSchemeOverride } from "@/ui/theme";
import { useNoCallBar } from "../calls/bar";
import { Dusk } from "./Dusk";
import { fitPoster } from "./logic";
import { usePosterImage } from "./pictures";
import { UsageShare, usePosterData } from "./UsageShare";

/** A picture draws itself in this long, and stays on screen for this long. */
const DRAW_MS = 2200;
const HOLD_MS = 6200;
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
/** A screen at least this tall for its width takes the picture made for a whole phone. */
const TALL = 1.95;

/**
 * The period told as a story (ADR 0296, addendum of 2026-12-23), the web's `UsageRecap` on the whole screen: its
 * pictures one after the other, each rising from the ground at night. A tap on the sides turns it.
 */
export function UsageRecap({ period: asked }: { period: string | undefined }) {
  const period = USAGE_PERIODS.find((p) => p === asked) ?? "last30";
  // The screen behind has it already.
  const view = useUsageOverview(useOrgId(), period, null).data;
  const data = usePosterData(view);
  useNoCallBar(true);
  const [sharing, setSharing] = useState<PosterId | null>(null);
  return (
    <View style={styles.screen}>
      <StatusBar hidden animated style="light" />
      {view && data ? (
        <>
          <ThemeSchemeOverride scheme="dark">
            <Story data={data} still={sharing !== null} onShare={setSharing} />
          </ThemeSchemeOverride>
          <UsageShare view={view} picture={sharing} onClose={() => setSharing(null)} />
        </>
      ) : null}
    </View>
  );
}

function Story({
  data,
  still,
  onShare,
}: {
  data: PosterData;
  /** Something is over it: it waits. */
  still: boolean;
  onShare: (id: PosterId) => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const window = useWindowDimensions();
  const scenes = useMemo(() => postersOf(data), [data]);
  const last = scenes.length - 1;
  // A new one on every turn, the first picture's own again too: its time starts over.
  const [turn, setTurn] = useState({ at: 0 });
  const { at } = turn;
  // The pictures drawn, or that couldn't be. Until the one turned to is, the one before stays, and no time runs.
  const [drawn, setDrawn] = useState<readonly PosterId[]>([]);
  const [shown, setShown] = useState<PosterId | null>(null);
  // Without motion nothing turns by itself.
  const [paused, setPaused] = useState(reduced);
  const played = useSharedValue(0);
  const place = useSharedValue(0);
  const ended = useRef(false);
  const id = scenes[at] ?? "city";
  if (shown !== id && drawn.includes(id)) setShown(id);

  const go = useCallback(
    (to: number) => {
      cancelAnimation(played);
      const next = Math.max(0, Math.min(last, to));
      played.value = 0;
      place.value = next;
      ended.current = false;
      setTurn({ at: next });
    },
    [last, played, place],
  );
  const over = useCallback(() => {
    if (turn.at < last) return go(turn.at + 1);
    ended.current = true;
    setPaused(true);
  }, [turn, last, go]);
  const waits = paused || still || shown !== id;
  useEffect(() => {
    if (waits) return;
    played.value = withTiming(1, { duration: HOLD_MS * (1 - played.value), easing: Easing.linear }, (done) => {
      if (done) scheduleOnRN(over);
    });
    return () => cancelAnimation(played);
  }, [waits, played, over]);
  const onDrawn = useCallback(
    (scene: PosterId, there: boolean) =>
      setDrawn((all) => (there ? [...all, scene] : all.filter((other) => other !== scene))),
    [],
  );
  const toggle = () => {
    if (paused && ended.current) go(0);
    setPaused((p) => !p);
  };

  const format = window.height / window.width >= TALL ? "tall" : "story";
  const box =
    format === "tall"
      ? { width: window.width, height: window.height }
      : fitPoster(POSTER_SIZES.story, window.width, window.height);
  return (
    <View style={styles.fill}>
      <View
        style={styles.stage}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={posterAlt(t, data, id)}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => go(at + (e.nativeEvent.actionName === "increment" ? 1 : -1))}
      >
        {/* The next one is drawn while this one plays. */}
        {scenes.map((scene, i) =>
          scene === shown || i === at || i === at + 1 ? (
            <Scene
              key={scene}
              id={scene}
              now={scene === shown}
              draws={i !== at + 1 || shown === id}
              onDrawn={onDrawn}
              data={data}
              format={format}
              box={box}
            />
          ) : null,
        )}
      </View>
      <Pressable style={[styles.side, styles.before]} onPress={() => go(at - 1)} aria-hidden />
      <Pressable style={[styles.side, styles.after]} onPress={() => go(at + 1)} aria-hidden />
      <View style={[styles.top, { top: insets.top + SPACE[2] }]} pointerEvents="box-none">
        <View style={styles.bars} aria-hidden>
          {scenes.map((scene, i) => (
            <Bar key={scene} i={i} place={place} played={played} />
          ))}
        </View>
        <View style={styles.keys} pointerEvents="box-none">
          <IconButton
            icon={paused ? "play" : "pause"}
            small
            label={t(paused ? "usageShare.play" : "usageShare.pause")}
            onPress={toggle}
          />
          <IconButton icon="x" small label={t("mobile.common.close")} onPress={() => goBack()} />
        </View>
      </View>
      <View style={[styles.foot, { bottom: insets.bottom + SPACE[4] }]} pointerEvents="box-none">
        <View>
          <Button variant="primary" size="sm" label={t("usageShare.shareThis")} onPress={() => onShare(id)} />
        </View>
      </View>
    </View>
  );
}

/** One picture, rising from its own empty ground once it is on screen. */
function Scene({
  id,
  now,
  draws,
  onDrawn,
  data,
  format,
  box,
}: {
  id: PosterId;
  /** On screen. */
  now: boolean;
  /** Its turn to be drawn. */
  draws: boolean;
  onDrawn: (id: PosterId, there: boolean) => void;
  data: PosterData;
  format: "tall" | "story";
  box: { width: number; height: number };
}) {
  const reduced = useReducedMotion();
  const look = { night: true, workspace: true, names: true, cost: false };
  const wide = Math.min(POSTER_SIZES[format].w, box.width * 3);
  const ground = usePosterImage(draws && !reduced ? { id, format, data, look: { ...look, reveal: 0 } } : null, wide);
  const whole = usePosterImage(draws ? { id, format, data, look } : null, wide);
  const k = useSharedValue(reduced ? 1 : 0);
  const ready = whole !== undefined && (reduced || ground !== undefined);
  useEffect(() => {
    if (!ready) return;
    onDrawn(id, true);
    return () => onDrawn(id, false);
  }, [ready, id, onDrawn]);
  useEffect(() => {
    if (now) k.value = withTiming(1, { duration: DRAW_MS, easing: EASE_OUT });
  }, [now, k]);
  return now ? <Dusk before={ground} after={whole} k={k} up {...box} /> : null;
}

/** Whole when its picture is over, empty while its turn is to come; read where the clock runs, so a turn never flickers. */
function Bar({ i, place, played }: { i: number; place: SharedValue<number>; played: SharedValue<number> }) {
  const style = useAnimatedStyle(() => ({
    width: `${(i < place.value ? 1 : i === place.value ? played.value : 0) * 100}%`,
  }));
  return (
    <View style={styles.bar}>
      <Animated.View style={[styles.filled, style]} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#07080f" },
  fill: { flex: 1 },
  stage: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  side: { position: "absolute", top: 0, bottom: 0 },
  before: { left: 0, width: "36%" },
  after: { right: 0, width: "64%" },
  top: { position: "absolute", left: 16, right: 16, gap: 8 },
  bars: { flexDirection: "row", gap: 4 },
  bar: { flex: 1, height: 3, backgroundColor: "rgba(255, 255, 255, 0.3)" },
  filled: { height: 3, backgroundColor: "#ffffff" },
  keys: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  foot: { position: "absolute", left: 16, right: 16, alignItems: "center" },
});
