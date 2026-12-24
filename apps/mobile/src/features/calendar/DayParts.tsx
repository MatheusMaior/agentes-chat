import type { Actor, CalendarProposal } from "@agenteschat/client";
import type { CalItem, DayRow } from "@agenteschat/client/lib/calendar";
import type { CalKind } from "@agenteschat/client/lib/calendar-kind";
import { formatTime, joinNames, uses12h } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, CHROME_MAX_SCALE, Icon, LIST_TITLE_VARIANT, RowPressable, Text, useFontScale, useTheme } from "@/ui";
import { controlRadius } from "@/ui/radius";
import { SCREEN_X, SPACE, TOUCH } from "@/ui/rhythm";
import { KindIcon } from "./KindIcon";
import { type CallPlace, dayHeading, isOn, isOver, rowKind, rowLine } from "./logic";

const MARK = 20;
/** The title's line. */
const LINE = 22;
/** What is on now sits on a plate wider than its words, which stay on the screen's edge with the others. */
const PLATE_X = SPACE[1];

/**
 * The time's column: "14:00", wider where the clock has twelve hours ("10:30 AM"), grown as far as its words grow (they
 * stop at the chrome's cap), so a larger text size never cuts a time.
 */
const useTimeWidth = (locale: string) =>
  Math.round((uses12h(locale) ? 72 : 48) * Math.min(useFontScale(), CHROME_MAX_SCALE));

/** A day's heading: "Today" and "Wednesday 18". */
export function DayHeading({ day, today, month }: { day: Date; today: Date; month: Date }) {
  const { t, i18n } = useTranslation();
  const [name, date] = dayHeading(t, i18n.language, day, today, month);
  return (
    <View style={styles.heading} accessible accessibilityRole="header" accessibilityLabel={`${name}, ${date}`}>
      <Text variant="title3">{name}</Text>
      <Text variant="body" tone="muted">
        {date}
      </Text>
    </View>
  );
}

export interface CalRowProps {
  /** "2:00 PM", or "Now"; empty for what has no time of its own (a task due, a whole day). */
  time: string;
  kind: CalKind;
  title: string;
  /** Where and how long, or what it is. */
  sub: string;
  /** A voice channel's call: its speaker before its name. */
  voice?: boolean;
  /** An agent's proposal: whose it is, in the color of what waits on you, and who it is with. */
  asks?: { by: string; names: string | null };
  /** A proposal's answers, under the words. */
  acts?: ReactNode;
  on: boolean;
  past: boolean;
  /** What a tap opens; none for a row whose buttons answer it. */
  onPress?: () => void;
  onJoin?: { run: () => void; pending: boolean } | null;
}

/**
 * One line of a day: the time in its column, the kind's icon, the title and what it is under it; past rows faint. What
 * is on now stands on a plate, says "Now" and, where there is something to join, has Join at its end: a button beside
 * the row and not in it, so a screen reader finds both. At the large text sizes Join goes under the words.
 */
export function CalRow({ time, kind, title, sub, voice, asks, acts, on, past, onPress, onJoin }: CalRowProps) {
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const timeCol = useTimeWidth(i18n.language);
  const scale = useFontScale();
  const stacked = scale > CHROME_MAX_SCALE;
  // The time and the icon stand on the title's first line, however tall the text size makes it.
  const line = { height: Math.round(LINE * scale), justifyContent: "center" as const };
  const said = [time, title, sub, asks?.by, asks?.names].filter(Boolean).join(", ");
  const quiet = past ? c.faint : c.muted;
  const body = (
    <>
      <View style={[line, { width: timeCol }]}>
        <Text
          variant="small"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[styles.time, { color: on ? c.ink : quiet }]}
        >
          {time}
        </Text>
      </View>
      <View style={line}>
        <KindIcon kind={kind} size={MARK} faded={past} />
      </View>
      <View style={styles.text}>
        <Text variant={LIST_TITLE_VARIANT} numberOfLines={stacked ? 0 : 2} style={{ color: past ? c.faint : c.ink }}>
          {title}
        </Text>
        <View style={styles.sub}>
          {voice ? <Icon name="sound" size={16} color={quiet} /> : null}
          <Text variant="small" numberOfLines={stacked ? 0 : 2} style={[styles.shrink, { color: quiet }]}>
            {sub}
          </Text>
        </View>
        {asks ? (
          <>
            {asks.names ? (
              <Text variant="small" tone="muted" numberOfLines={2}>
                {asks.names}
              </Text>
            ) : null}
            <Text variant="small" style={{ color: c.amber }}>
              {asks.by}
            </Text>
          </>
        ) : null}
        {acts ? <View style={styles.acts}>{acts}</View> : null}
      </View>
    </>
  );
  const joinButton = onJoin ? (
    <Button variant="primary" size="sm" label={t("call.join")} loading={onJoin.pending} onPress={onJoin.run} />
  ) : null;
  return (
    <View style={[styles.box, stacked && styles.stacked, on && { backgroundColor: c.plate }]}>
      {onPress ? (
        <RowPressable
          onPress={onPress}
          hold
          radius={PLATE_RADIUS}
          accessibilityRole="button"
          accessibilityLabel={said}
          style={[styles.row, !stacked && styles.grow]}
        >
          {body}
        </RowPressable>
      ) : (
        <View style={[styles.row, !stacked && styles.grow]}>{body}</View>
      )}
      {joinButton ? (
        <View style={stacked ? [styles.joinUnder, { marginStart: timeCol + SPACE[3] * 3 + MARK }] : styles.join}>
          {joinButton}
        </View>
      ) : null}
    </View>
  );
}

/** What the rows share, worked out once for the list. */
export interface RowContext {
  locale: string;
  now: Date;
  meId: string | null;
  t: ReturnType<typeof useTranslation>["t"];
  nameOf: (who: Actor) => string;
  placeOf: (channelId: string | null | undefined) => CallPlace | null;
  whoIsIn: (item: CalItem) => Actor[];
  joinFor: (item: CalItem) => (() => void) | null;
  joining: boolean;
  onOpen: (item: CalItem) => void;
  busy: boolean;
  onAnswer: (proposal: CalendarProposal, decision: "confirm" | "dismiss") => void;
}

/** A day's row as `CalRow` draws it: an item, or an agent's proposed time with its two answers. */
export function rowProps(row: DayRow, ctx: RowContext): CalRowProps {
  const { locale, now, t } = ctx;
  const kind = rowKind(row);
  if (row.kind === "proposal") {
    const p = row.proposal;
    const place = ctx.placeOf(p.callChannelId);
    const g = agentGrammar(ctx.nameOf({ type: "agent", id: p.agentId }));
    const others = p.participants.filter((a) => !(a.type === "person" && a.id === ctx.meId)).map(ctx.nameOf);
    return {
      time: formatTime(locale, p.start),
      kind,
      title: p.title,
      sub: rowLine(t, row, place),
      voice: place?.voice === true,
      asks: {
        by: t("mobile.calendar.proposalBy", { name: g.name, context: g.context }),
        names: others.length > 0 ? t("mobile.calendar.withNames", { names: joinNames(others, t) }) : null,
      },
      acts: (
        <>
          <Button
            variant="primary"
            size="sm"
            label={t("mobile.calendar.confirm")}
            disabled={ctx.busy}
            onPress={() => ctx.onAnswer(p, "confirm")}
          />
          <Button
            variant="secondary"
            size="sm"
            label={t("calendar.otherTime")}
            disabled={ctx.busy}
            onPress={() => ctx.onAnswer(p, "dismiss")}
          />
        </>
      ),
      on: false,
      past: false,
    };
  }
  const it = row.entry.item;
  const on = it.kind === "event" && !it.allDay && isOn(it, now);
  const place = ctx.placeOf(it.channelId);
  const run = on ? ctx.joinFor(it) : null;
  return {
    time: on ? t("calendar.now") : it.allDay ? "" : formatTime(locale, row.entry.at.toISOString()),
    kind,
    title: it.title,
    sub: rowLine(t, row, place, on ? ctx.whoIsIn(it).length : 0),
    voice: kind === "call" && place?.voice === true,
    on,
    past: isOver(it, now),
    onPress: () => ctx.onOpen(it),
    onJoin: run && { run, pending: ctx.joining },
  };
}

const PLATE_RADIUS = controlRadius(TOUCH);

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  grow: { flex: 1 },
  heading: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: SPACE[2],
    paddingTop: SPACE[6],
    paddingBottom: SPACE[1],
    paddingHorizontal: SCREEN_X,
  },
  box: { flexDirection: "row", alignItems: "center", marginHorizontal: PLATE_X, borderRadius: PLATE_RADIUS },
  stacked: { flexDirection: "column", alignItems: "stretch" },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: SPACE[3],
    minHeight: TOUCH,
    paddingVertical: SPACE[2],
    paddingHorizontal: SCREEN_X - PLATE_X,
  },
  time: { fontVariant: ["tabular-nums"] },
  text: { flex: 1, minWidth: 0 },
  sub: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[2], marginTop: SPACE[2] },
  join: { paddingEnd: SPACE[2] },
  joinUnder: { alignItems: "flex-start", paddingBottom: SPACE[3] },
});
