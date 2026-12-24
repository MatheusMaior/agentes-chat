import { sameDay } from "@agenteschat/client/lib/calendar";
import type { CalKind } from "@agenteschat/client/lib/calendar-kind";
import { dateFormat, toYmd } from "@agenteschat/client/lib/format";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  FlatList,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  StyleSheet,
  View,
} from "react-native";
import { CHROME_MAX_SCALE, PressScale, Text, useTheme, weights } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { KindIcon } from "./KindIcon";
import { monthWeeks, whereText } from "./logic";

/** The weekday letters, Sunday first (the shared `recurrence.wd.*.short`: "D S T Q Q S S"). */
const LETTERS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
/** The number's circle: today filled in ink, the chosen day on the plate. */
const DAY = 30;
/** The icons under it, as small as three of them fit a seventh of the narrowest phone. */
const KIND = 12;
const ICON_GAP = 2;
/** A week's row: the circle, its icons and the room between rows. */
const ROW = 48;

type DayKinds = ReadonlyMap<string, readonly CalKind[]>;

export interface MonthGridProps {
  /** Every month the grid pages through, oldest first (`pagerMonths`). */
  months: readonly Date[];
  /** The month shown: a change from outside (today) pages the grid to it. */
  month: Date;
  today: Date;
  selected: Date;
  /** What each day of the month holds, by `YYYY-MM-DD` (`monthKinds`). */
  kinds: DayKinds;
  /** A swipe landed on another month (stable). */
  onMonth: (month: Date) => void;
  /** A day tapped (stable). */
  onDay: (day: Date) => void;
}

/**
 * The month under its large title, as the system's calendar draws it: the weekday letters, then its weeks (only the
 * month's own days, the rest blank), today in the ink circle, the chosen day on the plate, and under a day the icons of
 * what it holds, three at most; the days behind today are faded. A swipe pages to the next or the last month, the
 * system's own paging scroll on the native thread; a tap on a day starts the schedule under the grid there. The pager is as tall
 * as the shown month's weeks.
 */
export function MonthGrid({ months, month, today, selected, kinds, onMonth, onDay }: MonthGridProps) {
  const { t } = useTranslation();
  const [width, setWidth] = useState(0);
  const list = useRef<FlatList<Date>>(null);
  const shownAt = months.findIndex((m) => m.getTime() === month.getTime());
  // The page the grid rests on: a change of `month` that isn't where it rests (today) pages it there.
  const at = useRef(shownAt);
  useEffect(() => {
    if (width === 0 || shownAt < 0 || shownAt === at.current) return;
    at.current = shownAt;
    list.current?.scrollToIndex({ index: shownAt, animated: true });
  }, [shownAt, width]);
  const onLayout = useCallback((e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width)), []);
  const onEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (width === 0) return;
      const index = Math.round(e.nativeEvent.contentOffset.x / width);
      const next = months[index];
      if (!next || index === at.current) return;
      at.current = index;
      onMonth(next);
    },
    [months, width, onMonth],
  );
  const layout = useCallback(
    (_: ArrayLike<Date> | null | undefined, index: number) => ({ length: width, offset: width * index, index }),
    [width],
  );
  const shownYmd = toYmd(month);
  const renderItem = useCallback(
    ({ item }: { item: Date }) => (
      <MonthPage
        month={item}
        width={width}
        today={today}
        selected={toYmd(item) === shownYmd ? selected : null}
        kinds={toYmd(item) === shownYmd ? kinds : NONE}
        onDay={onDay}
      />
    ),
    [width, today, selected, kinds, shownYmd, onDay],
  );
  const height = monthWeeks(month).length * ROW;
  return (
    <View onLayout={onLayout}>
      <View style={styles.letters} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {LETTERS.map((l) => (
          <Text key={l} variant="caption" tone="faint" style={styles.letter}>
            {t(`recurrence.wd.${l}.short`)}
          </Text>
        ))}
      </View>
      <View style={{ height }}>
        {width > 0 ? (
          <FlatList
            ref={list}
            data={months as Date[]}
            keyExtractor={toYmd}
            renderItem={renderItem}
            extraData={renderItem}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            getItemLayout={layout}
            initialScrollIndex={Math.max(0, shownAt)}
            initialNumToRender={1}
            windowSize={3}
            maxToRenderPerBatch={2}
            onMomentumScrollEnd={onEnd}
          />
        ) : null}
      </View>
    </View>
  );
}

const NONE: DayKinds = new Map();
const NO_KINDS: readonly CalKind[] = [];

/** One month's weeks. Drawn again only when the chosen day, today or its icons change. */
const MonthPage = memo(function MonthPage({
  month,
  width,
  today,
  selected,
  kinds,
  onDay,
}: {
  month: Date;
  width: number;
  today: Date;
  selected: Date | null;
  kinds: DayKinds;
  onDay: (day: Date) => void;
}) {
  return (
    <View style={[styles.page, { width }]}>
      {monthWeeks(month).map((week) => (
        <View key={toYmd(week.find(Boolean) ?? month)} style={styles.week}>
          {week.map((d, i) =>
            d ? (
              <DayCell
                key={toYmd(d)}
                day={d}
                isToday={sameDay(d, today)}
                chosen={selected !== null && sameDay(d, selected)}
                isPast={d < today}
                kinds={kinds.get(toYmd(d)) ?? NO_KINDS}
                onDay={onDay}
              />
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: a blank cell's place in its week
              <View key={`blank-${i}`} style={styles.cell} />
            ),
          )}
        </View>
      ))}
    </View>
  );
});

function DayCell({
  day,
  isToday,
  isPast,
  chosen,
  kinds,
  onDay,
}: {
  day: Date;
  isToday: boolean;
  isPast: boolean;
  chosen: boolean;
  kinds: readonly CalKind[];
  onDay: (day: Date) => void;
}) {
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const date = dateFormat(i18n.language, { weekday: "long", day: "numeric", month: "long" }).format(day);
  const said = [isToday && t("calendar.today"), date, ...new Set(kinds.map((kind) => whereText(t, kind)))];
  // Android can flatten an unpainted view. Send its radius with the fill when selection changes.
  const fill = isToday ? c.ink : chosen ? c.plate : null;
  return (
    <PressScale
      haptic={false}
      fill={false}
      onPress={() => onDay(day)}
      accessibilityRole="button"
      accessibilityLabel={said.filter(Boolean).join(", ")}
      accessibilityState={{ selected: chosen }}
      style={styles.cell}
      contentStyle={styles.cellIn}
    >
      <View style={[styles.num, fill && { backgroundColor: fill, borderRadius: DAY / 2 }]}>
        {/* Grown only as far as the fixed circle and the week's row hold it, as the weekday letters are. */}
        <Text
          variant="callout"
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[
            styles.digits,
            { color: isToday ? c.bg : isPast ? c.muted : c.ink },
            isToday || chosen ? { fontWeight: weights.semibold } : null,
          ]}
        >
          {day.getDate()}
        </Text>
      </View>
      <View style={styles.kinds}>
        {kinds.map((kind, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two of a kind on one day
          <KindIcon key={i} kind={kind} size={KIND} faded={isPast} />
        ))}
      </View>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  letters: { flexDirection: "row", paddingHorizontal: SPACE[2], paddingTop: SPACE[1] },
  letter: { flex: 1, textAlign: "center", lineHeight: 22, fontWeight: weights.semibold },
  page: { paddingHorizontal: SPACE[2] },
  week: { flexDirection: "row", height: ROW },
  cell: { flex: 1 },
  // The column's target, a finger's 44 at least (the screen's seventh is wider on every phone).
  cellIn: { alignItems: "center", gap: ICON_GAP, minHeight: 44 },
  num: { width: DAY, height: DAY, alignItems: "center", justifyContent: "center" },
  // Centred in its circle on Android too: no extra font padding under the digits (the kit's `countBadge`).
  digits: { fontVariant: ["tabular-nums"], includeFontPadding: false, textAlignVertical: "center" },
  kinds: { flexDirection: "row", gap: ICON_GAP, height: KIND },
});
