import { askKindWords } from "@agenteschat/client/lib/approval-words";
import { createContext, useContext, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { ACT_LINE, Icon, IconButton, type IconName, PressScale, Text } from "@/ui";
import type { AppColors, Scheme } from "@/ui/palette";
import { BUBBLE_X, SPACE } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { typeStyle, weightOn, weights } from "@/ui/type-scale";
import { useBubblePart } from "../shared/bubble-part";
import { useColors } from "../shared/hooks";
import { tapHaptic } from "../shared/parts";
import type { AskKind, AskStore, DockState } from "./ask-store";

/**
 * The dock's tray's fill (`AskDock`): in light a step under the composer field's, in dark the field's own. Dark's sunken
 * tone is darker than the page, where the tray read as a hole and its card was hard to tell apart.
 */
export const dockFill = (colors: Pick<AppColors, "raised" | "sunken">, scheme: Scheme) =>
  scheme === "dark" ? colors.raised : colors.sunken;

/**
 * The parts of the request dock (ADR 0273's cards over the composer, the web's `RequestDock`) that the request card
 * itself draws: whether it is drawn in the dock, the dock's controls on its first line, and the stub it leaves in its
 * message. The dock (`AskDock`) draws the cards; these import none, so every card can read them.
 */

/** A card drawn in the dock (`AskDock`), not in its message. */
export const InDockContext = createContext(false);

export const useInDock = () => useContext(InDockContext);

const NO_DOCK: DockState = { entries: [], front: null, folded: false, flash: 0 };
const none = () => () => {};

/** The dock's entries, its front and its fold, redrawn when they change. */
export function useDockState(store: AskStore | null): DockState {
  return useSyncExternalStore(store ? store.subscribeDock : none, store ? store.getDock : () => NO_DOCK);
}

/** Whether the waiting requests `ids` are drawn in the dock, so their message keeps a stub (redrawn when it changes). */
export function useDockedHere(store: AskStore | null, ids: readonly string[], on: boolean): boolean {
  const dock = useDockState(on ? store : null);
  return on && dock.entries.some((e) => e.ids.some((id) => ids.includes(id)));
}

/**
 * Where the front request stands in the stack ("1 de 3" between its steps) and the fold: at the end of its card's
 * first line when it is alone, on the dock's own bar when others wait behind it (`bar`).
 * The toolbar's 32 buttons, their targets a finger's.
 */
export function AskDockControls({ store, bar = false }: { store: AskStore; bar?: boolean }) {
  const { t } = useTranslation();
  const c = useColors();
  const dock = useDockState(store);
  const count = dock.entries.length;
  const at = dock.entries.findIndex((e) => e.messageId === dock.front);
  return (
    <View style={bar ? styles.bar : styles.controls}>
      {count > 1 ? (
        <View style={styles.steps}>
          <IconButton small icon="left" label={t("ask.dock.previous")} onPress={() => store.step(-1)} />
          <Text variant="footnote" style={[styles.count, { color: c.muted }]} accessibilityLiveRegion="polite">
            {t("ask.dock.count", { at: at + 1, count })}
          </Text>
          <IconButton small icon="right" label={t("ask.dock.next")} onPress={() => store.step(1)} />
        </View>
      ) : null}
      <View style={dock.folded ? styles.flip : undefined}>
        <IconButton
          small
          icon="chev"
          label={t(dock.folded ? "ask.dock.unfold" : "ask.dock.fold")}
          onPress={() => store.fold(!dock.folded)}
        />
      </View>
    </View>
  );
}

/** What each docked kind is, as a picture at the start of its stub (the web's `STUB_ICONS`). */
const STUB_ICONS: Partial<Record<AskKind, IconName>> = {
  approval: "shield",
  secret: "key",
  question: "help",
  location: "pin",
  browser: "globe",
  desktop: "laptop",
  proposal: "bulb",
  agent: "agent",
  code: "code",
};

/**
 * A docked request's place in its message: its kind's icon, what it asks and "View". Pressed, its
 * card comes to the front of the dock, open. Among bubbles its icon starts where their words do (the web's `rq-stub`).
 */
export function AskStub({ store, ids }: { store: AskStore; ids: readonly string[] }) {
  const { t } = useTranslation();
  const c = useColors();
  const bubbled = useBubblePart() !== null;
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
      <View style={styles.stubIcon}>
        <Icon name={STUB_ICONS[ask.kind] ?? "clock"} size={16} color={c.amber} />
      </View>
      <View style={styles.stubWords}>
        <View style={[ACT_LINE.row, styles.line]}>
          <Text variant="footnote" tone="ink2" style={styles.strong}>
            {kind}
          </Text>
          <Text variant="footnote" tone="muted" style={styles.strong}>
            {`${t("ask.dock.below")} ↓`}
          </Text>
        </View>
        {ask.what ? (
          <Text variant="footnote" tone="muted" numberOfLines={2}>
            {ask.what}
          </Text>
        ) : null}
      </View>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  // The steps and the fold 12 apart, the fold off the card's round corner.
  controls: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
    marginLeft: "auto",
    paddingLeft: SPACE[3],
  },
  // Stacked: a bar of its own across the tray's top, the steps at its start and the fold at its end, each 8 from the
  // tray's edges, so the card's first line keeps its whole width for the words.
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: SPACE[2],
    paddingHorizontal: SPACE[2],
  },
  steps: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  count: {
    minWidth: SPACE[8],
    textAlign: "center",
    fontVariant: ["tabular-nums"],
    fontWeight: weightOn(os, weights.semibold),
  },
  flip: { transform: [{ rotate: "180deg" }] },
  // The whole row is a target of at least 44, including when "View" moves below the words.
  stub: {
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  stubRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: SPACE[2],
    minHeight: 44,
    paddingVertical: SPACE[3],
  },
  // Among bubbles: from their edge, the icon on their words' edge.
  stubInBubbles: { paddingHorizontal: BUBBLE_X },
  // The icon on the words' first line: a line's height, centred in it.
  stubIcon: { height: typeStyle(os, "footnote").lineHeight, justifyContent: "center" },
  // Give the preview the whole column. Beside "View", larger text could leave it just one word per line.
  stubWords: { flexShrink: 1, minWidth: 0, gap: SPACE[1] },
  // Let the action move below the title before either word would break in the middle.
  line: { justifyContent: "space-between", rowGap: SPACE[1], columnGap: SPACE[2] },
  strong: { maxWidth: "100%", fontWeight: weightOn(os, weights.semibold) },
});
