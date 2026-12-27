import type { Message } from "@agenteschat/client";
import { routineReplyOf } from "@agenteschat/client/lib/routines";
import { plainInline } from "@agenteschat/ui/markdown";
import { memo, type ReactNode, useEffect, useState } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import Animated, {
  type CSSTransitionProperties,
  cubicBezier,
  FadeIn,
  LayoutAnimationConfig,
} from "react-native-reanimated";
import { haptics, Icon, motion, Pressable, Text, useReducedMotion, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { routineHref } from "../links/logic";
import { Face } from "../shared/Face";
import { useRowGrows } from "./ClippedMessage";
import { useHoldParts } from "./hold/store";
import { keepOpen, keptOpen } from "./kept-sizes";
import {
  blocksOf,
  CHAT_TEXT_MAX_SCALE,
  type Inline,
  PAGE_FACE,
  PAGE_TEXT,
  PAGE_TEXT_RHYTHM,
  PAGE_X,
  pageNameOf,
  pageTimeOf,
  REPORT_LINE_H,
  reportFactOf,
  reportRestOf,
} from "./logic";
import { lookRows, useRhythm, useRowLook } from "./look";
import { Spans } from "./MessageSpans";
import { MessageText } from "./MessageText";
import { PageHead, PageName } from "./PageHead";
import { type Report, reportLine, reportLineKey, reportOf, reportPartsOf } from "./routine-report";
import { useRowDirectory } from "./row-data";
import { useRowEnv } from "./row-env";

/** What a report's words are drawn with, as any message's (`MessageText`). */
export interface ReportSays {
  accent?: Parameters<typeof MessageText>[0]["accent"];
  channelRefs?: Record<string, string> | undefined;
  everyone?: boolean;
}

const FIT = { maxFontSizeMultiplier: CHAT_TEXT_MAX_SCALE } as const;
/** Drawn for its room alone: a screen reader never hears it. */
const UNHEARD = { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as const;

/** Words that read the same with their lines cut: bold and code, never a pill or a link a cut would take in half. */
const cuts = (inline: readonly Inline[]) =>
  inline.every(
    (s) =>
      s.kind === "text" || s.kind === "bold" || s.kind === "italic" || s.kind === "boldItalic" || s.kind === "code",
  );
/** A title of words alone, with nothing in it to open. */
const isWords = (title: string) => {
  const [line] = blocksOf(headed(title));
  return line?.kind === "heading" && cuts(line.inline);
};
const headed = (title: string) => `## ${title}`;

/**
 * What a routine found, read at a glance on a page (ADR 0259, addendum of 2026-12-22 on routines' reports): its news
 * as a title, the short lines under it, its pairs of label and value in two columns, then the rest a point smaller and
 * a step quieter. `folded`: the rest is its first two lines, or its first items, until "See more".
 */
export function ReportWords({
  report,
  folded = false,
  titled = true,
  says,
}: {
  report: Report;
  folded?: boolean;
  /** False under a line that says its title already (`ReportLine`). */
  titled?: boolean;
  says: ReportSays;
}) {
  const { lines, facts, rest, start } = report;
  return (
    <View>
      {titled ? <MessageText body={headed(report.title)} selectable={false} {...says} /> : null}
      {lines.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a report's lines, in order
        <View key={i} style={titled || i > 0 ? styles.line : null}>
          <MessageText body={line} selectable={false} {...says} />
        </View>
      ))}
      {facts.length > 0 ? (
        <View style={titled || lines.length > 0 ? styles.under : null}>
          <Facts facts={facts} says={says} />
        </View>
      ) : null}
      {rest ? (
        <View style={titled || lines.length > 0 || facts.length > 0 ? styles.under : null}>
          {folded && start?.kind === "words" ? (
            <RestStart text={start.text} says={says} />
          ) : (
            <MessageText body={folded && start ? start.text : rest} rest selectable={false} {...says} />
          )}
        </View>
      ) : null}
    </View>
  );
}

/** The rest's first two lines, set as the rest is, so opening it moves no word already read. */
function RestStart({ text, says }: { text: string; says: ReportSays }) {
  const look = useRowLook();
  const [first] = blocksOf(text);
  const inline = first?.kind === "paragraph" ? first.inline : null;
  return (
    <Text variant="body" tone="ink2" numberOfLines={2} style={reportRestOf(look.text ?? PAGE_TEXT.md)} {...FIT}>
      {inline && cuts(inline) ? <Spans inline={inline} everyone={says.everyone === true} /> : plainInline(text)}
    </Text>
  );
}

/**
 * Pairs in two columns, the labels' as wide as its widest: each row holds every label too, unseen and no taller than
 * nothing, so the rows agree with no measure. Labels too wide to leave their values half the page stand over them.
 */
function Facts({ facts, says }: { facts: Report["facts"]; says: ReportSays }) {
  const look = useRowLook();
  const size = reportFactOf(look.text ?? PAGE_TEXT.md);
  const labels = facts.map((f) => f.label).join("\n");
  return (
    <View style={styles.facts}>
      {facts.map((fact, i) => {
        const [value] = blocksOf(fact.value);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a report's facts, in order
          <View key={i} style={styles.fact}>
            <View style={styles.label}>
              <Text variant="body" tone="muted" style={size} {...FIT}>
                {fact.label}
              </Text>
              <Text variant="body" style={[size, styles.column]} {...FIT} {...UNHEARD}>
                {labels}
              </Text>
            </View>
            <Text variant="body" tone="ink" style={[size, styles.value]} {...FIT}>
              {value?.kind === "paragraph" ? (
                <Spans inline={value.inline} channelRefs={says.channelRefs} everyone={says.everyone === true} />
              ) : (
                fact.value
              )}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

type Turn = Pick<ViewStyle, "transform"> & CSSTransitionProperties<ViewStyle>;
const turn = (open: boolean, still: boolean): Turn => ({
  transform: [{ rotate: open ? "90deg" : "0deg" }],
  transitionProperty: "transform",
  transitionDuration: still ? 0 : motion.fast,
  transitionTimingFunction: TURN_EASE,
});
const TURN_EASE = cubicBezier(0.23, 1, 0.32, 1);

/**
 * An earlier report of the day on one line: when it was said and its news. A touch opens it in place, whole, and
 * another closes it; left open, it comes back open. Its words fade in where they go, never pushed by an animated
 * height: inside the conversation's list that left an empty frame (`ClippedMessage`).
 */
export function ReportLine({
  kept,
  at,
  body,
  lit = false,
  says,
  onLongPress,
}: {
  /** What it is kept open by (`reportLineKey`). */
  kept: string;
  /** ISO. */
  at: string;
  body: string;
  /** The message gone to (a search, a link): open. */
  lit?: boolean;
  says: ReportSays;
  onLongPress?: (() => void) | undefined;
}) {
  const { when } = useRowEnv();
  const look = useRowLook();
  const { colors: c } = useTheme();
  const still = useReducedMotion();
  const [open, setOpen] = useState(() => lit || keptOpen(kept));
  const grows = useRowGrows();
  const toggle = () => {
    haptics.light();
    grows?.(!open);
    keepOpen(kept, !open);
    setOpen(!open);
  };
  useEffect(() => {
    if (!lit) return;
    keepOpen(kept, true);
    setOpen(true);
  }, [lit, kept]);
  const text = look.text ?? PAGE_TEXT.md;
  const report = reportOf(body);
  const time = when.time(at);
  const title = reportLine(body);
  // Open, the title stays on the line; with none to keep, or one that holds something to open (a link, a channel), the
  // words under it say it all.
  const keeps = report !== null && isWords(report.title);
  const said = open && !keeps ? "" : title;
  return (
    <View style={[styles.earlier, { borderBottomColor: c.line }]}>
      <Pressable
        onPress={toggle}
        onLongPress={onLongPress}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${time}, ${title}`}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View>
          <Text variant="footnote" tone="muted" style={[styles.time, pageTimeOf(text)]} {...FIT}>
            {time}
          </Text>
          {/* As wide as the clock's widest time, so the titles share one edge. */}
          <Text variant="footnote" style={[styles.time, pageTimeOf(text), styles.column]} {...FIT} {...UNHEARD}>
            {when.time(WIDEST)}
          </Text>
        </View>
        <Text
          variant="small"
          tone={open ? "ink" : "muted"}
          style={[pageNameOf(text), styles.title, open && styles.titleOpen]}
          {...(open ? {} : { numberOfLines: 1 })}
          {...FIT}
        >
          {said}
        </Text>
        <Animated.View style={[styles.chev, { height: pageNameOf(text).lineHeight }, turn(open, still)]}>
          <Icon name="right" size={16} color={c.faint} />
        </Animated.View>
      </Pressable>
      {open ? (
        <Animated.View entering={still ? undefined : FadeIn.duration(motion.base)} style={styles.opened}>
          {report ? (
            <ReportWords report={report} titled={!keeps} says={says} />
          ) : (
            <MessageText body={body} selectable={false} {...says} />
          )}
        </Animated.View>
      ) : null}
    </View>
  );
}

/** The widest time a clock says, in 12 hours or 24: two figures an hour, tabular. */
const WIDEST = new Date(2026, 0, 1, 22, 0).toISOString();

/** The routine a message answers, on its name's line on a page: quiet, first to give way, a touch opens the routine. */
export function RoutineName({ id, name }: { id: string; name: string }) {
  const { t } = useRowEnv();
  const { text } = useRowLook();
  return (
    <Pressable
      onPress={() => router.push(routineHref(id))}
      accessibilityRole="button"
      accessibilityHint={t("channel.routineTagTip")}
      hitSlop={NAME_SLOP}
      style={({ pressed }) => [styles.routine, pressed && styles.pressed]}
    >
      <Text variant="footnote" tone="muted" numberOfLines={1} style={text && pageTimeOf(text)} {...FIT}>
        {name}
      </Text>
    </Pressable>
  );
}

/** A name's line is 20 tall: 12 more over and under it make the 44 a finger needs. */
const NAME_SLOP = { top: 12, bottom: 12, left: 4, right: 4 };

/**
 * A routine's earlier message drawn as one line in the conversation (`stackReports`), or one for each report that was
 * added to it: its words are there, whole, a touch away, and the next line or the latest report comes right under it.
 * The first of them says who speaks, for what routine and when it last did (`headTime`), over them all.
 */
export const ReportRow = memo(function ReportRow({
  message: m,
  headTime,
  lit,
  says,
  onLongPress,
}: {
  message: Message;
  /** On the first of them: when the latest was said. */
  headTime?: string | undefined;
  lit: boolean;
  says?: ReportSays;
  onLongPress?: (() => void) | undefined;
}) {
  const { t, when } = useRowEnv();
  const look = useRowLook();
  const rhythm = useRhythm();
  const dir = useRowDirectory();
  const holdParts = useHoldParts();
  const routine = routineReplyOf(m);
  const gap = headTime ? rhythm.turn : 0;
  useEffect(() => {
    if (!holdParts) return;
    holdParts.top.current = gap;
    holdParts.bare.current = true;
  }, [holdParts, gap]);
  const about: ReactNode = routine ? <RoutineName id={routine.id} name={routine.name} /> : null;
  return (
    <LayoutAnimationConfig skipEntering>
      <View style={[lookRows.pageRow, { marginTop: gap }]}>
        {headTime ? (
          <PageHead face={look.faces ? <Face who={m.author} size={PAGE_FACE} live={false} author /> : null}>
            <PageName
              name={look.names ? dir.nameOf(m.author) || t("mobile.chat.someone") : null}
              about={about}
              time={when.time(headTime)}
            />
          </PageHead>
        ) : null}
        {reportPartsOf(m)?.map((part, i) => (
          <ReportLine
            key={part.at}
            kept={reportLineKey(m.id, i)}
            at={part.at}
            body={part.body}
            lit={lit}
            says={says ?? NOTHING}
            onLongPress={onLongPress}
          />
        ))}
      </View>
    </LayoutAnimationConfig>
  );
});
const NOTHING: ReportSays = {};

const styles = StyleSheet.create({
  line: { marginTop: SPACE[1] },
  under: { marginTop: PAGE_TEXT_RHYTHM.block },
  facts: { rowGap: SPACE[2] },
  // The value takes the row's rest, at least half of it: under that the row wraps and it stands under its label.
  fact: { flexDirection: "row", flexWrap: "wrap", columnGap: PAGE_X },
  label: { flexShrink: 0, maxWidth: "100%" },
  column: { height: 0, opacity: 0, overflow: "hidden" },
  value: { flex: 1, minWidth: "50%", fontWeight: "500" },
  earlier: { borderBottomWidth: StyleSheet.hairlineWidth },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: SPACE[3],
    minHeight: REPORT_LINE_H,
    paddingVertical: SPACE[3],
  },
  time: { fontVariant: ["tabular-nums"] },
  title: { flex: 1, minWidth: 0 },
  titleOpen: { fontWeight: "600" },
  chev: { justifyContent: "center" },
  opened: { paddingBottom: SPACE[4] },
  routine: { flexShrink: 1000, minWidth: 0 },
  pressed: { opacity: 0.6 },
});
