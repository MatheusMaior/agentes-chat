import { askKindWords } from "@agenteschat/client/lib/approval-words";
import { createContext, useContext, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import { CHROME_MAX_SCALE, InlineIcon, PressScale, Text, useFontScale } from "@/ui";
import { BUBBLE_X, SPACE, TOUCH } from "@/ui/rhythm";
import { useBubblePart } from "../shared/bubble-part";
import { useColors } from "../shared/hooks";
import { tapHaptic } from "../shared/parts";
import { type AskStore, type DockState, saidAway } from "./ask-store";
import { CHAT_TEXT_MAX_SCALE, chatQuietOf } from "./logic";
import { useIsPage, useRowLook } from "./look";

/**
 * The parts of the request dock (ADR 0273's cards over the composer, the web's `RequestDock`) that the request card
 * itself draws: whether it is drawn in the dock, where it stands among the ones waiting there, and the stub it leaves
 * in its message. The dock (`AskDock`) draws the cards; these import none, so every card can read them.
 */

/** What a card drawn in the dock (`AskDock`), not in its message, is told there. */
export interface InDock {
  /** The agent this conversation is with (a DM's), whose request needs no face; null in a room of several. */
  own: string | null;
  /** How tall its words are and how much of them shows: the dock leaves a drag on them to their scroll. */
  scroll: { onLayout: (e: LayoutChangeEvent) => void; onContentSizeChange: (width: number, height: number) => void };
}
export const InDockContext = createContext<InDock | null>(null);

export const useInDock = () => useContext(InDockContext) !== null;

const NO_DOCK: DockState = { entries: [], front: null, folded: false, flash: 0 };
const none = () => () => {};

/** The dock's entries, its front and its fold, redrawn when they change. */
export function useDockState(store: AskStore | null): DockState {
  return useSyncExternalStore(store ? store.subscribeDock : none, store ? store.getDock : () => NO_DOCK);
}

/**
 * Whether any of the requests `ids` is drawn in the dock, so their message keeps a stub: one waiting, or one just
 * decided there whose card still says so. Redrawn only when that changes, so every card of a conversation may ask.
 */
export function useDockedHere(store: AskStore | null, ids: readonly string[], on: boolean): boolean {
  return useSyncExternalStore(store && on ? store.subscribeDock : none, () => Boolean(on && store?.docked(ids)));
}

/** Whether the dock already said how these requests went (`saidAway`), for the card that comes back to their message. */
export function useSaidAway(docked: boolean, waits: boolean): boolean {
  const said = useRef(false);
  said.current = saidAway(said.current, docked, waits);
  return said.current;
}

/**
 * Where the front request stands among the ones waiting ("1 de 3"), on its title's line: a touch brings the next one
 * forward, round.
 */
export function AskDockStep({ store, onWidth }: { store: AskStore; onWidth?: (width: number) => void }) {
  const { t } = useTranslation();
  const dock = useDockState(store);
  const at = dock.entries.findIndex((e) => e.messageId === dock.front) + 1;
  const words = t("ask.dock.count", { at, count: dock.entries.length });
  return (
    <View {...(onWidth ? { onLayout: (e: LayoutChangeEvent) => onWidth(e.nativeEvent.layout.width) } : {})}>
      <PressScale
        onPress={() => store.step(1)}
        accessibilityRole="button"
        accessibilityLabel={[words, t("ask.dock.next")].join(". ")}
        fill={false}
        hitSlop={{ left: SPACE[2] }}
        contentStyle={styles.step}
      >
        <Text variant="footnote" tone="muted" style={styles.count} accessibilityLiveRegion="polite">
          {words}
        </Text>
      </PressScale>
    </View>
  );
}

/**
 * A docked request's place in its message, one quiet line: what kind it is, what it asks, and after the last word the
 * arrow down to where it waits. Pressed, its card comes to the front of the dock, open. Among bubbles it starts where
 * their words do.
 */
export function AskStub({ store, ids }: { store: AskStore; ids: readonly string[] }) {
  const { t } = useTranslation();
  const c = useColors();
  const bubbled = useBubblePart() !== null;
  const { text } = useRowLook();
  const page = useIsPage();
  const size = text ? chatQuietOf(text, page) : null;
  const large = useFontScale() > CHROME_MAX_SCALE;
  const ask = store.waitingOf(ids);
  if (!ask) return null;
  const kind = askKindWords(t, ask.kind, true);
  return (
    <PressScale
      onPress={() => {
        tapHaptic();
        store.show(ask.messageId);
      }}
      accessibilityRole="button"
      accessibilityLabel={[kind, ask.what, t("ask.dock.below")].filter(Boolean).join(" · ")}
      fill={false}
      style={styles.stub}
      contentStyle={[styles.stubRow, bubbled ? styles.stubInBubbles : null]}
    >
      {/* The arrow stands after the last word: at the larger text sizes two lines cut both. */}
      <Text
        variant="footnote"
        tone="muted"
        numberOfLines={large ? 4 : 2}
        maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
        style={size}
      >
        {[kind, ask.what].filter(Boolean).join(" · ")}
        <InlineIcon
          name="down"
          variant="footnote"
          {...(size ? { text: size } : {})}
          color={c.faint}
          cap={CHAT_TEXT_MAX_SCALE}
          after
        />
      </Text>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  // A finger's height around a line of small words, their room before the ⋯ its own.
  step: { minHeight: TOUCH, justifyContent: "center", paddingLeft: SPACE[2] },
  count: { fontVariant: ["tabular-nums"] },
  stub: { alignSelf: "flex-start", maxWidth: "100%" },
  // A finger's height around one line of words.
  stubRow: { minHeight: TOUCH, paddingVertical: SPACE[3] },
  stubInBubbles: { paddingHorizontal: BUBBLE_X },
});
