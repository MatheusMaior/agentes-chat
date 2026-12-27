import { headerCase } from "@agenteschat/client/lib/format";
import { breaksAfterAt, isEmail } from "@agenteschat/client/lib/text";
import {
  Children,
  type ComponentRef,
  createContext,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type AccessibilityActionEvent,
  Platform,
  StyleSheet,
  TextInput,
  type TextInputProps,
  type TextLayoutEvent,
  View,
} from "react-native";
import Animated, { FadeIn, LayoutAnimationConfig } from "react-native-reanimated";
import { BUTTON_SIZES, Button } from "./Button";
import { CodeWords } from "./CodeWords";
import { haptics } from "./haptics";
import { Icon, type IconName } from "./Icon";
import { IconTile, ROW_TILE } from "./IconTile";
import { InfoHint, useInfoHint } from "./InfoHint";
import { InlineIcon } from "./InlineIcon";
import { alignToLabel, buttonUnder, valueUnder } from "./list-row";
import { MarkIcon } from "./MarkIcon";
import { MEDIA_ROW } from "./media-row";
import { Pressable } from "./Pressable";
import { PRESS_DELAY } from "./PressScale";
import { cardEdge, withAlpha } from "./palette";
import { CheckboxMark, CheckMark, Disclosure, MenuMark, RadioMark, ROW_MARK } from "./RowMarks";
import { ROW_MENU_ROOM, RowMenu, type RowMenuProps } from "./RowMenu";
import { RowPressable } from "./RowPressable";
import { GROUPED_ROW, TOUCH } from "./rhythm";
import { rippleOf } from "./ripple";
import { rowChoice } from "./row-choice";
import { os, Text, textLineOf, useFieldText } from "./Text";
import { ToggleSwitch } from "./Toggle";
import { useFontScale, useRowType } from "./text-scale";
import { motion, useTheme } from "./theme";
import { inlineFigure, leadBox, listTextLayout, weights } from "./type-scale";

const ANDROID = Platform.OS === "android";

/**
 * The leading column of a row with a face or a mark: whatever leads is centered in it. As wide as a framed face (36,
 * the smaller of the two framed sizes), so a face never spills into the gap before the text.
 */
const LEAD = GROUPED_ROW.lead;
/** An icon's tile in a row (IconTile's own row size). */
const TILE = ROW_TILE;
/** The switch's height (`ToggleSwitch`). */
const SWITCH_H = 28;
/** The remove ×'s glyph, inside its finger's button: 16 on iOS, a Material list's 24dp trailing icon on Android. */
const REMOVE_GLYPH = ANDROID ? 24 : 16;
/** The ⓘ after a label (`InfoHint`'s glyph), and the room between them. */
const INFO_GLYPH = 18;
const INFO_GAP = 6;
/** A row button's glyph (a cargo's ▲ ▼): 18 on iOS, an icon button's 24dp on Android. */
const BUTTON_GLYPH = ANDROID ? 24 : 18;
/** The ⋮ at a row's end: 20 on iOS, a Material list's 24dp trailing icon on Android. */
const MORE_GLYPH = ANDROID ? 24 : 20;
/**
 * Android: a row's `below` taller than two lines of its small text counts as two lines, so the row is tall and its lead
 * stands on the label's line (a numbered step with its guide under it), never on the middle of the whole block.
 */
const BELOW_ONE_LINE_MAX = 40;
/**
 * A list's corner, the current iOS grouped lists' (26, continuous): rounder than before (14), so a list reads as the
 * system's own.
 */
const LIST_CORNER = 26;

/**
 * The row whose page stands beside the list (`selected`, ADR 0212): the ink this faint over the row, in both themes, as
 * the open conversation's row beside Conversations.
 */
const SELECTED_TINT = 0.08;

/**
 * Android's list item, Material 3's (ListTokens, ListItem.kt's interactive item): 56 tall with one line, 72 with a line
 * under its label, 88 with two; 16 at its sides, 10 above and below and 12 between its slots (ItemBetweenSpace: what
 * leads it and the text, the text and what ends it), content past two lines of text starting at the top; what leads it
 * in the 40 column of the list's avatar, or a 24 one for an icon or a radio, so the text starts at 68 (52 after an
 * icon). A sheet's action rows (`ActionRow`) and the kit's other rows (`Row`, `ListRow`) keep the same 12.
 */
const M3_ROW = {
  oneLine: 56,
  twoLine: 72,
  threeLine: 88,
  padX: 16,
  padY: 10,
  lead: 40,
  icon: 24,
  gap: 12,
} as const;
/**
 * Material 3's segmented list (ListItemDefaults.segmentedShapes, SegmentedGap): each row a container of its own, 2
 * apart, the group's outer corners 16 and the corners between its rows 4.
 */
const SEGMENT = { gap: 2, outer: 16, inner: 4 } as const;
/** A selected row's shape in a Material 3 list (ItemSelectedContainerShape: CornerLarge). */
const SELECTED_CORNER = 16;
/** Android's press on a row's icon buttons: Material's 40dp circle of the state layer around the glyph. */
const ICON_RIPPLE = { borderless: true, radius: 20 } as const;

/** The lead's column as drawn: `LEAD` on iOS, the 40dp avatar column of Material's list on Android. */
const LEAD_COLUMN = ANDROID ? M3_ROW.lead : LEAD;

/**
 * A label sized to its words, before its ⓘ: Android measures it a pixel or two narrower than it draws it, so a label
 * that just fit wrapped its last word out of its one-line box (Ask before costly work lost "work"). A hair space after
 * the words widens the box by about 2, and the gap to the ⓘ is that much shorter, so the ⓘ stays 6 after the words.
 * Wrapped, the same: the last line's width React Native reports (Android's `getLineWidth`) counts the trailing hair
 * space. Never the line's whole room: the ⓘ then went under the switch at the row's end.
 */
const LABEL_SLACK = ANDROID ? "\u200A" : "";
const LABEL_GAP = ANDROID ? INFO_GAP - 2 : INFO_GAP;

/**
 * A group's header and the lines under a row's label: the faint footnote on iOS; on Android 14/20 in the secondary ink,
 * which keeps 4.5:1 (Material's title small for a header, its supporting text under a label).
 */
const SMALL_TEXT = ANDROID
  ? ({ variant: "subhead", tone: "muted" } as const)
  : ({ variant: "footnote", tone: "faint" } as const);
/** On a plain sheet (iOS, `SheetLists`' `flat`): the subhead in the secondary ink, regular. */
const PLAIN_SMALL = { variant: "subhead", tone: "muted" } as const;
/** The explanation under a group: faint on iOS, the secondary ink on Android (Material's body small). */
const FOOTER_TONE = ANDROID ? "muted" : "faint";

/** How far a nested row (`tree`: a phone under its computer) moves in, and where its branch line runs. */
const NEST = 24;
/** The trunk runs down the middle of the lead column, under the computer's portrait. */
const TREE_X = GROUPED_ROW.padX + LEAD_COLUMN / 2;
/** Where a tree row's portrait starts: its row's tall top (iOS), Material's top space (Android). */
const TREE_TOP = ANDROID ? M3_ROW.padY : GROUPED_ROW.tallPadY;
/** The branch meets a nested row at its 48-point portrait's middle. */
const TREE_ELBOW = TREE_TOP + 24;
/** The branch's curve into the nested row; a `mid` row's trunk carries on from where the curve leaves it. */
const TREE_CURVE = 6;

/**
 * A row that comes while the list is on screen fades in where it lands. Nothing slides: a card growing and the groups
 * under it gliding (each view on its own layout transition) jerked the whole form whenever a part of it opened, and a
 * row leaving faded over what had already taken its place. A choice among many opens its own screen instead.
 */
const ROW_IN = FadeIn.duration(motion.fast);

/**
 * The side room of the sheet body a list lies in, on Android (null elsewhere): there a list lies flat on the sheet,
 * from edge to edge (`SheetLists`).
 */
const SheetInset = createContext<number | null>(null);
/** On iOS, a sheet whose lists lie plain on it (`SheetLists`' `flat`). */
const PlainSheet = createContext(false);
/**
 * On Android, a list where a row leads with a face or a mark (`leading`, in the 40 column): a plain icon of another row
 * stands in that column too, so every row's text starts at one place (the AIs and "More options", "Another AI").
 */
const WideLead = createContext(false);

/**
 * Lists inside a sheet. On Android they lie flat on it, as Material 3's lists in a bottom sheet do: no container and no
 * gaps, their rows (and the groups' headers and footers) reaching the sheet's edges past the body's `inset`, a row's
 * icon the list's plain 24dp one. iOS keeps its inset groups on a sheet, unless `flat`: a short sheet that reads as one
 * page (a request to approve) lays its rows plain on it, its words on the sheet's one margin, a hairline over each row
 * and under the last from margin to margin, and its headers, footers and the lines under a row's label in the
 * subhead's size and weight, in the secondary ink.
 */
export function SheetLists({ inset, flat = false, children }: { inset: number; flat?: boolean; children: ReactNode }) {
  const plain = flat && !ANDROID;
  return (
    <SheetInset.Provider value={ANDROID || plain ? inset : null}>
      <PlainSheet.Provider value={plain}>{children}</PlainSheet.Provider>
    </SheetInset.Provider>
  );
}

/** The small text of lists (headers, footers, the line under a label): the subhead's on a plain sheet. */
function useSmallText() {
  return useContext(PlainSheet) ? PLAIN_SMALL : SMALL_TEXT;
}

/**
 * Told where a row's label reads (its first line's middle, from the row's top) while the row stands what ends it on
 * that line, and null while it centres it on the row: for what a list draws at a row's end beside it rather than in it
 * (`ReorderList`'s handle), so it stands where the row's own marks do.
 */
export const RowFirstLine = createContext<((middle: number | null) => void) | null>(null);

/** The margin that takes a list's parts to the sheet's edges (Android, on a sheet); none elsewhere. */
function useSheetBleed() {
  const inset = useContext(SheetInset);
  return inset === null ? null : { marginHorizontal: -inset };
}

/**
 * Whether a row of the list has a leading column (an icon's tile, a face): read off the row itself, or off the row a
 * swipe (`SwipeRow`) or an opaque view wraps, so a swipeable row keeps its hairline where the others start.
 */
function leads(props: unknown, depth = 0): boolean {
  if (!props || typeof props !== "object" || depth > 2) return false;
  const p = props as { icon?: unknown; leading?: unknown; children?: unknown };
  if (p.icon || p.leading) return true;
  const inner = isValidElement(p.children) ? p.children.props : null;
  return inner ? leads(inner, depth + 1) : false;
}

/** Whether a row leads with a view of its own (a face, a mark): the 40 column on Android. */
const leadsWide = (props: unknown) => Boolean((props as { leading?: unknown } | null)?.leading);

/** A nested row's hairline starts at its own text, moved in with it. */
const nests = (props: unknown) => {
  const p = props as { tree?: unknown; depth?: unknown } | null;
  return (p?.tree === "mid" || p?.tree === "end" ? NEST : 0) + (typeof p?.depth === "number" ? p.depth * NEST : 0);
};

/**
 * A nested row (a tree's branch, a deeper level) belongs to the row above it: on Android it shares that row's
 * container.
 */
const joins = (props: unknown) => {
  const p = props as { tree?: unknown; depth?: unknown } | null;
  return p?.tree === "mid" || p?.tree === "end" || (typeof p?.depth === "number" && p.depth > 0);
};

/**
 * What a grouped list's rows stand on: a card's color, or the sheet's own where they lie flat on it. What rings itself in
 * its ground (a group's pair of faces) reads it; outside a grouped list, the page's color.
 */
export const RowGround = createContext<string | null>(null);

/**
 * Settings as on the iPhone: grouped inset lists with the system's corner and the cards' light edge (no shadow), so a
 * list and a card read as one family; the system's hairlines inset to the text, a faint semibold header above in its
 * own case (never capitals) and a faint footer below. With no rows it draws nothing, never an empty card. On Android,
 * Material 3's list instead (`MaterialList`).
 */
export function GroupedList({ children }: { children?: ReactNode }) {
  const { colors: c, reducedMotion, scheme } = useTheme();
  const bleed = useSheetBleed();
  const plain = useContext(PlainSheet);
  const items = Children.toArray(children).filter(isValidElement);
  if (items.length === 0) return null;
  if (ANDROID) return <MaterialList items={items} bleed={bleed} />;
  if (plain) return <PlainList items={items} bleed={bleed} />;
  return (
    // The rows it opens with appear with the screen, and when the whole group goes its rows go with it: neither fades.
    <LayoutAnimationConfig skipEntering skipExiting>
      <RowGround.Provider value={c.raised}>
        <View style={[styles.list, { backgroundColor: c.raised }, cardEdge(scheme)]}>
          {items.map((child, i) => (
            <Animated.View key={child.key ?? i} entering={reducedMotion ? undefined : ROW_IN}>
              {i > 0 ? (
                <View
                  style={[
                    styles.divider,
                    {
                      backgroundColor: c.separator,
                      // A tile and a face share one leading column, so the text and its hairline start at one place.
                      marginLeft:
                        (leads(child.props) ? GROUPED_ROW.padX + LEAD + 12 : GROUPED_ROW.padX) + nests(child.props),
                    },
                  ]}
                />
              ) : null}
              {child}
            </Animated.View>
          ))}
        </View>
      </RowGround.Provider>
    </LayoutAnimationConfig>
  );
}

/**
 * A plain sheet's list (iOS, `SheetLists`' `flat`): no container, its rows reaching the sheet's edges (their text on the
 * body's margin), a hairline over each row and under the last, from margin to margin.
 */
function PlainList({ items, bleed }: { items: ReactElement[]; bleed: { marginHorizontal: number } | null }) {
  const { colors: c, reducedMotion } = useTheme();
  const line = [styles.divider, styles.plainLine, { backgroundColor: c.separator }];
  return (
    <LayoutAnimationConfig skipEntering skipExiting>
      <RowGround.Provider value={c.grouped}>
        <View style={bleed}>
          {items.map((child, i) => (
            <Animated.View key={child.key ?? i} entering={reducedMotion ? undefined : ROW_IN}>
              <View style={line} />
              {child}
            </Animated.View>
          ))}
          <View style={line} />
        </View>
      </RowGround.Provider>
    </LayoutAnimationConfig>
  );
}

/**
 * Android's list, Material 3's. On a page a segmented list: each row a container of its own on the grouped gray, 2
 * apart, the group's outer corners round and the corners between rows nearly square, with no hairline or outline (a
 * row's ripple keeps to its container). On a sheet (`SheetLists`) the rows lie flat on it from edge to edge. A nested
 * row shares the container of the row above it, so a tree's lines run on unbroken.
 */
function MaterialList({ items, bleed }: { items: ReactElement[]; bleed: { marginHorizontal: number } | null }) {
  const { colors: c, reducedMotion } = useTheme();
  const last = items.length - 1;
  const wide = items.some((child) => leadsWide(child.props));
  return (
    // As on iOS: the rows it opens with come with the screen, and a group that goes takes its rows with it.
    <LayoutAnimationConfig skipEntering skipExiting>
      <RowGround.Provider value={bleed ? c.grouped : c.raised}>
        <WideLead.Provider value={wide}>
          <View style={bleed}>
            {items.map((child, i) => {
              const joined = i > 0 && joins(child.props);
              const top = joined ? 0 : i === 0 ? SEGMENT.outer : SEGMENT.inner;
              const bottom = i < last && joins(items[i + 1]?.props) ? 0 : i === last ? SEGMENT.outer : SEGMENT.inner;
              return (
                <Animated.View
                  key={child.key ?? i}
                  entering={reducedMotion ? undefined : ROW_IN}
                  style={
                    bleed
                      ? null
                      : [
                          m3.segment,
                          {
                            backgroundColor: c.raised,
                            marginTop: i > 0 && !joined ? SEGMENT.gap : 0,
                            borderTopLeftRadius: top,
                            borderTopRightRadius: top,
                            borderBottomLeftRadius: bottom,
                            borderBottomRightRadius: bottom,
                          },
                        ]
                  }
                >
                  {child}
                </Animated.View>
              );
            })}
          </View>
        </WideLead.Provider>
      </RowGround.Provider>
    </LayoutAnimationConfig>
  );
}

interface GroupedHeaderProps {
  children: string;
  aside?: ReactNode;
  /** An ⓘ after the header's words with what the whole group is for; its text shows under the header. */
  hint?: { name: string; text: string };
  /** One line at any width: words that don't fit give way in their middle (a server's long address, its end kept). */
  oneLine?: boolean;
}

/**
 * The small header of a group, semibold in its own case, with `aside` at the end of its line: a small text action. On
 * Android Material's title small (14/20 medium) in the secondary ink, 24 over the group.
 */
export function GroupedHeader({ children, aside, hint, oneLine = false }: GroupedHeaderProps) {
  const bleed = useSheetBleed();
  const small = useSmallText();
  const plain = useContext(PlainSheet);
  if (hint)
    return (
      <HintedHeader aside={aside} hint={hint}>
        {children}
      </HintedHeader>
    );
  return (
    <View style={[aside ? styles.headerRow : null, bleed]}>
      <Text
        variant={small.variant}
        tone={small.tone}
        accessibilityRole="header"
        numberOfLines={oneLine ? 1 : undefined}
        ellipsizeMode={oneLine ? "middle" : undefined}
        style={[styles.header, ANDROID ? m3.header : null, plain ? styles.plainHeader : null, styles.shrink]}
      >
        {headerCase(children)}
      </Text>
      {aside ? <View style={styles.headerAside}>{aside}</View> : null}
    </View>
  );
}

/** The header's words and ⓘ on one line, the aside at its end, the hint's text under them inside the header's room. */
function HintedHeader({ children, aside, hint }: GroupedHeaderProps & { hint: { name: string; text: string } }) {
  const info = useInfoHint({ ...hint, variant: SMALL_TEXT.variant });
  const bleed = useSheetBleed();
  return (
    <View style={[styles.headerRoom, ANDROID ? m3.headerRoom : null, bleed]}>
      <View style={styles.headerLine}>
        <View style={[styles.headerWords, styles.shrink]}>
          <Text
            variant={SMALL_TEXT.variant}
            tone={SMALL_TEXT.tone}
            accessibilityRole="header"
            style={[styles.headerText, ANDROID ? m3.headerText : null, styles.shrink]}
          >
            {headerCase(children)}
          </Text>
          {info.button}
        </View>
        {aside}
      </View>
      {info.text}
    </View>
  );
}

/** The faint explanation under a group (Android: in the secondary ink, Material's body small). */
export function GroupedFooter({
  children,
  hint,
}: {
  children: ReactNode;
  /** An ⓘ after the footer's one sentence, with the rest of the explanation; its text shows under the sentence. */
  hint?: { name: string; text: string };
}) {
  const bleed = useSheetBleed();
  const plain = useContext(PlainSheet);
  const variant = plain ? PLAIN_SMALL.variant : "footnote";
  const tone = plain ? PLAIN_SMALL.tone : FOOTER_TONE;
  const words = typeof children === "string" ? <CodeWords text={children} /> : children;
  if (hint)
    return (
      <View style={[styles.footer, bleed]}>
        <InfoHint {...hint} variant={variant}>
          <Text variant={variant} tone={tone}>
            {words}
          </Text>
        </InfoHint>
      </View>
    );
  return (
    <Text variant={variant} tone={tone} style={[styles.footer, bleed]}>
      {words}
    </Text>
  );
}

/**
 * A row says its help once: a `sub` sentence under the label, or an ⓘ (`hint`) beside it, never both. What must stay in
 * sight beside an ⓘ (who, what is on, why it waits) is its `status`, drawn where `sub` is, as the web's SettingRow.
 */
export type GroupedRowProps = RowProps &
  (
    | { sub?: string; hint?: never; status?: never }
    | {
        /** An ⓘ right after the label: a tap on it shows the note under the row and never presses the row. */
        hint?: { name: string; text: string };
        /** The row's state under the label (a list of names, "In use now"), in the small line's place. */
        status?: string;
        sub?: never;
      }
  );

interface RowProps {
  label: string;
  /**
   * The label in parts, the ones that matched what was typed in semibold (Novo's filter); the same words as `label`,
   * which still names the row for VoiceOver.
   */
  labelParts?: readonly { text: string; mark?: boolean }[];
  /** Lines the label may take (default 1): a setting's long name beside its switch. 0: as many as it needs. */
  labelLines?: number;
  /** A small line under the label: one sentence about the row, when it has no ⓘ. */
  sub?: string;
  /** Our icon before the small line's words (an agent's status, ADR 0084): in their line, in their colour. */
  subIcon?: IconName | null | undefined;
  /** Lines the small line may take (default 1). 0: as many as it needs. */
  subLines?: number;
  /** `amber`: the small line says what waits or ends soon (a link that is full, or with less than a day left). */
  subTone?: "faint" | "amber";
  /**
   * Under the small line, in the text column (a second line of facts). Beside a word button (`action`) it runs on under
   * the button to the row's end: a meter in what the button left of the column was a stub.
   */
  below?: ReactNode;
  /**
   * A line of facts under the small line, in faint, read out with the label (a `below` node is not); it runs on under a
   * word button as `below` does. Two lines at most, as many as it needs with `subLines` 0.
   */
  belowText?: string;
  /** A rounded tile with this icon on the left. */
  icon?: IconName;
  /** On `icon`'s tile in its place: a brand's one-color logo at this address, in the icon's box and color. */
  mark?: string | null;
  /** Anything else on the left (an organization's tile). */
  leading?: ReactNode;
  /** What `leading` says when it is words (an account's place in an order): VoiceOver reads it before the label. */
  leadingSaid?: string;
  /**
   * The value on the right, faint ("Ligadas"). On Android the row's summary under its label instead, as a setting's,
   * unless it comes with `valueLeading`.
   */
  value?: string;
  /**
   * The value in the color of what it says (an invitation's answer: "vai" green, "não vai" red), not faint: `amber`
   * for what waits on a person first (a tool that asks for approval), `ink` for what acts on its own (a tool that
   * changes things).
   */
  valueTone?: "ok" | "danger" | "amber" | "ink";
  /** A short fact about the value, after it on its line ("Pela API"); a sentence goes in `sub`. */
  valueNote?: string;
  /** Drawn just before the value (a picked agent's face, a format's glyph). */
  valueLeading?: ReactNode;
  /**
   * The value is read whole (the account an agent thinks with, how much it asks), never cut at half the row: under
   * the label with its picture (`valueLeading`), always on Android, and on iOS where it would wrap at the row's end,
   * as the system's value cell does.
   */
  wholeValue?: boolean;
  /**
   * The value is a figure (how many people, connectors; a share used): at the row's end on Android too, Material's
   * trailing supporting text, as iOS has it. Under the label as a summary a bare "2" read as a broken line.
   */
  figure?: boolean;
  /**
   * The value changes in its row through the system's choice (an action list), not on a screen: the small up-down
   * mark after the value, where a chevron would be.
   */
  menu?: boolean;
  /** A chevron: it opens a screen. */
  chevron?: boolean;
  /**
   * A row of a split's list (ADR 0212: two panes on a regular-width window), whose page opens beside the list instead
   * of over it: lit while that page shows (true), plain otherwise (false), and never a chevron or the held light of a
   * row that opens a screen. Left out everywhere else.
   */
  selected?: boolean;
  /** Three dots: it opens a sheet of actions. */
  more?: boolean;
  /**
   * The row's actions in the system's menu, from a "…" that is a button of its own at the row's end (`RowMenu`); a tap
   * on the rest of the row does what `onPress` says (a person's row opens the conversation). VoiceOver offers each
   * action as the row's.
   */
  actions?: RowMenuProps;
  /**
   * With no three dots of its own, their room kept at the row's end: in a list where only some rows open a menu, every
   * row's buttons stay in one column (a row without the dots had its buttons pushed out to where the dots stand).
   */
  moreRoom?: boolean;
  /** Whether this option is chosen. Android shows the kind of choice at the start of the row. */
  checked?: boolean;
  /**
   * `checked` is one of several picks (a list that takes many): on Android a checkbox at the row's start, where a radio
   * would say only one is taken. iOS checks each chosen one at the end alike.
   */
  many?: boolean;
  /** A switch on the right (the whole row toggles). */
  toggle?: boolean;
  danger?: boolean;
  /**
   * The label alone in the middle of the row: a lone action in its own group ("Apagar evento"), as the system's. On
   * Android a list item at the start, led by `icon` (a destructive one by the trash), as Material's.
   */
  centered?: boolean;
  /** The label in the accent: a row that adds to the list above it ("Adicionar pessoa ou agente"), as the system's. */
  accent?: boolean;
  /** The label in faint: something listed that won't count. */
  faint?: boolean;
  /**
   * The label in the color of the state it says (a computer's "Online" green, "Paused" amber, "Offline" in the quiet
   * secondary label), as `valueTone` does for a value.
   */
  labelTone?: "ok" | "amber" | "quiet";
  /**
   * A word button at the row's end, before its marks (an agent's "View screen" on a computer's page): the kit's small
   * secondary button, on the label's line, or under the words it would squeeze past two lines (`buttonUnder`, for words
   * asked whole). `said` names it for VoiceOver, which has it as one of the row's actions.
   * `disabled`: the button alone is off, the row stays whole (an app an agent will connect once it is named). `main`:
   * the screen's one next step, in the ink.
   */
  action?: { label: string; said?: string; onPress: () => void; disabled?: boolean; main?: boolean };
  disabled?: boolean;
  onPress?: () => void;
  /** An × at the row's end that takes it off the list; VoiceOver merges it into the row, so it is the row's action too. */
  remove?: { label: string; onPress: () => void };
  /** What a swipe on the row does (`SwipeRow` around it): VoiceOver, which can't swipe it, has it as the row's action. */
  swiped?: { label: string; onPress: () => void };
  /**
   * Buttons at the row's end in place of its value (a cargo's ▲ ▼ while the order changes), each a finger's target;
   * VoiceOver merges them into the row too, as its actions.
   */
  buttons?: readonly RowButton[];
  /**
   * The web's MediaRow: the lead, the label and what ends it on one line, `sub` and `below` under them at the row's
   * full width. For a row whose lead would otherwise sit beside three lines or more, or beside a label that may wrap:
   * the lead stays on the label's middle, never above a one-line label.
   */
  media?: boolean;
  /**
   * A tree of rows (phones under the computer they're plugged into): `host` draws the trunk down from its portrait,
   * `mid` and `end` move in and branch off it (`end` closes the trunk).
   */
  tree?: "host" | "mid" | "end";
  /** A level in a tree of any depth (a folder picker): moved in a step per level, a thin guide line per level. */
  depth?: number;
  onLongPress?: () => void;
}

export interface RowButton {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}

/** One row of a group: icon tile, label, the value in faint, a chevron, a check or a switch. */
export function GroupedRow({ hint, status, ...props }: GroupedRowProps) {
  const row = status ? { ...props, sub: status } : props;
  return hint ? <HintedRow {...row} hint={hint} /> : <Row {...row} />;
}

/** VoiceOver merges a button inside the row's button into it: the row reads the note out with its label. */
function HintedRow({ hint, ...props }: RowProps & { hint: { name: string; text: string } }) {
  // Follows the label, or shares the controls' line when accessibility text needs the whole width.
  const info = useInfoHint({ ...hint, variant: "body" });
  return (
    <View>
      <Row {...props} said={hint.text} labelAfter={info.button} />
      <View style={[styles.hint, info.open ? styles.hintOpen : null]}>{info.text}</View>
    </View>
  );
}

function Row({
  label,
  labelParts,
  labelLines: requestedLabelLines,
  sub,
  subIcon,
  subLines: requestedSubLines,
  subTone = "faint",
  below,
  belowText,
  icon,
  mark,
  leading,
  leadingSaid,
  value,
  valueTone,
  valueNote,
  valueLeading,
  wholeValue = false,
  figure = false,
  chevron: opensScreen = false,
  selected,
  menu = false,
  more = false,
  moreRoom = false,
  actions,
  checked,
  many = false,
  toggle,
  danger = false,
  centered = false,
  accent = false,
  faint = false,
  labelTone,
  action,
  disabled = false,
  onPress,
  remove,
  swiped,
  buttons,
  media = false,
  tree,
  depth = 0,
  onLongPress,
  said,
  labelAfter,
}: RowProps & { said?: string; labelAfter?: ReactNode }) {
  const { colors: c } = useTheme();
  const { width, fontScale, fullWidth } = useRowType();
  const layout = listTextLayout(
    ANDROID ? "android" : "ios",
    fontScale,
    requestedLabelLines,
    requestedSubLines,
    toggle !== undefined,
  );
  const { labelLines, subLines } = layout;
  const summaryLines = wholeValue ? 0 : layout.summaryLines;
  const valueMeasured = [width, fontScale, label, value].join("\n");
  const [valueWrapped, setValueWrapped] = useState<string | null>(null);
  const stacked = layout.stacked || (wholeValue && valueWrapped === valueMeasured);
  // iOS: the row keeps the "…"'s room in its line and the menu is drawn over that room from outside the row's press,
  // where Android's "…" (an icon button of ours, which takes its own touch) stands in the line itself.
  const menuOver = !ANDROID && Boolean(actions?.items.length);
  const rowBox = useRef<ComponentRef<typeof View>>(null);
  const menuRoom = useRef<ComponentRef<typeof View>>(null);
  const [menuAt, setMenuAt] = useState<{ left: number; top: number } | null>(null);
  const placeMenu = () => {
    const box = rowBox.current;
    if (!box) return;
    menuRoom.current?.measureLayout(box, (left, top) =>
      setMenuAt((was) => (was?.left === left && was.top === top ? was : { left, top })),
    );
  };
  // On a sheet (Android): the list lies flat there, and a row's icon is the list's plain one, not a tile.
  const onSheet = useContext(SheetInset) !== null;
  const wideLead = useContext(WideLead);
  const small = useSmallText();
  // A split's row opens its page beside the list: no chevron, it isn't a screen over this one (ADR 0212).
  const chevron = opensScreen && selected === undefined;
  // A value's quiet color: the system's secondary label on iOS, the secondary ink on Android (Material's, at 4.5:1).
  const quiet = ANDROID ? c.muted : c.label2;
  // Off, the row's marks fade and its words go faint, never fainter: what says why it is off stays readable. The lines
  // under the label go faint with it: Android draws them darker than faint, which put them over their own label.
  const dim = disabled ? styles.off : null;
  const underTone = disabled ? "faint" : small.tone;
  const tone = disabled
    ? c.faint
    : danger
      ? c.danger
      : accent
        ? c.agent
        : faint
          ? c.faint
          : labelTone === "ok"
            ? c.ok
            : labelTone === "amber"
              ? c.amberInk
              : labelTone === "quiet"
                ? quiet
                : c.ink;
  const valueColor =
    valueTone === "ok"
      ? c.ok
      : valueTone === "danger"
        ? c.danger
        : valueTone === "amber"
          ? c.amberInk
          : valueTone === "ink"
            ? c.ink2
            : quiet;
  // On Android and at accessibility sizes, stack a setting and its note under the label. Keep short counts at the end.
  const trailing = (valueLeading && !wholeValue) || (figure && inlineFigure(fullWidth, value));
  const summary = stacked && !trailing ? [value, valueNote].filter(Boolean).join(" · ") : "";
  const choice = rowChoice(ANDROID ? "android" : "ios", checked, many);
  const leadingChoice = choice?.role === "checkbox" || choice?.role === "radio";
  // Android: a lone action leads with its icon (the trash for a destructive one), and a row on a sheet with the list's
  // plain 24 icon rather than a tile.
  const plainIcon = ANDROID
    ? centered
      ? (icon ?? (danger ? "trash" : undefined))
      : onSheet
        ? icon
        : undefined
    : undefined;
  // A switch answers the finger as it flips, as `Toggle` does: the system's switch feel for where it lands (Android's
  // on or off, iOS's selection tick). An option not yet chosen (`checked` false) ticks as it is chosen on iOS, as the
  // app's pickers do (`PickerSheet`), where Android's lists give a pick none. The chosen one and a plain row give none.
  const press =
    (toggle !== undefined || (checked === false && !ANDROID)) && onPress
      ? () => {
          if (toggle !== undefined) haptics.toggle(!toggle);
          else haptics.selection();
          onPress();
        }
      : onPress;
  // What goes under the label goes under the lead too: the lead, the label and the end share one centred line.
  const flat = media && Boolean(icon || leading);
  const separate =
    fullWidth &&
    !tree &&
    !depth &&
    !leadingChoice &&
    !action &&
    !actions &&
    !buttons &&
    !remove &&
    (toggle !== undefined || (chevron && Boolean(icon)));
  const hasUnder = Boolean(summary || sub || below || belowText);
  // How many lines the label, the value under it and the small line took as laid out: one each until their text says
  // otherwise.
  const [laid, setLaid] = useState({ label: 1, summary: 1, sub: 1 });
  const [belowLines, setBelowLines] = useState(1);
  const measured = [width, fontScale, label, sub, action?.label].join("\n");
  const [squeezed, setSqueezed] = useState<string | null>(null);
  const actionUnder = action !== undefined && squeezed === measured;
  const linesOf = (part: "label" | "summary" | "sub") => (e: TextLayoutEvent) => {
    const n = Math.max(1, e.nativeEvent.lines.length);
    setLaid((was) => (was[part] === n ? was : { ...was, [part]: n }));
    // A media row's small line has the row's width already: only its label stands beside the button.
    if (action && !(flat && part === "sub")) setSqueezed((was) => buttonUnder(was, measured, n));
  };
  // Where a wrapped label's last line ends, for the ⓘ after it (`labelAfter`): beside the first line it stood far from
  // the words that end the label, as if it were the switch's.
  const [tail, setTail] = useState<{ x: number; y: number } | null>(null);
  const tailOf = (e: TextLayoutEvent) => {
    const { lines } = e.nativeEvent;
    const last = lines.length > 1 ? lines[lines.length - 1] : undefined;
    const next = last ? { x: last.x + last.width, y: last.y } : null;
    setTail((was) => (was?.x === next?.x && was?.y === next?.y ? was : next));
    if (labelLines !== 1) linesOf("label")(e);
  };
  // Past two lines of text, or with more under them (`below`): the row is tall, its label starting where a one-line
  // row's does, and the tile and what is on the right stay on the label's first line, as the system lists do with three
  // lines. Up to two (a label and its small line, or a label that wraps once) everything is centred on the row, as a
  // two-line row is on both systems: on the label's first line the tile stood above the words and the small line read
  // as hanging under it. Android's list puts everything at the top past two lines of text (the lead, the words and the
  // end alike), and a tree's rows there too, so its lines meet the portraits.
  const wraps = laid.label + (sub ? laid.sub : 0) + (summary ? 1 : 0) > 2;
  const tall =
    !flat &&
    (ANDROID
      ? Boolean(tree) ||
        laid.label +
          (summary ? laid.summary : 0) +
          (sub ? laid.sub : 0) +
          (below ? belowLines : 0) +
          (belowText ? 1 : 0) >
          2
      : Boolean(below) || Boolean(belowText) || ((labelLines !== 1 || subLines !== 1) && wraps));
  // A media row's head (its lead, its label and its end) with a label that wraps: on the label's first line on iOS,
  // at the top past two lines on Android (Material's three-line item).
  const headFirst = flat && laid.label > (ANDROID ? 2 : 1);
  const line = alignToLabel(os, tall || headFirst, separate) ? textLineOf("body", fontScale) : null;
  const onLine = (size: number) => (line ? [leadBox(line, size), styles.onLine] : null);
  // Android: Material's heights, by the lines under the label (none, one, two or more).
  const underLines = (summary ? laid.summary : 0) + (sub ? 1 : 0) + (below ? 1 : 0) + (belowText ? 1 : 0);
  const m3Height = underLines === 0 ? M3_ROW.oneLine : underLines === 1 ? M3_ROW.twoLine : M3_ROW.threeLine;
  // The switch is taller than the label's line: its middle on the line's, overhanging it into the row's padding, so it
  // sits level with a one-line label and the row stays a one-line row's height (from the line's top it hung 3 points
  // low and made the row 6 taller).
  const switchOnLine = line
    ? { marginTop: line.middle - SWITCH_H / 2, marginBottom: line.height - line.middle - SWITCH_H / 2 }
    : null;
  // Words that may wrap: the icon's tile stays centred on the label's first line, as on a one-line row, and takes no
  // more than that line's height, so a label that fits on one line looks and measures as a one-line row (from the
  // row's top the 30-point tile's middle stood 4 points under the label's and made the row 60 tall).
  const tileOnLine = line
    ? { marginTop: line.middle - TILE / 2, marginBottom: line.height - line.middle - TILE / 2 }
    : null;
  // The ×'s and the row buttons' finger circles likewise: the glyph in each circle's middle, so on the label's line with
  // the row's own marks (from the line's top the circles left the × 4 points over the label and a button 3 under it).
  const buttonOnLine = line
    ? { marginTop: line.middle - TOUCH / 2, marginBottom: line.height - line.middle - TOUCH / 2 }
    : null;
  // Where the label's first line reads from the row's top, for a handle a list draws beside the row (`RowFirstLine`):
  // while the row tops what ends it (iOS past one line; Android past two, as Material's list item), or null.
  const tellLine = useContext(RowFirstLine);
  const lineMiddle =
    tellLine && (tall || headFirst)
      ? (tall && !ANDROID ? GROUPED_ROW.tallPadY : GROUPED_ROW.padY) + (line ?? textLineOf("body", fontScale)).middle
      : null;
  useLayoutEffect(() => {
    tellLine?.(lineMiddle);
  }, [tellLine, lineMiddle]);
  // A pressed row button: the sunken fill on iOS; Android's press is its ripple.
  const pressedFill = ANDROID ? null : { backgroundColor: c.sunken };
  const plainColor = centered ? tone : danger ? c.danger : c.muted;
  // A level's guide runs down the middle of its row's lead: on Android after the choice mark, in the lead's own column (the
  // plain icon's 24 on a sheet, the avatar's 40 elsewhere).
  const guideX = ANDROID
    ? M3_ROW.padX + (leadingChoice ? M3_ROW.icon + M3_ROW.gap : 0) + (plainIcon ? M3_ROW.icon : LEAD_COLUMN) / 2
    : TREE_X;
  const leadIn = (
    <>
      {/* One column for whatever leads (an icon's tile, a 24 to 36 face, a mark): the text, and the hairline above,
          start at 64 in every row, so a list mixing tiles and faces reads as one column (Android: the 40 column, the
          text at 68). */}
      {plainIcon ? (
        <View style={[wideLead ? styles.lead : m3.icon, dim]}>
          {mark ? (
            <MarkIcon uri={mark} fallback={plainIcon} size={M3_ROW.icon} color={plainColor} />
          ) : (
            <Icon name={plainIcon} size={M3_ROW.icon} color={plainColor} />
          )}
        </View>
      ) : icon && !centered ? (
        // A lone action's words stand alone in the middle of its row on iOS: no tile beside them.
        <View style={[styles.lead, tileOnLine, dim]}>
          {/* The system Settings' 30-point tile, in the 36 column: 11 from the row's top and bottom. Android's is the
              list's 40dp avatar size, its column's whole width. */}
          <IconTile icon={icon} danger={danger} mark={mark ?? null} />
        </View>
      ) : null}
      {leading ? <View style={[styles.lead, dim]}>{leading}</View> : null}
    </>
  );
  // Android's mark of a choice, on the middle of the tile or the face after it, else of the label's first line: at the
  // top of a three-line row it stood over both.
  const lead = leadingChoice ? (
    <View style={m3.choice}>
      <View style={[m3.icon, { minHeight: textLineOf("body", fontScale).height }, dim]}>
        {choice.role === "checkbox" ? <CheckboxMark on={Boolean(checked)} /> : <RadioMark on={Boolean(checked)} />}
      </View>
      {leadIn}
    </View>
  ) : (
    leadIn
  );
  // An address alone beside a button took its last letters to a second line ("marina@exampl" over "e.com").
  const wordsOf = (text: string) => (isEmail(label) ? breaksAfterAt(text) : text);
  const words = wordsOf(label);
  const labelText = (
    <>
      {labelAfter && !separate ? (
        <View style={styles.labelLine}>
          <Text
            variant="body"
            numberOfLines={labelLines}
            onTextLayout={tailOf}
            style={[styles.shrink, { color: tone }]}
          >
            {labelParts
              ? labelParts.map((part, i) =>
                  part.mark ? (
                    // biome-ignore lint/suspicious/noArrayIndexKey: segments of one fixed text
                    <Text key={i} variant="body" style={[{ color: tone }, styles.marked]}>
                      {wordsOf(part.text)}
                    </Text>
                  ) : (
                    wordsOf(part.text)
                  ),
                )
              : words}
            {LABEL_SLACK}
          </Text>
          {/* Wrapped: its room stays in the line, so the words keep their breaks, and the ⓘ follows the last word as
              far as on one line (`LABEL_SLACK`). */}
          {tail ? <View style={styles.tailRoom} /> : null}
          {tail ? (
            <View style={[styles.tail, { left: tail.x + LABEL_GAP, top: tail.y }]}>{labelAfter}</View>
          ) : (
            labelAfter
          )}
        </View>
      ) : (
        <Text
          variant="body"
          numberOfLines={labelLines}
          {...(labelLines !== 1 ? { onTextLayout: linesOf("label") } : {})}
          style={[{ color: tone }, centered && !ANDROID ? styles.centered : null]}
        >
          {labelParts
            ? labelParts.map((part, i) =>
                part.mark ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: segments of one fixed text
                  <Text key={i} variant="body" style={[{ color: tone }, styles.marked]}>
                    {wordsOf(part.text)}
                  </Text>
                ) : (
                  wordsOf(part.text)
                ),
              )
            : words}
        </Text>
      )}
    </>
  );
  const summaryText = summary ? (
    // A long value (a person's whole name) wraps onto a second line rather than being cut.
    <Text
      variant={SMALL_TEXT.variant}
      numberOfLines={summaryLines}
      onTextLayout={linesOf("summary")}
      style={{ color: disabled ? c.faint : valueColor }}
    >
      {isEmail(summary) ? breaksAfterAt(summary) : summary}
    </Text>
  ) : null;
  const lines = (
    <>
      {summaryText && wholeValue && valueLeading ? (
        // Its picture on the name's first line, the name's lines in a column of their own.
        <View style={styles.wholeValue}>
          <View style={[{ height: 2 * textLineOf(SMALL_TEXT.variant, fontScale).middle }, styles.onLine, dim]}>
            {valueLeading}
          </View>
          <View style={styles.shrink}>{summaryText}</View>
        </View>
      ) : (
        summaryText
      )}
      {sub ? (
        <Text
          variant={small.variant}
          tone={underTone}
          numberOfLines={subLines}
          {...(subLines !== 1 ? { onTextLayout: linesOf("sub") } : {})}
          style={!disabled && subTone === "amber" ? { color: c.amberInk } : null}
        >
          {subIcon ? (
            <InlineIcon
              name={subIcon}
              variant={small.variant}
              color={!disabled && subTone === "amber" ? c.amberInk : c[underTone]}
            />
          ) : null}
          {sub}
        </Text>
      ) : null}
    </>
  );
  const beneath = (
    <>
      {below && ANDROID ? (
        <View
          onLayout={(e) => {
            const n = e.nativeEvent.layout.height > BELOW_ONE_LINE_MAX ? 2 : 1;
            setBelowLines((was) => (was === n ? was : n));
          }}
        >
          {below}
        </View>
      ) : (
        below
      )}
      {belowText ? (
        <Text variant={small.variant} tone={underTone} numberOfLines={subLines === 0 ? 0 : summaryLines}>
          {belowText}
        </Text>
      ) : null}
    </>
  );
  const under = (
    <>
      {lines}
      {beneath}
    </>
  );
  // Beside the words the small button's middle is on the label's line, as the switch's: it overhangs the line into the
  // row's padding.
  const button = action ? (
    <View
      style={
        actionUnder
          ? styles.buttonUnder
          : line
            ? {
                marginTop: line.middle - BUTTON_SIZES.sm.height / 2,
                marginBottom: line.height - line.middle - BUTTON_SIZES.sm.height / 2,
              }
            : null
      }
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <Button
        variant={action.main ? "primary" : "secondary"}
        size="sm"
        label={action.label}
        onPress={action.onPress}
        disabled={disabled || Boolean(action.disabled)}
      />
    </View>
  ) : null;
  const endLines = wholeValue
    ? {
        numberOfLines: 0,
        onTextLayout: (e: TextLayoutEvent) => {
          const n = e.nativeEvent.lines.length;
          setValueWrapped((was) => valueUnder(was, valueMeasured, n));
        },
      }
    : { numberOfLines: 1 };
  const end = (
    <>
      {summary ? null : valueLeading || valueNote ? (
        <View
          style={[
            styles.value,
            styles.valued,
            valueNote ? styles.noted : null,
            line ? { minHeight: line.height } : null,
          ]}
        >
          {valueLeading}
          {value ? (
            <Text variant="body" {...endLines} style={[styles.shrink, { color: valueColor }]}>
              {value}
            </Text>
          ) : null}
          {valueNote ? (
            <Text variant="footnote" numberOfLines={1} style={{ color: quiet }}>
              {valueNote}
            </Text>
          ) : null}
        </View>
      ) : value ? (
        <View style={[styles.value, line ? { minHeight: line.height, justifyContent: "center" } : null]}>
          <Text variant="body" {...endLines} style={[styles.shrink, { color: valueColor }]}>
            {value}
          </Text>
        </View>
      ) : null}
      {actionUnder ? null : button}
      {/* iOS's marks at the end. Android's list has none: the value is the summary, a choice its leading mark, and a row that
          opens a screen says so by opening it. */}
      {menu && !ANDROID ? (
        <View style={[onLine(ROW_MARK.menu), dim]}>
          <MenuMark />
        </View>
      ) : null}
      {checked && !ANDROID ? (
        <View style={[onLine(ROW_MARK.check), dim]}>
          <CheckMark />
        </View>
      ) : null}
      {toggle !== undefined ? (
        <View style={[switchOnLine, dim]}>
          <ToggleSwitch value={toggle} />
        </View>
      ) : null}
      {remove ? (
        // A finger's target around the glyph, lit under the finger as the row's other buttons are (Android: Material's
        // ripple around it); it takes the glyph's place in the row (the circle reaches into the row's padding), so the
        // row keeps its height.
        <Pressable
          onPress={remove.onPress}
          disabled={disabled}
          unstable_pressDelay={PRESS_DELAY}
          android_ripple={rippleOf(c.ripple, ICON_RIPPLE)}
          accessibilityRole="button"
          accessibilityLabel={remove.label}
          style={({ pressed }) => [styles.button, styles.remove, buttonOnLine, pressed ? pressedFill : null]}
        >
          <View style={dim}>
            <Icon name="x" size={REMOVE_GLYPH} color={ANDROID ? c.muted : c.faint} />
          </View>
        </Pressable>
      ) : null}
      {buttons?.length ? (
        <View style={[styles.buttons, ANDROID ? m3.buttons : null, buttonOnLine]}>
          {buttons.map((b) => (
            <Pressable
              key={b.label}
              onPress={b.onPress}
              disabled={disabled || b.disabled}
              unstable_pressDelay={PRESS_DELAY}
              android_ripple={rippleOf(c.ripple, ICON_RIPPLE)}
              accessibilityRole="button"
              accessibilityLabel={b.label}
              accessibilityState={{ disabled: disabled || Boolean(b.disabled) }}
              style={({ pressed }) => [
                styles.button,
                disabled || b.disabled ? styles.buttonOff : pressed ? pressedFill : null,
              ]}
            >
              <Icon name={b.icon} size={BUTTON_GLYPH} color={ANDROID ? c.muted : c.ink2} />
            </Pressable>
          ))}
        </View>
      ) : null}
      {actions?.items.length ? (
        menuOver ? (
          // Only the "…"'s room: the menu is drawn over it from outside the row (below).
          <View ref={menuRoom} onLayout={placeMenu} style={[styles.menu, buttonOnLine, ROW_MENU_ROOM]} />
        ) : (
          // The menu's own touch: its icon button takes the finger, so a tap on the "…" never presses the row as
          // well; as the finger lands, what an action will need starts to load (`onOpen`). A row that is off takes no
          // touch there.
          <View
            style={[styles.menu, m3.menu, buttonOnLine, dim]}
            pointerEvents={disabled ? "none" : "auto"}
            onStartShouldSetResponder={() => true}
            {...(actions.onOpen ? { onTouchStart: actions.onOpen } : {})}
          >
            <RowMenu label={actions.label} items={actions.items} {...(actions.title ? { title: actions.title } : {})} />
          </View>
        )
      ) : null}
      {/* After the row's own buttons: the mark says what a tap on the rest of the row opens. */}
      {chevron && !ANDROID ? (
        <View style={[onLine(ROW_MARK.disclosure), dim]}>
          <Disclosure />
        </View>
      ) : null}
      {more ? (
        <View style={[onLine(MORE_GLYPH), dim]}>
          <Icon name="more" size={MORE_GLYPH} color={quiet} />
        </View>
      ) : moreRoom ? (
        <View style={[onLine(MORE_GLYPH), styles.moreRoom]} />
      ) : null}
    </>
  );
  // VoiceOver reads the row as one: its ×, its buttons and its menu's actions are its actions (none while it is off,
  // as none of them takes a touch then).
  const a11y = disabled
    ? []
    : [
        ...(remove ? [{ name: "delete", label: remove.label, run: remove.onPress }] : []),
        ...(swiped ? [{ name: "swiped", label: swiped.label, run: swiped.onPress }] : []),
        ...(action && !action.disabled
          ? [{ name: "action", label: action.said ?? action.label, run: action.onPress }]
          : []),
        ...(buttons ?? []).filter((b) => !b.disabled).map((b) => ({ name: b.label, label: b.label, run: b.onPress })),
        ...(actions?.items ?? []).map((a) => ({ name: a.label, label: a.label, run: a.onPress })),
      ];
  const row = (
    <RowPressable
      onPress={press}
      {...(onLongPress ? { onLongPress } : {})}
      android_ripple={rippleOf(c.ripple)}
      // iOS: a row that opens a screen stays lit until that screen covers it; a switch's row answers with its switch,
      // and a row a tap does nothing on (one's own, among people) doesn't light as if it did.
      // Android: every row ripples under the finger, a switch's too (the whole row toggles), and none stays lit.
      hold={chevron && !ANDROID}
      light={ANDROID || (toggle === undefined && press !== undefined)}
      // A row of buttons stays enabled with nothing to press itself: VoiceOver still offers its actions.
      disabled={disabled || (!onPress && !a11y.length)}
      accessibilityRole={toggle !== undefined ? "switch" : (choice?.role ?? "button")}
      // The row is one element to VoiceOver: its own label stands for every word inside, its small line too.
      accessibilityLabel={[leadingSaid, label, sub, belowText, said, value, valueNote].filter(Boolean).join(", ")}
      {...(a11y.length
        ? {
            accessibilityActions: a11y.map(({ name, label }) => ({ name, label })),
            onAccessibilityAction: (e: AccessibilityActionEvent) =>
              a11y.find((a) => a.name === e.nativeEvent.actionName)?.run(),
          }
        : {})}
      accessibilityState={{
        disabled,
        ...(choice?.state ?? (selected !== undefined ? { selected } : {})),
        ...(toggle !== undefined ? { checked: toggle } : {}),
      }}
      style={[
        styles.row,
        ANDROID ? [m3.row, { minHeight: m3Height }] : null,
        flat || separate ? styles.media : tall ? (ANDROID ? m3.tall : styles.tall) : null,
        tree === "mid" || tree === "end" ? styles.nested : null,
        depth > 0 ? { paddingLeft: GROUPED_ROW.padX + depth * NEST } : null,
        // The open page's row: the ink faint over it on iOS; Material's selected item on Android (the tonal fill, its
        // corners round inside the row's container).
        selected
          ? ANDROID
            ? [m3.selected, { backgroundColor: c.tonal }]
            : { backgroundColor: withAlpha(c.ink, SELECTED_TINT) }
          : null,
      ]}
    >
      {tree ? <TreeLines tree={tree} color={c.line2} /> : null}
      {Array.from({ length: depth }, (_, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: one guide per level, never reordered
          key={i}
          pointerEvents="none"
          style={[styles.guide, { left: guideX + i * NEST, backgroundColor: c.line2 }]}
        />
      ))}
      {separate ? (
        <>
          {icon || leading ? (
            <View style={styles.mediaHead}>
              {lead}
              <View style={styles.grow} />
              {labelAfter}
              {end}
            </View>
          ) : null}
          {labelText}
          {under}
          {!icon && !leading ? (
            <View style={styles.separateEnd}>
              {labelAfter}
              {end}
            </View>
          ) : null}
        </>
      ) : flat ? (
        <>
          <View style={[styles.mediaHead, ANDROID ? m3.mediaHead : null, headFirst ? styles.firstLine : null]}>
            {lead}
            <View style={styles.grow}>{labelText}</View>
            {end}
          </View>
          {/* Under the face and the words, never under the choice's mark: the mark answers for the whole row. */}
          {hasUnder ? <View style={leadingChoice ? m3.underMark : null}>{under}</View> : null}
          {actionUnder ? button : null}
        </>
      ) : action && (below || belowText || actionUnder) ? (
        <>
          {lead}
          <View style={styles.grow}>
            <View style={[styles.buttonHead, tall ? styles.firstLine : null]}>
              <View style={styles.grow}>
                {labelText}
                {lines}
              </View>
              {end}
            </View>
            {beneath}
            {actionUnder ? button : null}
          </View>
        </>
      ) : (
        <>
          {lead}
          <View style={styles.grow}>
            {labelText}
            {under}
          </View>
          {end}
        </>
      )}
    </RowPressable>
  );
  if (!menuOver || !actions) return row;
  // iOS: the system's menu is a SwiftUI view, and inside the row's press a tap on the "…" also pressed the row (a
  // person's conversation opened under the menu). Over the row, a sibling of its press, the touch is the menu's alone:
  // nothing it lands on is inside the row. It stands where the row keeps its room (measured once laid out, hidden until
  // then); VoiceOver has its actions as the row's own, so the "…" is not a second element to it. As the finger lands,
  // what an action will need starts to load (`onOpen`); a row that is off takes no touch there.
  return (
    <View ref={rowBox} onLayout={placeMenu}>
      {row}
      <View
        style={[styles.menuOver, menuAt ?? styles.menuUnplaced, dim]}
        pointerEvents={disabled || !menuAt ? "none" : "auto"}
        onStartShouldSetResponder={() => true}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        {...(actions.onOpen ? { onTouchStart: actions.onOpen } : {})}
      >
        <RowMenu label={actions.label} items={actions.items} {...(actions.title ? { title: actions.title } : {})} />
      </View>
    </View>
  );
}

/** The trunk and the branch beside a nested row: hairlines in the list's divider color. */
function TreeLines({ tree, color }: { tree: NonNullable<RowProps["tree"]>; color: string }) {
  if (tree === "host") return <View pointerEvents="none" style={[styles.trunkHost, { backgroundColor: color }]} />;
  return (
    <>
      {tree === "mid" ? <View pointerEvents="none" style={[styles.trunk, { backgroundColor: color }]} /> : null}
      <View pointerEvents="none" style={[styles.branch, { borderColor: color }]} />
    </>
  );
}

interface GroupedFieldProps {
  label: string;
  /** An ⓘ right after the label, with the field's explanation. */
  hint?: { name: string; text: string };
  children: ReactNode;
  onPress?: () => void;
  /**
   * The label and its ⓘ on a line of their own, the value under them at the row's whole width (a form whose values
   * are lists of tokens, as the web's forms put labels over their fields).
   */
  stacked?: boolean;
}

/**
 * A labeled field row ("Nome", "Seu @"): the label in a fixed column, the value or an input after it;
 * with `onPress`, the whole row opens a screen (a chevron on the right). On Android every field is stacked, its label
 * over its value, as Material's text fields have it.
 */
export function GroupedField({ label, hint, children, onPress, stacked = false }: GroupedFieldProps) {
  const layout = listTextLayout(ANDROID ? "android" : "ios", useFontScale());
  if (stacked || layout.stacked)
    return (
      <StackedField label={label} {...(hint ? { hint } : {})} {...(onPress ? { onPress } : {})}>
        {children}
      </StackedField>
    );
  if (hint)
    return (
      <HintedField label={label} hint={hint} onPress={onPress}>
        {children}
      </HintedField>
    );
  const body = (
    <>
      <Text variant="callout" tone="muted" style={styles.key}>
        {label}
      </Text>
      <View style={styles.grow}>{children}</View>
      {onPress ? <Disclosure /> : null}
    </>
  );
  if (!onPress) return <View style={styles.field}>{body}</View>;
  return (
    <RowPressable onPress={onPress} hold accessibilityRole="button" accessibilityLabel={label} style={styles.field}>
      {body}
    </RowPressable>
  );
}

/**
 * A field whose label has an ⓘ, at the row's end (after the value, before the chevron). With `onPress` the row's button lies under the label and the value rather than
 * around them: inside another button the ⓘ would be part of it to VoiceOver, never a button of its own.
 */
function HintedField({ label, hint, children, onPress }: GroupedFieldProps & { hint: { name: string; text: string } }) {
  const info = useInfoHint({ ...hint, variant: "callout" });
  const passive = onPress ? "none" : "auto";
  return (
    <View>
      <View style={styles.field}>
        {onPress ? (
          <RowPressable
            onPress={onPress}
            hold
            accessibilityRole="button"
            accessibilityLabel={label}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {/* The label has its whole column, as a field's with no ⓘ: sharing it with the ⓘ broke a two-word label in
            two lines. The ⓘ goes after the value, before the chevron. */}
        <View
          pointerEvents={passive}
          style={styles.key}
          accessibilityElementsHidden={Boolean(onPress)}
          importantForAccessibility={onPress ? "no-hide-descendants" : "auto"}
        >
          <Text variant="callout" tone="muted">
            {label}
          </Text>
        </View>
        <View style={styles.grow} pointerEvents={passive}>
          {children}
        </View>
        {info.button}
        {onPress ? (
          <View pointerEvents="none">
            <Disclosure />
          </View>
        ) : null}
      </View>
      <View style={[styles.hint, info.open ? styles.hintOpen : null]}>{info.text}</View>
    </View>
  );
}

/**
 * `GroupedField stacked`: the label (and its ⓘ, on the label's line) over the value, the value at the row's whole
 * width; with `onPress` the row's button lies under them, as `HintedField`'s, and a chevron ends the row (iOS). On
 * Android every field: the label in Material's label medium (12/16 medium), the row at least a list item's 56.
 */
function StackedField({ label, hint, children, onPress }: Omit<GroupedFieldProps, "stacked">) {
  const { colors: c } = useTheme();
  const info = useInfoHint({ name: hint?.name ?? "", text: hint?.text ?? "", variant: "footnote" });
  const passive = onPress ? "none" : "auto";
  return (
    <View>
      <View style={[styles.stack, ANDROID ? m3.stack : null]}>
        {onPress ? (
          <RowPressable
            onPress={onPress}
            android_ripple={rippleOf(c.ripple)}
            hold={!ANDROID}
            accessibilityRole="button"
            accessibilityLabel={label}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        <View style={styles.grow} pointerEvents="box-none">
          <View style={styles.keyLine} pointerEvents="box-none">
            <View
              pointerEvents={passive}
              style={styles.shrink}
              accessibilityElementsHidden={Boolean(onPress)}
              importantForAccessibility={onPress ? "no-hide-descendants" : "auto"}
            >
              <Text variant="footnote" tone="muted" style={ANDROID ? m3.fieldLabel : null}>
                {label}
              </Text>
            </View>
            {hint ? info.button : null}
          </View>
          <View style={styles.stackValue} pointerEvents={passive}>
            {children}
          </View>
        </View>
        {onPress && !ANDROID ? (
          <View pointerEvents="none">
            <Disclosure />
          </View>
        ) : null}
      </View>
      {hint ? <View style={[styles.hint, info.open ? styles.hintOpen : null]}>{info.text}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  off: { opacity: 0.4 },
  marked: { fontWeight: "600" },
  list: { borderRadius: LIST_CORNER, borderCurve: "continuous", overflow: "hidden" },
  divider: { height: StyleSheet.hairlineWidth },
  // A plain sheet's hairline: from the body's margin to the other (the rows reach the sheet's edges).
  plainLine: { marginHorizontal: GROUPED_ROW.padX },
  // A plain sheet's header: regular, as far over its rows as the system's.
  plainHeader: { fontWeight: "400", paddingTop: 24 },
  header: { paddingTop: 20, paddingBottom: 8, paddingHorizontal: 16, fontWeight: "600" },
  headerRoom: { paddingTop: 20, paddingBottom: 8, paddingHorizontal: 16 },
  headerLine: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
  headerWords: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  headerText: { fontWeight: "600" },
  headerRow: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" },
  headerAside: { paddingRight: 16 },
  footer: { paddingTop: 8, paddingHorizontal: 16 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: GROUPED_ROW.minHeight,
    paddingHorizontal: GROUPED_ROW.padX,
    paddingVertical: GROUPED_ROW.padY,
  },
  nested: { paddingLeft: GROUPED_ROW.padX + NEST },
  // A tree level's guide: under the middle of the parent's lead, the row's whole height, so levels read as lines.
  guide: { position: "absolute", top: 0, bottom: 0, width: 1 },
  // From just under the drawing (a laptop's base, a tower's foot), not the bottom of its 48-point box.
  trunkHost: { position: "absolute", left: TREE_X, top: TREE_TOP + 45, bottom: 0, width: 1 },
  trunk: { position: "absolute", left: TREE_X, top: TREE_ELBOW - TREE_CURVE, bottom: 0, width: 1 },
  branch: {
    position: "absolute",
    left: TREE_X,
    top: 0,
    width: 8,
    height: TREE_ELBOW,
    borderLeftWidth: 1,
    borderBottomWidth: 1,
    borderBottomLeftRadius: TREE_CURVE,
  },
  // Wrapping text starts where a one-line row's label does, not 8 from the top.
  tall: { alignItems: "flex-start", paddingVertical: GROUPED_ROW.tallPadY },
  // A media row's head whose label wraps: what leads and ends it on the label's first line (`line`).
  firstLine: { alignItems: "flex-start" },
  media: { flexDirection: "column", alignItems: "stretch", gap: MEDIA_ROW.under },
  mediaHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  // The label's lines and the button beside them, over what runs on under both (`below`, `belowText`).
  buttonHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  buttonUnder: { marginTop: 8 },
  separateEnd: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 16, paddingTop: 8 },
  // A control taller than the label's line (the 28-point switch) is centred on it rather than pushed below it.
  onLine: { justifyContent: "center" },
  lead: { width: LEAD_COLUMN, alignItems: "center", justifyContent: "center" },
  grow: { flex: 1, minWidth: 0 },
  labelLine: { flexDirection: "row", alignItems: "flex-start", gap: LABEL_GAP },
  tailRoom: { width: INFO_GLYPH },
  tail: { position: "absolute" },
  value: { flexShrink: 1, maxWidth: "50%" },
  valued: { flexDirection: "row", alignItems: "center", gap: 6 },
  // A whole value under its label: its picture, then its words.
  wholeValue: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  // A note that doesn't fit beside its value goes under it, so the value isn't cut for it.
  noted: { flexWrap: "wrap", justifyContent: "flex-end" },
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: GROUPED_ROW.minHeight,
    paddingHorizontal: GROUPED_ROW.padX,
  },
  key: { width: 96 },
  keyLine: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  // A stacked field: its label's line, the value 4 under it, the row's own 10 above and below.
  stack: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: GROUPED_ROW.minHeight,
    paddingHorizontal: GROUPED_ROW.padX,
    paddingVertical: GROUPED_ROW.padY,
  },
  stackValue: { marginTop: 4 },
  shrink: { flexShrink: 1, minWidth: 0 },
  centered: { textAlign: "center" },
  // The row's own 16 at the end stays: a button's 44 overhangs its glyph by 13 on each side, 2 apart. Into the row's
  // padding it takes 7 above and below, so on the line it is a 30-point mark's height and showing it moves no row.
  buttons: { flexDirection: "row", gap: 2, marginVertical: -GROUPED_ROW.padY + 3, marginRight: -13 },
  // The "…" button's 44 target: into the row's padding as a row button's is, so showing it moves no row.
  menu: { marginVertical: -GROUPED_ROW.padY + 3 },
  // iOS: the "…" over its room in the row (`menuAt`), out of sight until the row is laid out.
  menuOver: { position: "absolute" },
  menuUnplaced: { left: 0, top: 0, opacity: 0 },
  // The three dots' box with nothing in it (`moreRoom`).
  moreRoom: { width: MORE_GLYPH, height: MORE_GLYPH },
  button: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2, alignItems: "center", justifyContent: "center" },
  // The circle around the ×'s glyph overhangs it by 14 on each side: pulled back by as much above, below and at the
  // end (into the row's padding) and by the row's 12 gap before it, the glyph stays where it was (16 from the row's
  // end) and the row stays as tall as a 16-point glyph makes it. On Android the 24 glyph in its 48: pulled back by its
  // 12 on every side, it sits where a list's trailing icon does, the row's 12 after the words before it and 16 from the
  // row's end.
  remove: { margin: -(TOUCH - REMOVE_GLYPH) / 2, marginLeft: -12 },
  buttonOff: { opacity: 0.3 },
  hint: { paddingHorizontal: GROUPED_ROW.padX },
  hintOpen: { paddingBottom: 12 },
});

/** Android's look over `styles`: Material 3's list (`M3_ROW`, `SEGMENT`). */
const m3 = StyleSheet.create({
  // A row's container in a segmented list: its ripple keeps to the container's corners.
  segment: { overflow: "hidden" },
  row: { gap: M3_ROW.gap, paddingHorizontal: M3_ROW.padX, paddingVertical: M3_ROW.padY },
  tall: { alignItems: "flex-start", paddingVertical: M3_ROW.padY },
  mediaHead: { gap: M3_ROW.gap },
  // An icon or a radio's column (the list's 24dp leading icon).
  icon: { width: M3_ROW.icon, alignItems: "center", justifyContent: "center" },
  // A radio or checkbox and what leads the row after it, on one middle.
  choice: { flexDirection: "row", alignItems: "center", gap: M3_ROW.gap },
  // A media row's lines under its head start past the radio or checkbox, where its face does.
  underMark: { paddingLeft: M3_ROW.icon + M3_ROW.gap },
  selected: { borderRadius: SELECTED_CORNER },
  // A row's icon buttons side by side, each a finger's target, pulled in by as much as each overhangs its 24 glyph: the
  // glyphs sit where a list's trailing icons do (the row's 12 after the words, 16 from the row's end) and the row keeps
  // its height.
  buttons: {
    gap: 0,
    marginVertical: -(TOUCH - BUTTON_GLYPH) / 2,
    marginLeft: -(TOUCH - BUTTON_GLYPH) / 2,
    marginRight: -(TOUCH - BUTTON_GLYPH) / 2,
  },
  // The "…" button's target around its 24 glyph, likewise into the row's padding.
  menu: { marginVertical: -(TOUCH - BUTTON_GLYPH) / 2 },
  // Material's title small (14/20 medium), 24 over the group.
  header: { paddingTop: 24, fontWeight: weights.medium },
  headerRoom: { paddingTop: 24 },
  headerText: { fontWeight: weights.medium },
  stack: { minHeight: M3_ROW.oneLine },
  // A field's label over its value: Material's label medium (12/16 medium).
  fieldLabel: { fontWeight: weights.medium },
});

/** A labeled editable value in a grouped form. Longer values have the full row below their label. */
export function GroupedTextField({
  label,
  stacked,
  style,
  ...props
}: TextInputProps & { label: string; stacked?: boolean }) {
  const { colors } = useTheme();
  const text = useFieldText("callout");
  return (
    <GroupedField label={label} stacked={stacked ?? !!props.multiline}>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.faint}
        {...props}
        style={[text, { color: colors.ink }, style]}
      />
    </GroupedField>
  );
}
