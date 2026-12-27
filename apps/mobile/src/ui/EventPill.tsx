import {
  Children,
  createContext,
  Fragment,
  isValidElement,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  type StyleProp,
  StyleSheet,
  View,
  type ViewInstance,
  type ViewStyle,
} from "react-native";
import { ACT_TEXT_MIN } from "./ActLine";
import { Button } from "./Button";
import { haptics } from "./haptics";
import { Icon, type IconName } from "./Icon";
import { LineIcon } from "./LineIcon";
import { Pressable } from "./Pressable";
import { PRESS_DELAY } from "./PressScale";
import { RADIUS } from "./radius";
import { SPACE, TOUCH } from "./rhythm";
import { Text, textLineOf } from "./Text";
import { useFontScale } from "./text-scale";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE } from "./type-scale";

/** Under the sentence (it took more than a line, or the phone is too narrow): the actions are words on its column. */
const UnderContext = createContext(false);
/** Inside a message: its event lines start where the message's words start (`EventPill`'s `start`). */
export const EventPillStart = createContext(false);
/**
 * First under a message's name (a stopped reply with no words): how much more room the row puts above it than above
 * its words (0 under a bubble's byline). The line pays that back with the room over its sentence, so the sentence sits
 * where the words would. `null` elsewhere.
 */
export const EventPillUnderName = createContext<number | null>(null);
const MARK = 14;
/** Above and below the sentence. */
const MAIN_Y = 6;
/** An action's height beside the sentence and under it, each grown to a finger's 44. */
const ACTION_H = 30;
const ACTION_UNDER_H = 28;
/** Half the 16 between two words under the sentence: each word's target reaches that far to its sides. */
const UNDER_SLOP_X = 8;

export interface EventPillProps {
  /** The event's mark, quiet: an icon's name (drawn faint), or a node of its own (a pixel mark, on the capitals). */
  mark: IconName | ReactNode;
  /** The mark's color when it is an icon (faint by default; a decided request's check in green). */
  markColor?: string;
  /** One sentence: what happened ("You stopped Ada", "Routine «Sentry» delivered a report"). It wraps. */
  children: ReactNode;
  /** When it happened, after the sentence ("14:16", "4 nov"). */
  time?: string;
  /** Its `EventPillAction`s (a list or a fragment; empty ones left out): words after the sentence, set apart by space. */
  actions?: ReactNode;
  /** Under the line: the opened text (`EventPillText`), a reason's field. */
  below?: ReactNode;
  /** A single disclosure beside the sentence, together in a compact card. */
  trailing?: ReactNode;
  /** Instead of inline actions, group the event and a row of buttons on one surface. */
  footer?: ReactNode;
  /** A request still waiting for someone: its sentence in ink (the breathing mark and a `primary` action say the rest). */
  waiting?: boolean;
  /**
   * Inside a message (a stopped reply, a stand-in, a request): from the words' start edge, its actions under it from
   * the same edge. Only a line standing alone in the conversation is centred. Defaults to `EventPillStart`.
   */
  start?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * The one automatic line of a conversation (an agent stopped, a follow-up set, a routine's report, a decided request),
 * as the web's: centred, no frame and no hairlines, the sentence, its time and what can be done about it as words.
 * An event with a trailing button or footer keeps the sentence, opened text and buttons together in one card.
 */
export function EventPill({
  mark,
  markColor,
  children,
  time,
  actions,
  below,
  trailing,
  footer,
  waiting = false,
  start: startProp,
  style,
}: EventPillProps) {
  const { colors: c } = useTheme();
  const inMessage = useContext(EventPillStart);
  const start = startProp ?? inMessage;
  const over = useContext(EventPillUnderName);
  const line = textLineOf("small", useFontScale()).height;
  const list = actionsOf(actions);
  const pill = useRef<ViewInstance>(null);
  const main = useRef<ViewInstance>(null);
  const acts = useRef<ViewInstance>(null);
  // The actions go on a row of their own under the sentence when, beside it, they would leave it less than a sliver
  // of room (two actions on a phone), or when the sentence takes more than a line there: a tall column with one word
  // in it reads as a table. Once under, they stay (with the room they leave, the sentence might fit one line again).
  const [under, setUnder] = useState(false);
  const stacked = list.length > 0 && under;
  // Measured as the pill is laid out, before it is drawn (the layout is read in step with the commit), so it never
  // shows beside and then jumps under. A width learnt later (the phone turned) renders it again and measures anew.
  const [, setRoom] = useState(0);
  useLayoutEffect(() => {
    if (under || list.length === 0) return;
    const room = pill.current?.offsetWidth ?? 0;
    const beside = acts.current?.offsetWidth ?? 0;
    if (room <= 0 || beside <= 0) return;
    const wraps = (main.current?.offsetHeight ?? 0) - 2 * MAIN_Y > line * 1.5;
    if (wraps || room - beside < ACT_TEXT_MIN) setUnder(true);
  });
  const markNode =
    typeof mark === "string" ? (
      <LineIcon name={mark as IconName} size={MARK} color={markColor ?? c.faint} variant="small" />
    ) : (
      <LineIcon size={MARK} variant="small" mark>
        {mark}
      </LineIcon>
    );
  const clock = time ? (
    <Text variant="caption" tone="faint" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.time}>
      {time}
    </Text>
  ) : null;
  return (
    <View
      ref={pill}
      style={[
        styles.pill,
        start ? styles.start : null,
        over === null ? null : { marginTop: -(over + MAIN_Y) },
        footer || trailing ? [styles.card, { backgroundColor: c.raised, borderColor: c.line2 }] : null,
        trailing ? styles.summary : footer ? styles.withFooter : null,
        style,
      ]}
      onLayout={stacked ? undefined : (e: LayoutChangeEvent) => setRoom(Math.round(e.nativeEvent.layout.width))}
    >
      <View
        style={[
          styles.frame,
          trailing ? styles.summaryRow : null,
          stacked ? styles.frameStacked : null,
          stacked && start ? styles.start : null,
        ]}
      >
        <View
          ref={main}
          style={[
            styles.main,
            stacked ? null : styles.mainBeside,
            start ? styles.mainStart : null,
            footer ? styles.fill : null,
            trailing ? styles.summaryMain : null,
          ]}
        >
          {markNode}
          <Text variant="small" tone={waiting ? "ink" : "ink2"} style={[styles.words, footer ? styles.fill : null]}>
            {children}
            {trailing && clock ? (
              <>
                {"\u2002"}
                {clock}
              </>
            ) : null}
          </Text>
          {!trailing && clock ? <View style={[styles.clock, { height: line }]}>{clock}</View> : null}
        </View>
        {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
        {list.length > 0 ? (
          <View style={stacked ? [styles.under, start ? styles.underStart : null] : styles.beside}>
            <View
              ref={acts}
              // Under the sentence, more actions than a phone's width (a request's four answers) wrap to a new line.
              style={[styles.actions, stacked ? styles.actionsWrap : null, stacked && start ? styles.wrapStart : null]}
            >
              {list.map((action, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the actions in order
                <View key={i} style={stacked ? styles.slotUnder : styles.slot}>
                  <UnderContext.Provider value={stacked}>{action}</UnderContext.Provider>
                </View>
              ))}
            </View>
          </View>
        ) : null}
      </View>
      {footer ? (
        <View style={styles.footer}>
          {below}
          {footer}
        </View>
      ) : (
        below
      )}
    </View>
  );
}

/** The actions one by one: a fragment's own children, never the fragment as one. */
function actionsOf(actions: ReactNode): ReactNode[] {
  return Children.toArray(actions).flatMap((a) =>
    isValidElement<{ children?: ReactNode }>(a) && a.type === Fragment ? actionsOf(a.props.children) : [a],
  );
}

export interface EventPillActionProps {
  label: string;
  onPress: () => void;
  /** Before the label ("play" on Continue). */
  lead?: IconName;
  disabled?: boolean;
  /** Working on it: a spinner in the lead's place, and it can't be pressed again meanwhile. */
  loading?: boolean;
  /** It opens text under the pill ("Show", "See details"): a chevron after the label, turned while open. */
  expanded?: boolean;
  /** What a request waiting for the viewer asks for ("Connect", "Try again"): the kit's small button, as on the web. */
  primary?: boolean;
  /** Quieter than the action beside it (one that lasts, "Don't call me for this"): the muted color. */
  muted?: boolean;
  /** Drawn as this glyph alone (the ⋯ that opens the rest), `label` its name for screen readers. */
  icon?: IconName;
  accessibilityHint?: string;
}

/** One action of an `EventPill` ("Continue", "Cancel", "Show"): its words, apart from the next by space. */
export function EventPillAction({
  label,
  onPress,
  lead,
  disabled = false,
  loading = false,
  expanded,
  primary = false,
  muted = false,
  icon,
  accessibilityHint,
}: EventPillActionProps) {
  const { colors: c } = useTheme();
  const under = useContext(UnderContext);
  const opens = expanded !== undefined;
  if (primary)
    return (
      <View style={under ? styles.primaryUnder : styles.primary}>
        <Button
          variant="secondary"
          size="sm"
          label={label}
          onPress={onPress}
          disabled={disabled}
          loading={loading}
          {...(accessibilityHint ? { hint: accessibilityHint } : {})}
        />
      </View>
    );
  return (
    <Pressable
      onPress={() => {
        haptics.light();
        onPress();
      }}
      // As the kit's other presses: a finger that only starts scrolling the conversation never lights it.
      unstable_pressDelay={PRESS_DELAY}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled || loading, busy: loading, expanded: opens ? expanded : undefined }}
      // 30 tall beside the sentence (28 under it): the slop gives a finger its 44, and a word under the sentence
      // reaches into half the room between it and the next.
      hitSlop={icon ? ICON_SLOP : under ? UNDER_SLOP : BESIDE_SLOP}
      style={({ pressed }) => [
        styles.action,
        // Under the sentence a word on its column.
        under ? styles.actionUnder : null,
        // A glyph alone: a square plate, a finger's 44 by its slop.
        icon ? styles.actionIcon : null,
        pressed ? { backgroundColor: c.plate } : null,
        disabled || loading ? styles.dim : null,
      ]}
    >
      {/* Each glyph in a box of the word's line, so it stays on the word's middle when the action sits on top. */}
      {loading ? (
        <View style={styles.onLine}>
          <ActivityIndicator size="small" color={c.ink2} style={styles.spinner} />
        </View>
      ) : lead ? (
        <View style={styles.onLine}>
          <Icon name={lead} size={12} color={c.ink2} />
        </View>
      ) : null}
      {icon ? (
        <View style={styles.onLine}>
          <Icon name={icon} size={16} color={c.ink2} />
        </View>
      ) : (
        <Text
          variant="label"
          tone={muted ? "muted" : "ink2"}
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
        >
          {label}
        </Text>
      )}
      {opens ? (
        <View style={[styles.onLine, expanded ? styles.turned : undefined]}>
          <Icon name="right" size={12} color={c.faint} />
        </View>
      ) : null}
    </Pressable>
  );
}

const BESIDE_SLOP = { top: (TOUCH - ACTION_H) / 2, bottom: (TOUCH - ACTION_H) / 2 };
const ICON_SLOP = (TOUCH - ACTION_H) / 2;
const UNDER_SLOP = {
  top: (TOUCH - ACTION_UNDER_H) / 2,
  bottom: (TOUCH - ACTION_UNDER_H) / 2,
  left: UNDER_SLOP_X,
  right: UNDER_SLOP_X,
};

/** The text an `EventPill` opens, under its line: on a plate a step off the conversation (no bar at its left edge). */
export function EventPillText({ children }: { children: ReactNode }) {
  const { colors: c } = useTheme();
  return <View style={[styles.text, { backgroundColor: c.plate }]}>{children}</View>;
}

const styles = StyleSheet.create({
  pill: { alignSelf: "stretch", alignItems: "center", gap: 4 },
  card: {
    alignSelf: "center",
    alignItems: "stretch",
    width: "100%",
    maxWidth: 480,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RADIUS.xl,
  },
  withFooter: { paddingTop: SPACE[1] },
  summary: { padding: SPACE[2], gap: SPACE[2] },
  summaryRow: { alignItems: "center", flexWrap: "wrap", gap: SPACE[2] },
  // The clock flows with the words. If the button would squeeze them, it wraps beneath them.
  summaryMain: { flexBasis: ACT_TEXT_MIN, flexGrow: 1, flexShrink: 0, paddingHorizontal: SPACE[1], paddingVertical: 0 },
  trailing: { marginLeft: "auto", maxWidth: "100%" },
  fill: { flexGrow: 1 },
  footer: { gap: SPACE[2], paddingHorizontal: SPACE[2], paddingBottom: SPACE[2] },
  start: { alignItems: "flex-start" },
  frame: { flexDirection: "row", alignItems: "stretch", maxWidth: "100%", minHeight: 32 },
  frameStacked: { flexDirection: "column", alignItems: "center" },
  // The mark and the time on the sentence's first line when it wraps.
  main: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: MAIN_Y,
    // The same room on both sides, as the web's pill.
    paddingHorizontal: 12,
  },
  mainBeside: { flexShrink: 1, minWidth: 0 },
  // From the words' edge: the mark where the message's words start.
  mainStart: { paddingLeft: 0 },
  // Centre the whole event. When the sentence wraps, all its lines start beside the mark, as on the web.
  words: { flexShrink: 1, minWidth: 0 },
  // The caption stops growing before the sentence does. Keep it on the first line at every text size.
  clock: { justifyContent: "center" },
  time: { fontVariant: ["tabular-nums"] },
  beside: { flexShrink: 0, flexDirection: "row" },
  // Under the sentence: centred under it, as the sentence is.
  under: { alignItems: "center", paddingBottom: 1, marginTop: -2 },
  // The first word on the words' edge: its slot's side margin taken back.
  underStart: { alignItems: "flex-start", marginLeft: -UNDER_SLOP_X },
  actions: { flexDirection: "row", alignItems: "stretch", minHeight: ACTION_H },
  actionsWrap: { flexWrap: "wrap", justifyContent: "center" },
  wrapStart: { justifyContent: "flex-start" },
  slot: { flexDirection: "row", alignItems: "stretch", minHeight: ACTION_H },
  // A press is a plate of its own: the kit's corner, 30% of the height.
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    borderRadius: Math.round(ACTION_H * 0.3),
  },
  actionIcon: { width: ACTION_H, paddingHorizontal: 0, justifyContent: "center" },
  // A word under the sentence: no plate of its own but the press, 16 between two.
  actionUnder: { paddingHorizontal: 0, minHeight: ACTION_UNDER_H, borderRadius: 6 },
  slotUnder: { flexDirection: "row", flexShrink: 1, marginHorizontal: UNDER_SLOP_X },
  // The button beside the sentence keeps the line's middle, and under it stands a step off the sentence.
  primary: { justifyContent: "center", paddingLeft: 4 },
  primaryUnder: { justifyContent: "center", paddingTop: 4, paddingBottom: 8 },
  onLine: { height: 18, justifyContent: "center" },
  spinner: { transform: [{ scale: 0.7 }] },
  dim: { opacity: 0.6 },
  turned: { transform: [{ rotate: "90deg" }] },
  // A plate under the line: the plates' room and the scale's item corner.
  text: { alignSelf: "stretch", paddingHorizontal: 12, paddingVertical: 10, borderRadius: RADIUS.md },
});
