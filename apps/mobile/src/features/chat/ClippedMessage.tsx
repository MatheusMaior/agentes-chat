import { clippedHeight, LONG_MESSAGE, shownWhole } from "@agenteschat/client/lib/message-length";
import { File, Paths } from "expo-file-system";
import { LinearGradient } from "expo-linear-gradient";
import i18n from "i18next";
import { type ComponentRef, createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState, StyleSheet, View } from "react-native";
import { Easing, LinearTransition } from "react-native-reanimated";
import { afterLaunch } from "@/lib/after-launch";
import { haptics, Icon, motion, Pressable, Text, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import {
  keepSize,
  keptHeightAfter,
  keptSize,
  keptWordHeights,
  PAST_RULE,
  restoreWordHeights,
  wordsKey,
} from "./kept-sizes";
import { isPage } from "./logic";
import { useLayoutKey, useRowLook } from "./look";
import { useRowFullMessages } from "./row-data";
import { useRowEnv } from "./row-env";
import { withOpacity } from "./turn";

/** How much of the clipped words fades out at their end (the web's `.msg-clip--cut` mask). */
const FADE = 128;
/** The fade's clear end, where "Ver mais" sits: the words show continuing right above it. */
const CLEAR = 20;

/** How many of the words' heights outlive the app (`readSavedHeights`): the latest measured. */
const HEIGHTS_SAVED = 1000;
/** The language the words show in; null until the saved heights are first asked for (and the file is read). */
let heightsLang: string | null = null;
/** The saved heights are in (or there were none): nothing waits for the file any more. */
let heightsIn = false;
const heightsFile = (lang: string) => new File(Paths.cache, `chat-word-heights-${lang}.json`);

/** Heights an earlier launch saved, put with the ones kept (one measured in this run wins). */
function restoreSaved(text: string) {
  heightsIn = true;
  try {
    restoreWordHeights(JSON.parse(text));
  } catch {
    // Unreadable: the heights are measured again.
  }
}

/** From now on the heights measured are saved each time the app goes to the background, in the language shown last. */
function saveOnLeaving() {
  AppState.addEventListener("change", (state) => {
    if (state !== "background" || heightsLang === null) return;
    try {
      const file = heightsFile(heightsLang);
      file.write(JSON.stringify(keptWordHeights(HEIGHTS_SAVED))).catch(() => {});
    } catch {
      // Not saved: the next launch measures them again.
    }
  });
}

/**
 * The words' heights an earlier launch measured, and kept for the next launch each time the app goes to the
 * background: after a launch a conversation draws its long messages cut from their first frame, and its short ones
 * without a second layout. In the app's cache folder (the system may clear it: then they are measured again), a file
 * per language (a server's line reads longer in some): ids and heights, no content. Read off the JS thread at an idle
 * moment after the launch (`preloadSavedHeights`); a message's words showing before the file came in read it then, as
 * they always did, so no row draws without them.
 */
function readSavedHeights(lang: string) {
  const first = heightsLang === null;
  heightsLang = lang;
  if (first) saveOnLeaving();
  if (heightsIn) return;
  heightsIn = true;
  try {
    const file = heightsFile(lang);
    if (file.exists) restoreSaved(file.textSync());
  } catch {
    // Unreadable: the heights are measured again.
  }
}

/** The saved heights read ahead, off the JS thread (the file system's own queue), before any message's words show. */
function preloadSavedHeights(lang: string) {
  if (heightsLang !== null) return;
  heightsLang = lang;
  saveOnLeaving();
  try {
    const file = heightsFile(lang);
    if (!file.exists) {
      heightsIn = true;
      return;
    }
    file
      .text()
      .then((text) => {
        // A message's words that showed meanwhile read the file already.
        if (!heightsIn) restoreSaved(text);
      })
      .catch(() => {
        heightsIn = true;
      });
  } catch {
    heightsIn = true;
  }
}

// Read once the app is in front and the JS thread has a moment (`afterLaunch`): reading it inside the first message's
// render made that render wait for the file and its parse.
afterLaunch(() => preloadSavedHeights(i18n.language || "en"));

/**
 * Folded words growing down to their whole height once "Ver mais" opens them, on a page (`FoldedBody`): what is above
 * them stays still. Never in a conversation's list, where the words open at once (`ClippedMessage`).
 */
export const REVEAL = LinearTransition.duration(motion.base).easing(Easing.bezier(...motion.out));

/**
 * The messages opened in place on a conversation's screen, kept above the rows: its list unmounts a row that leaves
 * the screen, and the row's own state would fold the message again when it comes back. `open` also stops the list
 * from following its end, so the reader stays on the words.
 */
export interface OpenedMessages {
  has: (id: string) => boolean;
  open: (id: string) => void;
  /** The newest message, the reader's answer (`answerIds`) and the ones that mention them: whole however long. */
  answer: (id: string) => boolean;
  /**
   * A press opens (or closes) something long in a row, starting where it was pressed. The list, at its end, would push
   * the row up as it grows, its start off the screen: it stops following, so the row grows down.
   */
  grows: (open: boolean) => void;
}
export const OpenedMessagesContext = createContext<OpenedMessages | null>(null);

/** `grows` of the conversation this is drawn in; nothing to tell outside one. */
export const useRowGrows = () => useContext(OpenedMessagesContext)?.grows;

/** The message whose "See more" was just tapped: its words take the screen reader's focus once they show open. */
let focusOnOpen: string | null = null;

/**
 * A message's words in a conversation (the web's `ClippedBody`, the same heights and answers): one taller than the
 * shared rule shows its start, fading into what is behind it, with "Ver mais", and so does an agent's long message to
 * another agent, folded to its `lead` (ADR 0034). "Ver mais" opens the words in place, at once and for good.
 * `behind`: the colours painted behind the words, bottom layer first (a tint over the screen's colour is two), so the
 * fade ends on exactly what is there.
 */
export function ClippedMessage({
  id,
  part,
  behind,
  ink,
  lead,
  onEnd,
  stamp,
  lift = 0,
  children,
}: {
  /** Where the words end in what holds them (their top plus their height), after each layout (`useBubbleCap`). */
  onEnd?: ((end: number) => void) | undefined;
  /** The message's id: the screen keeps it open by that. */
  id: string;
  /** Which of the message's parts these words are, when it has several (a routine's latest report): each its height. */
  part?: string | undefined;
  behind: readonly string[];
  /** The words' colour on a solid bubble. */
  ink?: string | undefined;
  /** The words folded to their start, shown until "Ver mais". */
  lead?: ReactNode;
  /**
   * The bubble's time and receipt, at its end after the words: on their last line (`lift`, that line's height, when
   * the words keep its room there: `MessageText`'s `stamp`), else on a line of its own, beside "Ver mais" when folded.
   * `spoken`: whether a screen reader should read its time, false where the words' room already says it.
   */
  stamp?: (spoken: boolean) => ReactNode;
  lift?: number;
  children: ReactNode;
}) {
  const { t, language } = useRowEnv();
  const { colors } = useTheme();
  // On a page, and never over my bubble's color: a quiet word under the words, with no mark of its own.
  const quiet = isPage(useRowLook().style) && !ink;
  const screen = useContext(OpenedMessagesContext);
  readSavedHeights(language);
  // Opened from this row, or one the screen kept open coming back, or shown whole before this session (an answer,
  // never cut under the reader as newer messages arrive): open, whole. An agent's message to another folded to its
  // lead is not the reader's answer: only "Ver mais" opens it.
  const [tapped, setTapped] = useState(false);
  const fullMessages = useRowFullMessages();
  if (lead == null && screen?.answer(id)) shownWhole.add(id);
  const open = fullMessages || tapped || Boolean(screen?.has(id)) || shownWhole.has(id);
  // How tall the words are whole, kept across the list's unmounts (`kept-sizes.ts`): a row coming back is cut from its
  // first frame. Never measured yet, they show no taller than a whole message may, a point past it (`PAST_RULE`: a long
  // paragraph under the cap reads the cap): a long one drew whole for a frame and then shrank, moving every row under
  // it as the person scrolled. Kept by what it shows: an agent's long message to another agent shows its start
  // (`lead`) in the conversation and whole on its thread's screen, and one size kept for both drew it whole for a frame
  // there, or faded its short start out here.
  const sizeKey = wordsKey(id, part, open || lead == null, useLayoutKey());
  const [height, setHeight] = useState(() => keptSize(sizeKey) ?? 0);
  const cut = clippedHeight(height);
  const foldable = cut !== null || lead != null;
  const shows = open ? null : cut;
  const unmeasured = height === 0 && !open && lead == null;
  // Folded, a measure only ever raises the kept height (`keptHeightAfter`): a message near the rule flipped between
  // folded and whole on every layout, covering the next message each time it opened (seen on a phone).
  const folded = shows !== null || unmeasured;
  const words = useRef<ComponentRef<typeof View>>(null);
  // The screen reader goes to the words "See more" opened, here or in the row drawn anew for them (`MessageRow`).
  useEffect(() => {
    if (!open || focusOnOpen !== id || !words.current) return;
    focusOnOpen = null;
    AccessibilityInfo.sendAccessibilityEvent(words.current, "focus");
  }, [open, id]);
  return (
    // One tree whether it clips or not: the words never remount when their height is first known.
    <View onLayout={onEnd ? (e) => onEnd(e.nativeEvent.layout.y + e.nativeEvent.layout.height) : undefined}>
      {/* Opened at once, never with a layout transition: inside the conversation's list an animated height left the
          words' frame at the fold while the bubble already took their whole height, an empty bubble under the cut
          words (seen on a phone). */}
      <View
        style={
          foldable
            ? [styles.clip, shows === null ? undefined : { maxHeight: shows }]
            : unmeasured
              ? styles.unmeasured
              : undefined
        }
      >
        <View
          ref={words}
          onLayout={(e) => {
            const next = keptHeightAfter(height, e.nativeEvent.layout.height, folded);
            if (next === null) return;
            keepSize(sizeKey, next);
            // Under the fold before and after, the words look the same at either height (the first frame's cap stands
            // past the rule, so it cuts nothing): no second render for them, which is most messages.
            if (cut === null && clippedHeight(next) === null) return;
            setHeight(next);
          }}
        >
          {open || lead == null ? children : lead}
        </View>
        {(shows === null ? [] : behind).map((color, i) => (
          <LinearGradient
            // biome-ignore lint/suspicious/noArrayIndexKey: the layers behind one text, in order
            key={i}
            pointerEvents="none"
            colors={[withOpacity(color, 0), color, color]}
            locations={[0, 1 - CLEAR / FADE, 1]}
            style={styles.fade}
          />
        ))}
      </View>
      {foldable && !open ? (
        <View style={stamp ? styles.moreRow : undefined}>
          {/* A 20-point line: 12 of slop around it gives the 44-point target. */}
          <Pressable
            accessibilityRole="button"
            hitSlop={12}
            onPress={() => {
              haptics.light();
              focusOnOpen = id;
              setTapped(true);
              screen?.open(id);
            }}
            style={({ pressed }) => [
              styles.more,
              quiet && styles.moreQuiet,
              shows !== null && styles.overFade,
              pressed && styles.pressed,
            ]}
          >
            {quiet ? (
              <Text variant="subhead" tone="muted" style={styles.quietWords}>
                {t("channel.long.more")}
              </Text>
            ) : (
              <>
                <Text variant="label" tone="ink2" style={ink ? { color: ink } : undefined}>
                  {t("channel.long.more")}
                </Text>
                <Icon name="chev" size={14} color={ink ?? colors.ink2} />
              </>
            )}
          </Pressable>
          {stamp?.(lead != null || !lift)}
        </View>
      ) : stamp ? (
        <View style={lift ? [styles.lift, { height: lift, marginTop: -lift }] : undefined}>{stamp(!lift)}</View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
  unmeasured: { maxHeight: LONG_MESSAGE.over + PAST_RULE, overflow: "hidden" },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: FADE },
  more: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
  moreQuiet: { marginTop: SPACE[2] },
  quietWords: { fontWeight: "500" },
  overFade: { marginTop: -CLEAR },
  lift: { justifyContent: "flex-end" },
  moreRow: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 8 },
  pressed: { opacity: 0.6 },
});
