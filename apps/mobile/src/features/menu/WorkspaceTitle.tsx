import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { Keyframe, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import { FADE_OUT, Icon, PAGE_X, POP_IN, PressScale, Text, useOwnFoot, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { useContentWidth } from "@/ui/pane";
import { SCREEN_X, SPACE, TOUCH } from "@/ui/rhythm";
import { systemText } from "@/ui/Text";
import { motion } from "@/ui/theme";
import { scaleMetrics, weights } from "@/ui/type-scale";
import { useAfterLaunch } from "../launch/after-launch";
import { useWorkspacesAcross, WorkspaceMark } from "../me/WorkspacesPages";
import { isMine, workspaceLabel } from "../me/workspaces-logic";
import { useMyFace } from "../shared/tabHeader";
import { useMenu } from "./control";
import { TITLE, titleScale } from "./logic";

const ANDROID = Platform.OS === "android";
const MARK = 32;
const ARROW = 20;
/** The menu's glyph: its box, and the air its drawing leaves at the box's side. */
const GLYPH = 24;
const GLYPH_AIR = 4;
/** What waits past the menu's glyph, or past the arrow: a dot as the lists' own. */
const DOT = 8;
/** What the bar's end takes of its width, with the air before it: you, and beside you the "+" of a wide window. */
const YOU = 68;
const YOU_AND_NEW = ANDROID ? 112 : 120;
/** The hold that opens the workspaces as a sheet (ADR 0154). */
const HOLD_MS = 350;

const LARGE = systemText("title1", weights.bold);
/** A step under a large title, as the mark beside it is a step under a row's picture. */
const NAME = { ...LARGE, ...scaleMetrics(LARGE.fontSize ?? 28, LARGE.lineHeight ?? 34, TITLE.size) };

/** Another workspace: its mark and its name come in as its home slides back over the menu. */
const MARK_IN = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.5 }] },
  100: { opacity: 1, transform: [{ scale: 1 }], easing: motion.easeOut },
})
  .duration(320)
  .delay(80);
const NAME_IN = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 8 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }], easing: motion.easeOut },
})
  .duration(motion.unfold)
  .delay(130);

/**
 * The workspace you are in, as Conversas' title (ADR 0035, addendum of 2026-12-22): its mark and its name, in the bar
 * itself, and the door to the menu under the home, where the others are. The menu is at the screen's left, so its glyph
 * stands there, before the mark. Where there is no menu (a wide window) the title opens the workspaces as a sheet, as
 * holding it does anywhere, and an arrow down after the name says so. A personal workspace of yours is your name alone:
 * your photo already ends the bar. As the list goes under the bar the mark and the name fold to about the size of a
 * bar's own title. A dot over the glyph says that something is unread in a workspace it leads to; asked once the launch
 * is over.
 */
export const WorkspaceTitle = memo(function WorkspaceTitle({ y }: { y: SharedValue<number> }) {
  const { t } = useTranslation();
  const { colors, reducedMotion } = useTheme();
  const { org, orgs, orgId } = useOrg();
  const menu = useMenu();
  const atFoot = useOwnFoot();
  const face = useMyFace();
  const elsewhere = useWorkspacesAcross(useAfterLaunch()).elsewhere > 0;
  const room = useContentWidth() - PAGE_X - (atFoot ? YOU : YOU_AND_NEW);
  // The first name is there with the bar; one that takes its place comes in.
  const [at, setAt] = useState({ orgId, moved: false });
  if (at.orgId !== orgId) setAt({ orgId, moved: true });
  const comes = at.moved && !reducedMotion;
  const folds = useAnimatedStyle(() => ({ transform: [{ scale: titleScale(y.get()) }] }));
  if (!org) return null;
  const name = workspaceLabel(org, orgs, face.name);
  const openSheet = () => router.push("/workspaces-sheet");
  const dot = elsewhere ? (
    <Animated.View entering={POP_IN} exiting={FADE_OUT} style={[styles.dot, { backgroundColor: colors.ink }]} />
  ) : null;
  return (
    <PressScale
      fill={false}
      onPress={menu ? menu.open : openSheet}
      onLongPress={openSheet}
      delayLongPress={HOLD_MS}
      accessibilityRole="button"
      accessibilityLabel={[
        name,
        t(menu ? "mobile.menu.title" : "mobile.me.workspaces"),
        ...(elsewhere ? [t("mobile.menu.unreadElsewhere")] : []),
      ].join(", ")}
      accessibilityHint={t("mobile.me.workspacesHoldHint")}
      style={[styles.press, { maxWidth: room }]}
    >
      <View style={styles.row}>
        {menu ? (
          <View style={styles.glyph}>
            <Icon name="menu" size={GLYPH} color={colors.ink} />
            {dot}
          </View>
        ) : null}
        <Animated.View style={[styles.place, folds]}>
          {isMine(org) ? null : (
            <Animated.View key={`mark ${orgId}`} {...(comes ? { entering: MARK_IN } : {})}>
              <WorkspaceMark org={org} size={MARK} />
            </Animated.View>
          )}
          <Animated.View key={`name ${orgId}`} style={styles.words} {...(comes ? { entering: NAME_IN } : {})}>
            <Text variant="display2" numberOfLines={1} style={NAME}>
              {name}
            </Text>
          </Animated.View>
          {menu ? null : (
            <View style={styles.arrow}>
              <Icon name="chev" size={ARROW} weight="semibold" color={colors.muted} />
              {dot}
            </View>
          )}
        </Animated.View>
      </View>
    </PressScale>
  );
});

const styles = StyleSheet.create({
  // The bar holds a view 16 in: 4 more, and the mark stands over the list's pictures.
  press: { marginLeft: PAGE_X - SCREEN_X, borderRadius: SPACE[3] },
  row: { minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: SPACE[3] },
  // Its lines, not its box, stand over the list's pictures.
  glyph: { marginLeft: -GLYPH_AIR },
  place: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
    // The dot's half past the arrow: Android's press cuts what stands out of it.
    paddingRight: DOT / 2,
    transformOrigin: "left center",
  },
  words: { flexShrink: 1 },
  // The arrow belongs to the name: 4 from its last letter.
  arrow: { marginLeft: -SPACE[2] },
  // Its middle on the upper right corner of the glyph's box, or the arrow's, clear of the drawing.
  dot: { position: "absolute", top: 0, right: -DOT / 2, width: DOT, height: DOT, borderRadius: DOT / 2 },
});
