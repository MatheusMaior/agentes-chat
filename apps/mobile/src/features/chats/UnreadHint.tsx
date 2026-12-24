import { type Span, scrollToReveal, unreadOutOfView } from "@agenteschat/client/lib/unread";
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, {
  type AnimatedRef,
  FadeIn,
  FadeOut,
  useAnimatedReaction,
  useScrollOffset,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Icon, Text, useReducedMotion } from "@/ui";
import { useColors } from "../shared/hooks";

/** Conversas' rows with an unread or a mention mark, by key, and who to tell when one comes or goes. */
interface UnreadRegistry {
  rows: Map<string, Spot>;
  heard: Set<() => void>;
}
const Registry = createContext<UnreadRegistry | null>(null);

export function UnreadRows({ children }: { children: ReactNode }) {
  const [registry] = useState<UnreadRegistry>(() => ({ rows: new Map(), heard: new Set() }));
  return <Registry.Provider value={registry}>{children}</Registry.Provider>;
}

/** A row of the list, found by the hint while it carries an unread mark (`hasUnreadMark`). */
export function UnreadSpot({ id, unread, children }: { id: string; unread: boolean; children: ReactNode }) {
  const registry = useContext(Registry);
  const ref = useRef<Spot>(null);
  useEffect(() => {
    const view = ref.current;
    if (!registry || !unread || !view) return;
    registry.rows.set(id, view);
    for (const tell of registry.heard) tell();
    return () => {
      if (registry.rows.get(id) === view) registry.rows.delete(id);
      for (const tell of registry.heard) tell();
    };
  }, [registry, id, unread]);
  return (
    <View ref={ref} collapsable={false}>
      {children}
    </View>
  );
}

type Edge = "above" | "below";
type Spot = ComponentRef<typeof View>;
type RowAt = Span & { id: string };

const placeOf = (view: Spot) =>
  new Promise<{ top: number; height: number }>((done) =>
    view.measureInWindow((_x, top, _w, height) => done({ top, height })),
  );

/**
 * "Não lidas ↓" over the list's foot while an unread conversation is wholly out of view below, "Não lidas ↑" under the
 * bar for one above, as the web's sidebar: a press scrolls the list to the closest one, a row's height in from the
 * edge; it opens nothing and counts nothing. `edges`: how much of the screen the bar and the tab bar cover.
 */
export function UnreadHint({
  scroll,
  edges,
}: {
  scroll: AnimatedRef<Animated.ScrollView>;
  edges: { top: number; bottom: number };
}) {
  const { t } = useTranslation();
  const c = useColors();
  const reduced = useReducedMotion();
  const registry = useContext(Registry);
  const offset = useScrollOffset(scroll);
  const box = useRef<Spot>(null);
  const [shown, setShown] = useState({ above: false, below: false });
  // One look at a time; asked again meanwhile, one more after it.
  const asked = useRef(0);
  const busy = useRef(false);

  const measure = useCallback(async () => {
    const screen = box.current;
    if (!registry || !screen) return null;
    const at = await placeOf(screen);
    const view = { top: at.top + edges.top, bottom: at.top + at.height - edges.bottom };
    const placed = await Promise.all(
      [...registry.rows].map(async ([id, row]): Promise<RowAt & { height: number }> => {
        const p = await placeOf(row);
        return { id, top: p.top, bottom: p.top + p.height, height: p.height };
      }),
    );
    // A row a closed section folds away has no height.
    const rows = placed.filter((r) => r.height > 0);
    return { view, ...unreadOutOfView(rows, view) };
  }, [registry, edges.top, edges.bottom]);

  const check = useCallback(async () => {
    asked.current++;
    if (busy.current) return;
    busy.current = true;
    let seen = -1;
    while (seen !== asked.current) {
      seen = asked.current;
      const found = await measure();
      if (found) {
        const above = found.above !== null;
        const below = found.below !== null;
        setShown((s) => (s.above === above && s.below === below ? s : { above, below }));
      }
    }
    busy.current = false;
  }, [measure]);

  useEffect(() => {
    if (!registry) return;
    registry.heard.add(check);
    void check();
    return () => {
      registry.heard.delete(check);
    };
  }, [registry, check]);
  // Looked at again for every 16 points the list moves, not every frame.
  useAnimatedReaction(
    () => Math.round(offset.get() / 16),
    (now, before) => {
      if (now !== before) scheduleOnRN(check);
    },
  );

  const go = async (edge: Edge) => {
    const found = await measure();
    const row = found?.[edge];
    if (!found || !row) return;
    scroll.current?.scrollTo({ y: offset.get() + scrollToReveal(row, found.view), animated: !reduced });
  };
  const hint = (edge: Edge) =>
    shown[edge] ? (
      <Animated.View
        key={edge}
        entering={reduced ? undefined : FadeIn.duration(150)}
        exiting={reduced ? undefined : FadeOut.duration(150)}
        style={[styles.place, edge === "below" ? { bottom: edges.bottom + GAP } : { top: edges.top + GAP }]}
      >
        <Pressable
          onPress={() => void go(edge)}
          accessibilityRole="button"
          accessibilityLabel={t(edge === "below" ? "shell.unreadHintNext" : "shell.unreadHintPrevious")}
          hitSlop={HIT}
          style={styles.hint}
        >
          <Icon name={edge === "below" ? "down" : "up"} size={12} color={c.muted} />
          <Text
            variant="caption"
            tone="muted"
            style={[styles.words, { textShadowColor: c.bg }]}
            maxFontSizeMultiplier={1.3}
          >
            {t("shell.unreadHint")}
          </Text>
        </Pressable>
      </Animated.View>
    ) : null;
  return (
    <View ref={box} pointerEvents="box-none" style={StyleSheet.absoluteFill} collapsable={false}>
      {hint("above")}
      {hint("below")}
    </View>
  );
}

/** Off the bar's and the tab bar's edge. */
const GAP = 8;
/** 24 tall: a finger's 44 around it. */
const HIT = { top: 10, bottom: 10, left: 8, right: 8 };

const styles = StyleSheet.create({
  place: { position: "absolute", alignSelf: "center" },
  hint: {
    height: 24,
    paddingHorizontal: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  words: { fontWeight: "600", textShadowRadius: 6, textShadowOffset: { width: 0, height: 0 } },
});
