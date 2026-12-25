import { mineOnRight } from "@agenteschat/client/lib/chat-look";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { useLeaving, usePulse, useReducedMotion, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { BUBBLE_RADIUS, MY_BUBBLE_CORNERS } from "../shared/bubble-part";
import { BUBBLE_PAD_V } from "./bubble-cap";
import {
  BUBBLES_EDGE,
  COMPACT_FACE,
  isPage,
  PAGE_FACE,
  PAGE_TEXT,
  PAGE_UNDER_NAME,
  PAGE_X,
  rhythmOf,
  rowBodyInset,
} from "./logic";
import { lookRows, type RowLook } from "./look";
import { LIST_REVEAL_MS } from "./scroll";

/**
 * A conversation that is ready sooner than this never shows its skeleton: about the screen's slide and a phone's
 * answer. Shown while the page still slid, the shapes stood there for a moment and gave way: two changes where one
 * soft arrival of the words is enough.
 */
export const SKELETON_AFTER_MS = 450;

/**
 * The same once its messages are here and only drawing them is left: more than a slow phone takes. At the wait above,
 * the shapes came up there over words already on their way in.
 */
export const SKELETON_DRAWING_MS = 1200;

interface SkeletonProps {
  look: RowLook;
  top: number;
  bottom: number;
  /** The opacity of the list that comes in where the shapes stand. */
  shown?: SharedValue<number>;
}

/**
 * Only a slow opening shows the shapes of the last messages, in this conversation's own look. They stay while it is
 * `up`, until the list reaches its reading position, and for as long as the list takes to come in: taken away as it
 * started to, they left the page empty for a moment. `drawing`: its messages are here, on their way to the screen.
 */
export function ChatSkeleton({
  up = true,
  drawing = false,
  ...props
}: SkeletonProps & { up?: boolean; drawing?: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!up) {
      setLate(false);
      return;
    }
    const timer = setTimeout(() => setLate(true), drawing ? SKELETON_DRAWING_MS : SKELETON_AFTER_MS);
    return () => clearTimeout(timer);
  }, [up, drawing]);
  const { shown: drawn } = useLeaving(up && late ? true : null, props.shown ? LIST_REVEAL_MS : 0);
  return drawn ? <Bones {...props} /> : null;
}

/**
 * The skeleton's shapes and their pulse, mounted only once it shows: a conversation opens with it waiting, and its
 * pulse started in the opening's first frame for a skeleton that a conversation already held never shows.
 */
function Bones({ look, top, bottom, shown }: SkeletonProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const pulse = usePulse();
  const bone = { backgroundColor: colors.sunken };
  const rhythm = rhythmOf(look.style);
  const inset = rowBodyInset(look);
  // One value for the shapes and the words that take their place: a fade of their own left them over words already at
  // full contrast, for as long as a slow phone took to draw it.
  const givesWay = useAnimatedStyle(() => ({ opacity: shown ? 1 - shown.value : 1 }));
  return (
    <Animated.View
      entering={reduced ? undefined : FadeIn.duration(160)}
      exiting={reduced || shown ? undefined : FadeOut.duration(140)}
      pointerEvents="none"
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t("mobile.common.loading")}
      style={[StyleSheet.absoluteFill, styles.frame, { paddingTop: top, paddingBottom: bottom + 8 }]}
    >
      <Animated.View style={givesWay}>
        <Animated.View style={[{ gap: rhythm.turn }, pulse]}>
          {look.style === "bubbles"
            ? BUBBLES.map((b, i) => (
                <View
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed shapes, never reordered
                  key={i}
                  style={[
                    styles.bubble,
                    bone,
                    { width: `${b.width}%`, height: b.lines * (look.text?.lineHeight ?? LINE) + 2 * BUBBLE_PAD_V },
                    b.mine
                      ? { alignSelf: "flex-end", marginRight: BUBBLES_EDGE }
                      : { alignSelf: "flex-start", marginLeft: inset.left },
                  ]}
                />
              ))
            : isPage(look.style)
              ? PAGE.map((said, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed shapes, never reordered
                  <PageBone key={i} said={said} look={look} bone={bone} />
                ))
              : TURNS.map((turn, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed shapes, never reordered
                  <View key={i} style={[lookRows.compactRow, { flexDirection: "row" }]}>
                    {look.faces ? <View style={[styles.face, bone]} /> : null}
                    <View style={styles.body}>
                      <View style={[styles.name, bone, { width: `${turn.name}%` }]} />
                      {turn.lines.map((width, j) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: fixed shapes, never reordered
                        <View key={j} style={[styles.line, bone, { width: `${width}%` }]} />
                      ))}
                    </View>
                  </View>
                ))}
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

/** What one of the page's shapes says: mine, a bubble, or someone else's, under their face and name in a channel. */
function PageBone({ said, look, bone }: { said: PageSaid; look: RowLook; bone: { backgroundColor: string } }) {
  const line = look.text?.lineHeight ?? PAGE_TEXT.md.lineHeight;
  if ("mine" in said && mineOnRight(look.style))
    return (
      <View
        style={[styles.mine, bone, MY_BUBBLE_CORNERS, { width: `${said.mine}%`, height: line + 2 * MY_BUBBLE_PAD_V }]}
      />
    );
  const lines = "mine" in said ? [said.mine] : said.lines;
  return (
    <View style={lookRows.pageRow}>
      {look.faces ? (
        <View style={styles.head}>
          <View style={[styles.pageFace, bone]} />
          <View style={[styles.line, bone, { width: "28%" }]} />
        </View>
      ) : null}
      {lines.map((width, j) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed shapes, never reordered
        <View key={j} style={{ height: line, justifyContent: "center" }}>
          <View style={[styles.line, bone, { width: `${width}%` }]} />
        </View>
      ))}
    </View>
  );
}

/** A line of the default text size. */
const LINE = 24;
/** Over and under the words of my bubble on a page (`MessageRow`'s `styles.bubble`). */
const MY_BUBBLE_PAD_V = 10;

/** A page's shapes, oldest first, in percent of the screen: what others say is lines across it, what I say a bubble. */
type PageSaid = { mine: number } | { lines: number[] };
const PAGE: PageSaid[] = [{ lines: [92, 58] }, { mine: 46 }, { lines: [96, 88, 44] }, { mine: 62 }, { lines: [84] }];

/** The bubbles' shapes, oldest first: whose it is, its width in percent of the screen and how many lines it holds. */
const BUBBLES: { mine: boolean; width: number; lines: number }[] = [
  { mine: false, width: 58, lines: 2 },
  { mine: true, width: 42, lines: 1 },
  { mine: false, width: 66, lines: 3 },
  { mine: true, width: 54, lines: 1 },
  { mine: false, width: 46, lines: 1 },
];

/** The turns' shapes, oldest first: the name's width and each line's, in percent of the text column. */
const TURNS: { name: number; lines: number[] }[] = [
  { name: 26, lines: [88, 62] },
  { name: 34, lines: [70] },
  { name: 22, lines: [92, 84, 48] },
  { name: 30, lines: [76, 40] },
];

const styles = StyleSheet.create({
  // At the end, as the messages sit; what doesn't fit is cut at the top, under the bar.
  frame: { justifyContent: "flex-end", overflow: "hidden" },
  bubble: { borderRadius: BUBBLE_RADIUS },
  mine: { alignSelf: "flex-end", marginRight: PAGE_X },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE[2], marginBottom: PAGE_UNDER_NAME },
  pageFace: { width: PAGE_FACE, height: PAGE_FACE, borderRadius: Math.round(PAGE_FACE * 0.3) },
  face: { width: COMPACT_FACE, height: COMPACT_FACE, borderRadius: Math.round(COMPACT_FACE * 0.3) },
  body: { flex: 1, minWidth: 0, gap: 10, paddingTop: 3 },
  name: { height: 12, borderRadius: 6 },
  line: { height: 12, borderRadius: 6 },
});
