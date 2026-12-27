import { type CalItem, dayEntries, isOver, sameDay, startOfDay } from "@agenteschat/client/lib/calendar";
import { toYmd } from "@agenteschat/client/lib/format";
import { monthGrid, useElementSize } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { type CardState, EventBlock, MoreItems, slotKey } from "./EventBlock";

/** A day's room before the grid is measured, and what each thing in it takes (px): calendar.css draws them so. */
const ROOM = 122;
const NUM = 26;
const GAP = 2;
const NAME_LINE = 16;
const NAME_LINES = 2;
const MORE = 18;
/** A row never gets shorter than one block and its "more" line: the month scrolls instead. */
const DAY_MIN = 88;
const tall = (it: CalItem, nameChars: number) => {
  const lines = Math.min(NAME_LINES, Math.max(1, Math.ceil(it.title.length / Math.max(1, nameChars))));
  return (it.allDay ? 20 : it.kind === "reminder" ? 34 : 39) + (lines - 1) * NAME_LINE + GAP;
};

/** How many of a day's items fit its room, the "2 more" line counted wherever something is left out. */
export function fitting(items: CalItem[], room: number, nameChars: number) {
  const height = (n: number) => items.slice(0, n).reduce((sum, it) => sum + tall(it, nameChars), 0);
  if (height(items.length) <= room) return items.length;
  let n = items.length - 1;
  while (n > 0 && height(n) + MORE > room) n--;
  return n;
}

/** The month: each day's items as blocks, what has no room folded into "2 more". A day's number opens its schedule. */
export function MonthView({
  month,
  items,
  today,
  weekStart,
  state,
  onPickDay,
}: {
  month: Date;
  items: CalItem[];
  today: Date;
  weekStart: 0 | 1;
  state: CardState;
  onPickDay: (day: Date) => void;
}) {
  const { t, i18n } = useTranslation();
  const [grid, width, height] = useElementSize<HTMLDivElement>();
  const days = monthGrid(month, weekStart);
  const inMonth = (d: Date) => d.getMonth() === month.getMonth();
  const weeks = Math.ceil((days.findLastIndex(inMonth) + 1) / 7);
  const room = height ? Math.max(DAY_MIN, height / weeks) - NUM : ROOM;
  // The mark and the paddings take 42 of a column; a letter about 7.
  const nameChars = width ? Math.floor((width / 7 - 42) / 7) : 18;
  const long = new Intl.DateTimeFormat(i18n.language, { weekday: "long", day: "numeric", month: "long" });
  const short = new Intl.DateTimeFormat(i18n.language, { weekday: "short" });
  return (
    <section className="cal-month" aria-label={t("calendar.grid")}>
      <div className="cal-month__head" aria-hidden="true">
        {days.slice(0, 7).map((d) => (
          <span key={toYmd(d)}>{short.format(d).replace(/\.$/, "")}</span>
        ))}
      </div>
      <div className="cal-month__grid" ref={grid}>
        {days.slice(0, weeks * 7).map((d) => {
          if (!inMonth(d)) return <div key={toYmd(d)} className="cal-month__day" />;
          const now = sameDay(d, today);
          // What is over today is not in the way of what comes, as in the schedule.
          const list = dayEntries(items, d)
            .map((e) => e.item)
            .filter((it) => !now || !isOver(it, state.now));
          const shown = fitting(list, room, nameChars);
          return (
            <div
              key={toYmd(d)}
              className="cal-month__day"
              data-today={now || undefined}
              data-past={d < startOfDay(today) || undefined}
            >
              <button
                type="button"
                className="cal-month__num"
                aria-current={now ? "date" : undefined}
                aria-label={long.format(d)}
                onClick={() => onPickDay(d)}
              >
                {d.getDate()}
              </button>
              {list.slice(0, shown).map((it) => (
                <EventBlock key={it.key} item={it} slot={slotKey(it, d)} state={state} time="start" />
              ))}
              {shown < list.length && (
                <MoreItems count={list.length - shown} title={long.format(d)} items={list} day={d} state={state} />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
