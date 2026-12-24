import { type CalItem, dayEntries, itemMark, sameDay, startOfDay } from "@agenteschat/client/lib/calendar";
import { toYmd } from "@agenteschat/client/lib/format";
import { monthGrid } from "@agenteschat/ui";
import { type KeyboardEvent, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Mark, useMarkName } from "./Mark";

/** Marks a day has room for. */
const MARKS = 3;
const STEP: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** A month of days, each with what kinds of things it has. A day picked is where the schedule starts. */
export function SmallMonth({
  month,
  items,
  today,
  picked,
  weekStart,
  onPick,
}: {
  month: Date;
  items: CalItem[];
  today: Date;
  picked: Date;
  weekStart: 0 | 1;
  onPick: (day: Date) => void;
}) {
  const { t, i18n } = useTranslation();
  const nameOf = useMarkName();
  const box = useRef<HTMLDivElement>(null);
  const days = monthGrid(month, weekStart);
  const inMonth = (d: Date) => d.getMonth() === month.getMonth();
  const last = days.findLastIndex(inMonth);
  const weeks = days.slice(0, Math.ceil((last + 1) / 7) * 7);
  const weekday = (d: Date) => new Intl.DateTimeFormat(i18n.language, { weekday: "narrow" }).format(d);
  const long = new Intl.DateTimeFormat(i18n.language, { weekday: "long", day: "numeric", month: "long" });
  const stop = inMonth(picked) ? picked : month;
  // One Tab stop, then the arrows, as in the date picker.
  const onKey = (e: KeyboardEvent) => {
    const step = STEP[e.key];
    if (!step || !(e.target instanceof HTMLElement)) return;
    e.preventDefault();
    const rtl = document.dir === "rtl" && Math.abs(step) === 1 ? -1 : 1;
    const buttons = [...(box.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    buttons[buttons.indexOf(e.target) + step * rtl]?.focus();
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a set of days to pick, not a form's
    <div className="cal-small" role="group" aria-label={t("calendar.miniMonth")} ref={box} onKeyDown={onKey}>
      {weeks.slice(0, 7).map((d) => (
        <span key={toYmd(d)} className="cal-small__dow" aria-hidden="true">
          {weekday(d)}
        </span>
      ))}
      {weeks.map((d) => {
        if (!inMonth(d)) return <span key={toYmd(d)} />;
        const marks = dayEntries(items, d).map((e) => itemMark(e.item));
        const kinds = [...new Set(marks)].map(nameOf);
        return (
          <button
            key={toYmd(d)}
            type="button"
            className="cal-small__day"
            data-today={sameDay(d, today) || undefined}
            data-past={d < startOfDay(today) || undefined}
            aria-current={sameDay(d, today) ? "date" : undefined}
            aria-pressed={sameDay(d, picked)}
            aria-label={[long.format(d), ...kinds].join(", ")}
            tabIndex={sameDay(d, stop) ? 0 : -1}
            onClick={() => onPick(d)}
          >
            <span className="cal-small__num">{d.getDate()}</span>
            <span className="cal-small__marks">
              {marks.slice(0, MARKS).map((mark, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two of a day's marks may be alike
                <Mark key={i} mark={mark} size={12} />
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}
