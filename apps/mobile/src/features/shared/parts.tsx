import { useChannelsPick } from "@agenteschat/client";
import { groupFaceOf } from "@agenteschat/client/lib/group-conversations";
import * as Clipboard from "expo-clipboard";
import { type NativeStackNavigationOptions, Stack, useIsFocused } from "expo-router";
import { memo, type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, type TextLayoutEvent, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { needsHeaderBlur, TAB_BADGE } from "@/lib/nav";
import {
  BarPressable,
  Button,
  Count,
  coverBarOptions,
  fonts,
  GROUPED_ROW,
  GroupedList,
  type HeaderAction,
  HeaderCapsule,
  HeaderSlot,
  type HeaderSlotStore,
  haptics,
  Icon,
  type IconName,
  IconTile,
  LivePause,
  RowPressable,
  Text,
  ToggleSwitch,
  textLineOf,
  useHeaderActionOptions,
  useHeaderSlot,
  useScrollUnderPushedOptions,
  useTheme,
} from "@/ui";
import { BAR_SUBTITLE, BAR_TITLE } from "@/ui/cover";
import { usePane, usePaneHeader, useReadableSide } from "@/ui/pane";
import { usePaneBack } from "@/ui/pane-back";
import { useToastAnchor } from "@/ui/Toast";
import { useFontScale } from "@/ui/text-scale";
import { leadBox } from "@/ui/type-scale";
import { useBubblePart } from "./bubble-part";
import { GroupFace } from "./GroupFace";
import { useColors, useOrgId } from "./hooks";

/**
 * Small pieces the screens share that the design system doesn't have as
 * primitives: the icon tile, the action list of sheets, the bar of a pushed
 * screen, haptics and the clipboard.
 */

/** Mentions of me not read yet: the tab bar's red badge, as a channel's on the web. Nothing at zero. */
export function MentionCount({ count, said }: { count: number; said?: string }) {
  const { t } = useTranslation();
  if (count <= 0) return null;
  return (
    <View accessible accessibilityLabel={said ?? t("shell.unreadMentions", { count })}>
      <Count value={count} max={99} inverted fill={TAB_BADGE.background} color={TAB_BADGE.text} />
    </View>
  );
}

/** Something unread and nothing for you (the web's dot on a column tile): a small dot in the ink, said as `said`. */
export function UnreadDot({ said }: { said: string }) {
  const c = useColors();
  return <View accessible accessibilityLabel={said} style={[styles.unreadDot, { backgroundColor: c.ink }]} />;
}

/**
 * A channel standing where a face would (Conversas' rows and pinned strip, Search, the conversation switcher, a
 * channel's menu): who is in it, its agents first and then its people (`GroupFace`, ADR 0159, amendment of
 * 2026-11-29), read off the channel list when `channelId` is given. Never a "#": a blue tile with a big "#" was the
 * loudest thing on the list and said nothing about the channel. Until the list knows it (an older server, a channel it
 * doesn't hold), a quiet tile cornered like a face (30%) with the people mark, or `icon` (a lock for a channel I'm not
 * in), in faint.
 */
export function ChannelTile({ channelId, icon, size = 36 }: { channelId?: string; icon?: IconName; size?: number }) {
  const c = useColors();
  const orgId = useOrgId();
  const face = useChannelsPick(orgId, (list) => {
    const channel = channelId ? list.find((ch) => ch.id === channelId) : undefined;
    return channel ? groupFaceOf(channel) : null;
  });
  if (face) return <GroupFace agentIds={face.agentIds} personIds={face.personIds} size={size} />;
  return (
    <View
      style={[
        styles.channelTile,
        { width: size, height: size, borderRadius: Math.round(size * 0.3), backgroundColor: c.sunken },
      ]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Icon name={icon ?? "members"} size={Math.round(size * 0.4)} color={c.faint} />
    </View>
  );
}

/**
 * The rounded square with an icon (threads, missions, sheet titles): the system Settings' tile (`IconTile`, the
 * subject's color, the symbol in white). With `children` (a face, a mark of the caller's own), a neutral tile. A channel
 * in place of a face is `ChannelTile`.
 */
export function Tile({ icon, size = 36, children }: { icon?: IconName; size?: number; children?: ReactNode }) {
  const c = useColors();
  if (icon && children == null) return <IconTile icon={icon} size={size} />;
  return (
    <View
      style={[
        styles.tile,
        { width: size, height: size, borderRadius: Math.round(size * 0.3), backgroundColor: c.sunken },
      ]}
    >
      {children}
    </View>
  );
}

export interface ActionItem {
  key: string;
  icon?: IconName;
  leading?: ReactNode;
  /**
   * `leading` is as large as an avatar (a face or a tile of 30 points or more: a search's results): on Android it
   * stands in Material 3's 40dp avatar column. Any other lead (an icon, a small face) keeps the list's 24dp icon
   * column, so its words start where the icons' rows start theirs.
   */
  avatar?: boolean;
  label: string;
  hint?: string;
  /** The label and the hint each on one line, cut with an ellipsis (a pick list of names and roles). */
  oneLine?: boolean;
  /** A slash command shown on the right (`/mission`), in mono: it is code. */
  code?: string;
  trailing?: ReactNode;
  /** A switch on the right ("Seguir"): the row reads as one, checked or not. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  /** As the finger lands, before the press: asks for what the row opens (`useWarm`), so its screen comes in full. */
  onWarm?: () => void;
}

/** An action's icon: the system's symbol at about the label's size (17 points), alone, as the system's menus show it. */
const ACTION_GLYPH = 24;

const ANDROID = Platform.OS === "android";

/**
 * The hint under an action's label: the faint footnote on iOS; on Android Material 3's supporting text (14/20 in the
 * secondary ink, which keeps 4.5:1).
 */
const ACTION_HINT = ANDROID
  ? ({ variant: "subhead", tone: "muted" } as const)
  : ({ variant: "footnote", tone: "faint" } as const);

/** Half the switch's height, which centres it on the label's line: Material's 32 on Android, iOS's 28. */
const SWITCH_HALF = ANDROID ? 16 : 14;

/**
 * The list of actions in a sheet, a GroupedList (sheets sit on the grouped gray): an icon or a face in GroupedRow's
 * 36 pt column, the label, a hint under it; the text and the hairline above start together at 64. On Android each row
 * is Material 3's list item instead (`ActionRow`).
 */
export function ActionList({ items }: { items: ActionItem[] }) {
  return (
    <GroupedList>
      {items.map((it) => (
        // `leading`, as a GroupedRow's: GroupedList starts the hairline after its column.
        <ActionRow key={it.key} item={it} leading={Boolean(it.leading ?? it.icon)} />
      ))}
    </GroupedList>
  );
}

/**
 * One action, on a GroupedRow's numbers (`GROUPED_ROW`): 16 pt sides, the 36 pt leading column, 12 apart, 52 tall at
 * least. On Android those numbers are Material 3's list item's (ListTokens), as a page's lists have them (Grouped's
 * `M3_ROW`): 16 at the sides, 10 above and under, 12 between its slots, 56 tall (72 with a hint under the label); an
 * icon or a small face in the list's 24 icon column and a lead as large as an avatar (`avatar`) in its 40 avatar
 * column, so the words start at 52 (68 beside an avatar). Drawn again only when its item changes: a list that keeps its
 * items (the search's results) redraws none of them.
 */
const ActionRow = memo(function ActionRow({ item: it }: { item: ActionItem; leading: boolean }) {
  const c = useColors();
  const fontScale = useFontScale();
  const leading =
    it.leading ?? (it.icon ? <Icon name={it.icon} size={ACTION_GLYPH} color={it.danger ? c.danger : c.muted} /> : null);
  const line = textLineOf("body", fontScale);
  // A hint that may wrap: the icon and what is on the right stay on the label's line, not the row's middle.
  const tall = Boolean(it.hint) && !it.oneLine;
  // How many lines the label took as laid out, where it may wrap (iOS): beside more than one line nothing is centred.
  const [labelLines, setLabelLines] = useState(1);
  const countsLines = !ANDROID && !it.oneLine;
  // iOS, past two lines that keep the row's room (a label that wraps twice, or wraps over its one-line hint): the icon
  // and what is on the right on the label's first line too, a face's top with that line's. Two lines stay centred, as
  // a two-line row is on both systems.
  const firstLine = !ANDROID && !tall && labelLines + (it.hint ? 1 : 0) > 2;
  const onLine = (size: number) => (tall || firstLine ? leadBox(line, size) : null);
  const press = it.onPress;
  // Off, as a grouped row: its marks fade and its words go faint, never fainter, so the hint saying why stays readable.
  const off = it.disabled ? styles.actionOff : null;
  return (
    <RowPressable
      // A switch answers the finger as it flips (and with its switch, not a lit row), as `GroupedRow`'s does.
      light={it.checked === undefined}
      onPress={
        it.checked !== undefined && press
          ? () => {
              // Where the switch lands: Android's own feedback for it on and off, iOS's selection tick.
              haptics.toggle(!it.checked);
              press();
            }
          : press
      }
      disabled={it.disabled || !it.onPress}
      onTouchStart={it.onWarm}
      accessibilityRole={it.checked === undefined ? "button" : "switch"}
      {...(it.checked === undefined ? {} : { accessibilityState: { checked: it.checked } })}
      accessibilityLabel={it.hint ? `${it.label}. ${it.hint}` : it.label}
      style={[
        styles.action,
        // Android: Material's height by the row's lines (its sides, room and gap are `action`'s, `GROUPED_ROW`'s).
        ANDROID && { minHeight: it.hint ? 72 : 56 },
        tall && (ANDROID ? styles.actionMaterialTall : styles.actionTall),
        firstLine && styles.actionFirstLine,
      ]}
    >
      {leading ? (
        // Android: a lead as large as an avatar in the list's avatar column (`GROUPED_ROW.lead`, 40), any other in its
        // 24 icon column.
        <View style={[styles.actionLead, ANDROID && !it.avatar && { width: ACTION_GLYPH }, off]}>
          {(tall || firstLine) && !it.leading ? <View style={onLine(ACTION_GLYPH)}>{leading}</View> : leading}
        </View>
      ) : null}
      <View style={styles.actionText}>
        <Text
          variant="body"
          tone={it.disabled ? "faint" : it.danger ? "danger" : "ink"}
          {...(it.oneLine ? { numberOfLines: 1 } : {})}
          {...(countsLines
            ? {
                onTextLayout: (e: TextLayoutEvent) => {
                  const n = Math.max(1, e.nativeEvent.lines.length);
                  setLabelLines((was) => (was === n ? was : n));
                },
              }
            : {})}
        >
          {it.label}
        </Text>
        {it.hint ? (
          <Text
            variant={ACTION_HINT.variant}
            // Faint with its label: Android's darker hint would stand over the label it explains.
            tone={it.disabled ? "faint" : ACTION_HINT.tone}
            {...(it.oneLine ? { numberOfLines: 1 } : {})}
          >
            {it.hint}
          </Text>
        ) : null}
      </View>
      {it.code ? (
        <View style={tall || firstLine ? [styles.onLine, { minHeight: line.height }] : null}>
          <Text style={[styles.mono, { color: c.faint }]}>{it.code}</Text>
        </View>
      ) : null}
      {it.trailing ? (
        <View style={[tall || firstLine ? [styles.onLine, { minHeight: line.height }] : null, off]}>{it.trailing}</View>
      ) : null}
      {it.checked === undefined ? null : (
        // Taller than the label's line: its middle on the line's, as `GroupedRow`'s switch.
        <View
          style={[
            tall || firstLine
              ? { marginTop: line.middle - SWITCH_HALF, marginBottom: line.height - line.middle - SWITCH_HALF }
              : null,
            off,
          ]}
        >
          <ToggleSwitch value={it.checked} />
        </View>
      )}
    </RowPressable>
  );
});

const IOS = Platform.OS === "ios";
/** iOS 26's Liquid Glass bar (a saving word there is a prominent button). */
const liquidGlass = IOS && !needsHeaderBlur(Platform.OS, Platform.Version);

export interface PushedHeaderProps {
  title?: ReactNode;
  /**
   * A line under the title (the step, the board, who sent a file), drawn with it in a view of our own: on iOS kept
   * clear of the wider side (`titleSide`) so the bar centres both instead of pushing them against the back button,
   * on Android at the bar's start.
   */
  subtitle?: string | undefined;
  /** The line's colour (a dropped connection's warning); muted when not given. */
  subtitleColor?: string | undefined;
  right?: ReactNode;
  action?: HeaderWordAction;
  /**
   * Buttons on the right as the system's own bar buttons (iOS; a `menu` opens the system's menu from the button), our
   * icon buttons in a row on Android, a `menu` there Material 3's menu from the button (`useHeaderActionOptions`). In
   * place of `right`.
   */
  actions?: HeaderAction[];
  /**
   * Our own view first among `actions`, in their group: a count beside a mark, which has no system button
   * (`useHeaderActionOptions`).
   */
  lead?: ReactNode;
  /** Over a sky cover: a clear bar, the back button over the art. */
  plate?: boolean;
  solid?: boolean;
  /**
   * iOS: what the system's back button says beside its arrow (a conversation's: how many others have something new);
   * null: the arrow alone.
   */
  back?: string | null;
  /** The screen sits on the grouped gray (the bar matches it where it is opaque: Android). */
  grouped?: boolean;
  /**
   * iOS: the system's large title (a string `title`), over a scroll view that is the screen's first child: it folds
   * into the bar as the list scrolls, and the bar takes the system's material over what passes under it.
   */
  largeTitle?: boolean;
}

/**
 * The bar of a pushed screen, as the native header (react-native-screens): the system back chevron with
 * the edge swipe, a title (the system's own when it is words: centred and shortened by it) with its line under it,
 * an action on the right. Renders nothing itself; it sets the screen's header options, so screens keep calling it
 * where the bar used to be.
 * The bar is opaque by default (`solid`, content lays out below it); `solid={false}` makes content scroll
 * under it (glass on iOS 26, blur before; the screen's scroll view needs
 * `contentInsetAdjustmentBehavior="automatic"`); `plate` puts a clear bar over a full-bleed cover. On Android
 * the right actions are Material 3's top app bar actions, icon buttons in a row with no container around them
 * (`HeaderCapsule`), and the back button is the toolbar's arrow; its opaque bar takes the screen's color (`grouped`),
 * so no band shows above a grouped gray screen.
 * `action` is a word on the right that saves (Conta's "OK"): the system's bar button on iOS (prominent on
 * iOS 26), our small primary button on Android, before the icon buttons there so the overflow (⋮) ends the bar.
 * Inside a pane of a two-pane layout (ADR 0212: the iPhone Duo's inner display) the same title, line and buttons are
 * the pane's own bar (`PaneHeader`), and the navigator's options are left alone.
 */
export function PushedHeader(props: PushedHeaderProps) {
  return usePane() ? <PaneHeader {...props} /> : <NativeHeader {...props} />;
}

/**
 * `PushedHeader` in a pane (ADR 0212): its title, line and buttons in the pane's bar, our own views (`usePaneHeader`),
 * with no back button in a detail pane: the list it was opened from stands beside it. A pushed screen's list (You, the
 * workspace's settings) has the way back its hidden bar had (`usePaneBack`). Nothing of its own in the screen either. A
 * clear bar (`plate`: a cover, a conversation) floats over the screen, which keeps its room under it as under the
 * navigator's (`useHeaderHeight` is the pane bar's height); any other stands above the screen in its color, so content
 * that left its top room to the system's insets lays out below it.
 */
function PaneHeader({
  title,
  right,
  action,
  plate = false,
  grouped = false,
  actions,
  lead,
  subtitle,
  subtitleColor,
}: PushedHeaderProps) {
  const { colors } = useTheme();
  const back = usePaneBack();
  const leftActions: HeaderAction[] | undefined = back
    ? [{ icon: "back", sf: "chevron.left", label: back.label, onPress: back.onPress }]
    : undefined;
  usePaneHeader({
    title,
    subtitle,
    subtitleColor,
    right,
    lead,
    actions,
    word: action,
    leftActions,
    over: plate,
    tone: grouped ? colors.grouped : colors.bg,
  });
  return null;
}

/** `PushedHeader` as the navigator's bar: the screen's header options. */
function NativeHeader({
  title,
  right,
  action,
  plate = false,
  solid = true,
  back,
  grouped = false,
  largeTitle = false,
  actions,
  lead,
  subtitle,
  subtitleColor,
}: PushedHeaderProps) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const backWord = t("mobile.common.back");
  const scrollUnder = useScrollUnderPushedOptions();
  const barTone = grouped && Platform.OS === "android" ? colors.grouped : null;
  const text = typeof title === "string" ? title : "";
  const titleNode = useHeaderSlot(typeof title === "string" ? null : title);
  const rightNode = useHeaderSlot(right);
  // The bar of the navigator the app uses has no subtitle: a title with a line is drawn, both, in a view of our own.
  const line = subtitle || undefined;
  // Words are the system's own title; a view of our own (a pill, a fading name, a segmented control) is ours, and so
  // are words with a line under them.
  const custom = (title != null && typeof title !== "string") || line !== undefined;
  // What stands on the right, which a drawn title and its line keep clear of on both sides.
  const rightCount = (actions?.length ?? 0) + (lead != null ? 1 : 0) + (right ? 1 : 0);
  const hasRight = Boolean(right);
  // The action's press always reaches its latest handler; the options change only with its word and state.
  const press = useRef(action?.onPress);
  useLayoutEffect(() => {
    press.current = action?.onPress;
  });
  const word = action?.label ?? null;
  const wordOff = action?.disabled ?? false;
  const wordOpens = action?.opens ?? false;
  const wordBusy = action?.busy ?? false;
  const actionOptions = useHeaderActionOptions({ right: actions, lead });
  const hasActions = (actions?.length ?? 0) > 0 || lead != null;
  // Stable options: `setOptions` runs when the title or the presence of actions change, not on
  // every render of the screen (a conversation re-renders while agents stream).
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...(plate ? coverBarOptions : solid ? {} : scrollUnder),
      ...(barTone && !plate ? { headerStyle: { backgroundColor: barTone } } : null),
      // Said either way: the screen's options merge, so one set without it kept the large title an earlier render
      // turned on (an empty band over a view that draws none, a search that never folded the title away).
      ...(IOS ? { headerLargeTitleEnabled: largeTitle } : null),
      // Said either way too, once a screen says what its back button carries.
      ...(IOS && back !== undefined
        ? { headerBackTitle: back ?? backWord, headerBackButtonDisplayMode: back ? "default" : "minimal" }
        : null),
      ...(largeTitle && IOS
        ? { headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.ink } }
        : null),
      title: text,
      // Words alone are the system's own title, however long: it centres them when they fit and lays them out and
      // cuts them itself when they don't, as on every other pushed screen.
      headerTitle: custom
        ? () => (
            <HeaderTitle
              text={line !== undefined ? text : ""}
              node={titleNode}
              line={line}
              lineColor={subtitleColor}
              side={line !== undefined ? titleSide(word, rightCount) : word !== null ? 100 : 75}
            />
          )
        : text,
      ...(word !== null && IOS
        ? {
            unstable_headerRightItems: () => [
              {
                type: "button" as const,
                label: word,
                accessibilityLabel: word,
                variant: wordVariant(wordOpens, wordOff),
                disabled: wordOff,
                onPress: () => press.current?.(),
              },
            ],
          }
        : // Said either way, as the large title: a screen's options merge, so a bar that drops its system buttons for
          // `right` would keep them from the earlier options, and they hide `right` on iOS.
          IOS
          ? { unstable_headerRightItems: undefined }
          : null),
      headerRight: hasRight
        ? () => (
            <BarPressable>
              <View style={[styles.headerRight, !IOS && styles.barEnd]}>
                <HeaderCapsule>
                  <HeaderSlot slot={rightNode} />
                </HeaderCapsule>
              </View>
            </BarPressable>
          )
        : word !== null && !IOS
          ? () => (
              <View style={[styles.headerRight, styles.barEnd]}>
                <Button
                  size="bar"
                  variant={wordOpens ? "secondary" : "primary"}
                  label={word}
                  disabled={wordOff}
                  loading={wordBusy}
                  onPress={() => press.current?.()}
                />
              </View>
            )
          : undefined,
      ...(hasActions ? withWord(actionOptions, word, wordOff, wordOpens, wordBusy, () => press.current?.()) : null),
    }),
    [
      hasActions,
      actionOptions,
      plate,
      solid,
      scrollUnder,
      barTone,
      largeTitle,
      back,
      backWord,
      colors.ink,
      text,
      custom,
      line,
      subtitleColor,
      rightCount,
      titleNode,
      hasRight,
      rightNode,
      word,
      wordOff,
      wordOpens,
      wordBusy,
    ],
  );
  // Nothing of its own in the screen, only its options: the navigator finds a screen's list through its first
  // children (to fold a large title, to turn the bar to glass as the list scrolls under it), and a view placed here
  // would be the first one.
  return <Stack.Screen options={options} />;
}

/**
 * How far a drawn title and its line keep from each edge, the wider side's room, so the bar can centre them: the back
 * button (a 44-point circle) on the left; on the right a word's capsule (about 9 points a letter and 32 of padding)
 * and 44 points a button; the bar's 16-point margin and 8 of air before the title on both.
 */
const titleSide = (word: string | null, buttons: number) => {
  const right = (word ? 32 + word.length * 9 + (buttons > 0 ? 8 : 0) : 0) + 44 * buttons;
  return 16 + Math.max(44, right) + 8;
};

/** The system's bar button for a word: plain when it opens a screen, filled (prominent on iOS 26) when it saves. */
// A disabled prominent button darkens the word and its background together on glass.
const wordVariant = (opens: boolean, disabled: boolean) =>
  opens || (disabled && liquidGlass) ? ("plain" as const) : liquidGlass ? ("prominent" as const) : ("done" as const);

/**
 * A word and buttons together on a bar (a task's "Mark done" beside its "…"): on iOS the word at the bar's end, the
 * system's own buttons before it. On Android the word's button first, then our icon buttons: Material 3's top app bar
 * ends with its overflow menu, so the "…" stays the last thing in the bar. While what the word does is under way
 * (`busy`, Android), its button keeps its place with its own spinner and takes no press, as a word alone does.
 */
function withWord(
  opts: NativeStackNavigationOptions,
  word: string | null,
  disabled: boolean,
  opens: boolean,
  busy: boolean,
  onPress: () => void,
): NativeStackNavigationOptions {
  if (word === null) return opts;
  if (IOS) {
    const items = opts.unstable_headerRightItems;
    return {
      ...opts,
      unstable_headerRightItems: (props) => [
        {
          type: "button" as const,
          label: word,
          accessibilityLabel: word,
          variant: wordVariant(opens, disabled),
          disabled,
          onPress,
        },
        ...(items?.(props) ?? []),
      ],
    };
  }
  const buttons = opts.headerRight;
  return {
    ...opts,
    headerRight: (props) => (
      <View style={[styles.headerRight, styles.headerWithWord]}>
        <Button
          size="bar"
          variant={opens ? "secondary" : "primary"}
          label={word}
          disabled={disabled}
          loading={busy}
          onPress={onPress}
        />
        {buttons?.(props)}
      </View>
    ),
  };
}

/** A word on the right of a pushed screen's bar that saves (`PushedHeader`'s `action`). */
export interface HeaderWordAction {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /**
   * A word that opens another screen rather than saving this one (Você's "Editar", an agent's): the system's plain
   * bar button, as the phone's own apps draw it, not the filled one that saves; our secondary button on Android.
   */
  opens?: boolean;
  /**
   * Android only: what the word does is under way (a save): its button stays, with its own spinner, and takes no press.
   * iOS shows the spinner in the word's place instead (a settings page passes it as the bar's `right`).
   */
  busy?: boolean;
}

/**
 * A title of our own in the native bar (centered on iOS, leading on Android): a view (the conversation's pill), or the
 * words with their line under them, in the bar's title type (`BAR_TITLE`, `BAR_SUBTITLE`: Material 3's Title Large
 * over Label Medium on Android, the system bar's semibold body over the caption on iOS). `side`: the room kept on each
 * side, the wider side's, so iOS centres it instead of pushing it against the back button. Android takes all the room
 * the bar gives it: the navigator puts a drawn title in a view that already spans from the back arrow to the buttons,
 * and Material 3's title fills that span before it is cut (a width kept for iOS's centring cut it some 45 points early
 * there), less the 4 Material keeps after a title (TopAppBarHorizontalPadding): the bar ends 4 from the edge, so the
 * title ends 8 from it with nothing on its right and 4 before what is there, as the native title and a pane's do.
 */
function HeaderTitle({
  text,
  node,
  line,
  lineColor,
  side,
}: {
  text: string;
  node: HeaderSlotStore;
  line?: string | undefined;
  lineColor?: string | undefined;
  side: number;
}) {
  const { width } = useWindowDimensions();
  const c = useColors();
  return (
    <View style={[styles.headerTitle, IOS ? { maxWidth: width - 2 * side } : styles.titleEnd]}>
      {text ? (
        <Text variant={BAR_TITLE.variant} numberOfLines={1} style={BAR_TITLE.style}>
          {text}
        </Text>
      ) : (
        // A title of our own is pressable (the conversation's pill): its tap is its, not the bar's scroll to top.
        <BarPressable>
          <HeaderSlot slot={node} />
        </BarPressable>
      )}
      {line ? (
        <Text
          variant={BAR_SUBTITLE.variant}
          numberOfLines={1}
          style={[BAR_SUBTITLE.style, { color: lineColor ?? c.muted }]}
        >
          {line}
        </Text>
      ) : null}
    </View>
  );
}

export { goBack } from "@/ui/navigation";

/**
 * `fn` as of the last render, behind a function that never changes: a memoized row it is handed to isn't redrawn
 * because its parent made a new one.
 */
export function useLatest<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

/** A light tap under the thumb (long press, reactions, picks). */
export const tapHaptic = () => haptics.light();

/** Done: approved, sent. */
export const successHaptic = () => haptics.success();

/** Didn't work: a connection that failed. */
export const errorHaptic = () => haptics.error();

/**
 * Android 13 and later confirm every copy themselves, at the bottom of the screen with a preview of what was copied:
 * an app's own word for it there says it twice (Android's guide asks apps to drop it from Android 13 on).
 */
const SYSTEM_SAYS_COPIED = Platform.OS === "android" && typeof Platform.Version === "number" && Platform.Version >= 33;

/**
 * Puts a text on the clipboard; resolves false when the system refused. `confirm` is the app's word that it was copied
 * (its toast), said only where the system says nothing of its own (`SYSTEM_SAYS_COPIED`); a refusal is the caller's to
 * say, everywhere. `sensitive` (a token, a secret) keeps the text out of Android's preview of the copy and out of the
 * keyboard's clipboard suggestions.
 */
export function copyText(
  text: string,
  { sensitive = false, confirm }: { sensitive?: boolean; confirm?: () => void } = {},
): Promise<boolean> {
  return Clipboard.setStringAsync(text, sensitive ? { android: { isSensitive: true } } : undefined).then(
    (ok) => {
      const copied = ok !== false;
      if (copied && !SYSTEM_SAYS_COPIED) confirm?.();
      return copied;
    },
    () => false,
  );
}

/** Code only (branches, commands). */
export const MONO = fonts.mono;

const LOADED_IN = FadeIn.duration(200);

/**
 * What comes in while the screen is watched (what it waited for, in its spinner's place; another tab's rows): it fades
 * in. The page holds it in a `LayoutAnimationConfig skipEntering` (`SettingsPage`, the account pages' `Page`), so what
 * had loaded before the screen opened is simply there; so is everything with reduced motion.
 */
export function Loaded({ children }: { children: ReactNode }) {
  const { reducedMotion } = useTheme();
  return <Animated.View entering={reducedMotion ? undefined : LOADED_IN}>{children}</Animated.View>;
}

/**
 * The bar's room above and under its action: iOS's 10, over a hairline on the grouped gray. Android's is Material 3's
 * bottom app bar: 12 above and under its action and 16 at its sides, in the bars' own tone (SurfaceContainer), with no
 * divider.
 */
const BAR_ROOM = Platform.OS === "android" ? 12 : 10;

/**
 * A screen's one action, pinned under its scroll over the home indicator: always at hand, however long the list. On
 * Android, while its screen is in view, the snackbar keeps over it, as Material 3's stacks over a bottom bar
 * (`useToastAnchor`, its measured height); `ridesKeyboard`: the bar rises with the keyboard (a form's docked action),
 * so the snackbar keeps over it there too.
 */
export function BottomBar({
  bottom,
  ridesKeyboard = false,
  children,
}: {
  bottom: number;
  ridesKeyboard?: boolean;
  children: ReactNode;
}) {
  const c = useColors();
  // On a large screen its action keeps to the page's readable column (ADR 0212).
  const side = useReadableSide();
  const focused = useIsFocused();
  const [height, setHeight] = useState(0);
  useToastAnchor(focused && height > 0 ? { height, ridesKeyboard } : null);
  return (
    <View
      onLayout={IOS ? undefined : (e) => setHeight(Math.round(e.nativeEvent.layout.height))}
      style={[
        styles.bar,
        // The page's own gray in both themes: the bars' tone (Android) stood out as a band in dark only, being the
        // page's own in light.
        { backgroundColor: c.grouped },
        IOS ? { borderTopColor: c.line2 } : null,
        { paddingHorizontal: 16 + side, paddingBottom: bottom + BAR_ROOM },
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  unreadDot: { width: 8, height: 8, borderRadius: 4 },
  bar: { paddingTop: BAR_ROOM, borderTopWidth: IOS ? StyleSheet.hairlineWidth : 0 },
  tile: { alignItems: "center", justifyContent: "center" },
  channelTile: { alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: GROUPED_ROW.minHeight,
    paddingHorizontal: GROUPED_ROW.padX,
    paddingVertical: GROUPED_ROW.padY,
  },
  // A wrapping hint: the label starts where a one-line row's does (its 22 points centred in 52), as GroupedRow's.
  actionTall: { alignItems: "flex-start", paddingVertical: GROUPED_ROW.tallPadY },
  // A wrapping hint on Android: the label's first line 10 from the top, as Material's three-line item.
  actionMaterialTall: { alignItems: "flex-start", paddingVertical: 10 },
  // Two lines that keep the row's room (iOS): what leads and ends it on the label's first line (`onLine`).
  actionFirstLine: { alignItems: "flex-start" },
  onLine: { justifyContent: "center" },
  // GroupedRow's leading column: the text starts where GroupedList's hairline does.
  actionLead: { width: GROUPED_ROW.lead, alignItems: "center", justifyContent: "center" },
  // A grouped row's off marks (`GroupedRow`).
  actionOff: { opacity: 0.4 },
  actionText: { flex: 1, minWidth: 0 },
  mono: { fontFamily: MONO, fontSize: 13 },
  headerTitle: { alignItems: Platform.OS === "ios" ? "center" : "flex-start", minWidth: 0 },
  // Android: Material 3's 4 after a drawn title (TopAppBarHorizontalPadding), inside the bar's own 4 at its end.
  titleEnd: { marginRight: 4 },
  headerRight: { flexDirection: "row", alignItems: "center" },
  // Android: the bar ends 4 from the edge, so a word or a view of ours ends 16 in, where a last icon's glyph does.
  barEnd: { marginRight: 12 },
  headerWithWord: { gap: 8 },
});

/**
 * A raised, neutral surface (the cards inside messages): raised background, its edge's line, the e1 shadow (e2 for
 * what asks for you: an approval) and lit top edge. The line keeps a white card's edge on the white page, where the
 * shadow alone left it to faint gray (a 1dp outline on Android, as its containers'). Under a message's words in a
 * conversation of bubbles, the bubbles' own gray with no hairline and no shadow (`BubblePartContext`): the card is a
 * bubble of that message (ADR 0259, addendum of 2026-12-14).
 */
export function useSurface(elevation: "e1" | "e2" = "e1") {
  const { colors, shadows } = useTheme();
  const part = useBubblePart();
  return useMemo(
    () =>
      part
        ? { backgroundColor: part.fill, ...part.edge }
        : {
            backgroundColor: colors.raised,
            borderWidth: Platform.OS === "android" ? 1 : StyleSheet.hairlineWidth,
            borderColor: colors.line,
            boxShadow: `${shadows[elevation]}, ${shadows.top}`,
          },
    [part, colors.raised, colors.line, shadows, elevation],
  );
}

/** Agents inside stop moving while the screen is not showing (another screen is on top). */
export function FocusLive({ children }: { children: ReactNode }) {
  const focused = useIsFocused();
  return <LivePause paused={!focused}>{children}</LivePause>;
}

/** A row's mark while picking: the system's empty circle, the accent's filled check once picked. */
export function PickMark({ on }: { on: boolean }) {
  const c = useColors();
  return <Icon name={on ? "checkc" : "circle"} filled={on} size={24} color={on ? c.agent : c.label3} />;
}
