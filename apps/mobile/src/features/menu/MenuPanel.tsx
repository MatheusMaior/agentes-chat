import { LinearGradient } from "expo-linear-gradient";
import { memo, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedRef, useAnimatedStyle, useScrollOffset } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { haptics, IconButton, LivePause, Text, useTheme, WorkspaceSky } from "@/ui";
import { ICON_BUTTON_SIZE } from "@/ui/IconButton";
import { router } from "@/ui/navigation";
import { withAlpha } from "@/ui/palette";
import { SPACE } from "@/ui/rhythm";
import { weights } from "@/ui/type-scale";
import { progress } from "./logic";
import { MenuFoot, useMenuFootHeight } from "./MenuFoot";
import { FOLD_MS, PlaceRows, type Unfold } from "./PlaceRows";
import { Lagged, PANEL_X, type Way } from "./rows";
import { WorkspaceRows } from "./WorkspaceRows";

const ANDROID = Platform.OS === "android";
/** The home's own sky goes on behind the menu, a little under it and gone by the places. */
const SKY = { height: 300, strength: 0.8, fade: 0.05 } as const;
/** The words go out of sight under the status bar over the list's first points up. */
const COVER_IN = 24;
/** The rows take their lag by their place in the column; the foot comes last. */
const PLACES_AT = 4;
const FOOT_AT = 9;
/** Closed for good (not only on its way): at its top again, "More" folded. */
const RESET_MS = 400;

/**
 * What stands under the home (ADR 0035, addendum of 2026-12-22): the workspaces, the places of the one you are in, and
 * you at the foot, each following the home a little behind the one above. The sky behind the first ones is the home's.
 */
export const MenuPanel = memo(function MenuPanel({
  x,
  width,
  under,
  awake,
  open,
  live,
  onPick,
  close,
}: Way & {
  /** How far the home's rounded corners let this be seen past its own width: what is drawn edge to edge goes on there. */
  under: number;
  awake: SharedValue<boolean>;
  open: boolean;
  /** A finger may open it: it reads what it shows. Before that nothing is asked and no sky is drawn. */
  live: boolean;
  onPick: () => void;
  close: () => void;
}) {
  const { colors, reducedMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const foot = useMenuFootHeight();
  const list = useAnimatedRef<Animated.ScrollView>();
  const y = useScrollOffset(list);
  const [unfold, setUnfold] = useState<Unfold>("closed");
  const sizes = useRef({ list: 0, content: 0, more: 0 });
  const unfolding = useRef(false);

  const onUnfold = () => {
    haptics.light();
    if (unfold === "open") {
      // Up to where the list ends without them, while they fade.
      const { list: seen, content, more } = sizes.current;
      list.current?.scrollTo({ y: Math.max(0, content - more - seen), animated: !reducedMotion });
      setUnfold("closing");
    } else {
      unfolding.current = true;
      setUnfold("open");
    }
  };
  useEffect(() => {
    if (unfold !== "closing") return;
    const timer = setTimeout(() => setUnfold("closed"), FOLD_MS);
    return () => clearTimeout(timer);
  }, [unfold]);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => {
      setUnfold("closed");
      list.current?.scrollTo({ y: 0, animated: false });
    }, RESET_MS);
    return () => clearTimeout(timer);
  }, [open, list]);

  const sky = useAnimatedStyle(() => ({ opacity: SKY.strength * progress(x.get(), width) }));
  const cover = useAnimatedStyle(() => ({ opacity: Math.max(0, Math.min(1, y.get() / COVER_IN)) }));
  const top = insets.top + SPACE[2];
  return (
    <View style={[styles.panel, { width, backgroundColor: colors.bg }]}>
      <Animated.View pointerEvents="none" style={[styles.sky, { right: -under }, sky]}>
        {live ? (
          <LivePause paused={!open}>
            <WorkspaceSky fade={SKY.fade} style={StyleSheet.absoluteFill} />
          </LivePause>
        ) : null}
      </Animated.View>
      <Animated.ScrollView
        ref={list}
        style={styles.fill}
        contentContainerStyle={{
          paddingTop: top,
          paddingBottom: foot + SPACE[2],
          paddingHorizontal: PANEL_X,
        }}
        contentInsetAdjustmentBehavior="never"
        showsVerticalScrollIndicator={false}
        // The status bar's tap is the home's list's.
        scrollsToTop={false}
        onLayout={(e) => {
          sizes.current.list = e.nativeEvent.layout.height;
        }}
        onContentSizeChange={(_, height) => {
          sizes.current.content = height;
          if (!unfolding.current) return;
          unfolding.current = false;
          list.current?.scrollToEnd({ animated: !reducedMotion });
        }}
      >
        <Lagged x={x} width={width} lag={0}>
          <Head />
        </Lagged>
        <WorkspaceRows
          x={x}
          width={width}
          lag={1}
          awake={awake}
          open={open}
          live={live}
          onPick={onPick}
          close={close}
        />
        <View style={styles.between} />
        <PlaceRows
          x={x}
          width={width}
          lag={PLACES_AT}
          live={live}
          close={close}
          unfold={unfold}
          onUnfold={onUnfold}
          onMoreLayout={(e) => {
            sizes.current.more = e.nativeEvent.layout.height;
          }}
        />
      </Animated.ScrollView>
      <Animated.View pointerEvents="none" style={[styles.cover, { right: -under, height: top + COVER_IN }, cover]}>
        <LinearGradient
          colors={[colors.bg, colors.bg, withAlpha(colors.bg, 0)]}
          locations={[0, insets.top / (top + COVER_IN), 1]}
          style={styles.fill}
        />
      </Animated.View>
      <MenuFoot x={x} width={width} lag={FOOT_AT} close={close} />
    </View>
  );
});

/** What the list opens on, and the way to one more. */
function Head() {
  const { t } = useTranslation();
  return (
    <View style={styles.head}>
      <Text variant="subhead" tone="muted" numberOfLines={1} accessibilityRole="header" style={styles.headWord}>
        {t("mobile.me.workspaces")}
      </Text>
      <IconButton icon="plus" label={t("mobile.me.addWorkspace")} onPress={() => router.push("/me/add-workspace")} />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { flex: 1 },
  fill: { flex: 1 },
  sky: { position: "absolute", left: 0, top: 0, height: SKY.height },
  cover: { position: "absolute", left: 0, top: 0 },
  between: { height: SPACE[4] },
  // Its word starts where the marks do, its "+" ends where the rows' own marks end.
  head: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: ICON_BUTTON_SIZE,
    paddingLeft: SPACE[2],
    paddingRight: ANDROID ? 0 : SPACE[1],
  },
  headWord: { flex: 1, fontWeight: weights.medium },
});
