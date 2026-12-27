import {
  addMinutes,
  type CalItem,
  canEditEvent,
  clockText,
  dragRange,
  HOUR_PX,
  initialScrollMinutes,
  layoutBars,
  layoutDay,
  minutesOfDay,
  onDay,
  SNAP_MIN,
  sameDay,
  shiftDays,
  startOfDay,
} from "@agenteschat/client/lib/calendar";
import { toYmd } from "@agenteschat/client/lib/format";
import { cx } from "@agenteschat/ui";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { type CardState, EventBlock, MoreItems, slotKey } from "./EventBlock";

const HOURS = Array.from({ length: 23 }, (_, h) => h + 1);
/** Movement before a press on an event becomes a drag (px). */
const DRAG_SLOP = 4;
/** Lines of all-day things on top; with more, the last line says how many. */
const LANES = 3;
/** Shorter than this, a block has room for its name alone. */
const TWO_LINES_MIN = 40;
/** A block's own gap to the hour's line (px), and the least it is drawn. */
const BLOCK_GAP = 2;
const BLOCK_MIN = 20;

interface Gesture {
  kind: "create" | "move" | "resize";
  dayIndex: number;
  /** Where the pointer went down (client px). */
  x0: number;
  y0: number;
  /** Create: from and to in the day's column. */
  colY0: number;
  colY1: number;
  item?: CalItem;
  dMin: number;
  dDay: number;
  moved: boolean;
}

/**
 * The week: hours on the left, what has no hour on top, a line for now. Drag on empty room to create, drag an event to
 * move it and its bottom edge to change when it ends.
 */
export function WeekView({
  days,
  items,
  loading,
  state,
  onCreate,
  onMove,
}: {
  days: Date[];
  items: CalItem[];
  loading: boolean;
  state: CardState;
  /** None where I may not post. */
  onCreate?: (range: { start: Date; end: Date }) => void;
  onMove: (item: CalItem, range: { start: Date; end: Date }) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const { now } = state;
  const scroller = useRef<HTMLDivElement>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const latest = useRef<Gesture | null>(null);
  latest.current = gesture;
  const dragged = useRef(false);
  const bars = layoutBars(items, days);
  const folds = bars.some((b) => b.lane >= LANES);
  const shownBars = folds ? bars.filter((b) => b.lane < LANES - 1) : bars;
  const over = (day: Date) => bars.filter((b) => !shownBars.includes(b) && onDay(b.item, day)).map((b) => b.item);
  const long = new Intl.DateTimeFormat(i18n.language, { weekday: "long", day: "numeric", month: "long" });
  const weekday = new Intl.DateTimeFormat(i18n.language, { weekday: "short" });

  const daysKey = days.map(toYmd).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per set of days, when its items are there
  useLayoutEffect(() => {
    // 12 above the hour's line: its label stands half over the line, so the first one in sight shows whole.
    if (scroller.current && !loading)
      scroller.current.scrollTop = (initialScrollMinutes(items, days) / 60) * HOUR_PX - 12;
  }, [daysKey, loading]);

  // Pointer moves and the release, wherever the pointer goes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: listen while a gesture lasts; the latest state is in a ref
  useEffect(() => {
    if (!gesture) return;
    const move = (e: PointerEvent) => {
      const g = latest.current;
      if (!g) return;
      const [dx, dy] = [e.clientX - g.x0, e.clientY - g.y0];
      const moved = g.moved || Math.abs(dx) > DRAG_SLOP || Math.abs(dy) > DRAG_SLOP;
      if (g.kind === "create") return setGesture({ ...g, colY1: g.colY0 + dy, moved });
      const col =
        g.kind === "move"
          ? document.elementFromPoint?.(e.clientX, e.clientY)?.closest<HTMLElement>("[data-col-index]")
          : null;
      setGesture({
        ...g,
        dMin: Math.round(((dy / HOUR_PX) * 60) / SNAP_MIN) * SNAP_MIN,
        dDay: col ? Number(col.dataset.colIndex) - g.dayIndex : g.dDay,
        moved,
      });
    };
    const up = () => {
      const g = latest.current;
      setGesture(null);
      const day = g && days[g.dayIndex];
      if (!g || !day) return;
      if (g.kind === "create") return onCreate?.(dragRange(day, g.colY0, g.moved ? g.colY1 : g.colY0));
      if (!g.moved || !g.item) return;
      dragged.current = true;
      const { start, end } = g.item;
      if (g.kind === "move") {
        const from = addMinutes(shiftDays(start, g.dDay), g.dMin);
        onMove(g.item, { start: from, end: new Date(from.getTime() + (end.getTime() - start.getTime())) });
      } else {
        const to = addMinutes(end, g.dMin);
        onMove(g.item, { start, end: to > start ? to : addMinutes(start, SNAP_MIN) });
      }
    };
    const cancel = () => setGesture(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [gesture !== null]);

  const press = (e: ReactPointerEvent<HTMLElement>, kind: Gesture["kind"], dayIndex: number, item?: CalItem) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    dragged.current = false;
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const at = { x0: e.clientX, y0: e.clientY, colY0: y, colY1: y };
    setGesture({ kind, dayIndex, item, ...at, dMin: 0, dDay: 0, moved: false });
  };
  /** The click that ends a drag opens nothing. */
  const dragState: CardState = {
    ...state,
    openKey: gesture?.moved ? null : state.openKey,
    onOpenKey: (key) => {
      if (key && dragged.current) dragged.current = false;
      else state.onOpenKey(key);
    },
  };

  return (
    <section
      className="cal-week"
      style={{ "--days": days.length } as CSSProperties}
      aria-label={t("calendar.grid")}
      aria-busy={loading || undefined}
    >
      <div className="cal-week__top">
        {days.map((d, i) => (
          <span
            key={toYmd(d)}
            className="cal-week__dow"
            style={{ gridColumn: i + 1 }}
            data-today={sameDay(d, now) || undefined}
            data-past={d < startOfDay(now) || undefined}
            aria-current={sameDay(d, now) ? "date" : undefined}
          >
            {weekday.format(d).replace(/\.$/, "")} <b>{d.getDate()}</b>
          </span>
        ))}
        {shownBars.map((b) => (
          <EventBlock
            key={b.item.key}
            item={b.item}
            state={state}
            style={{ gridColumn: `${b.from + 1} / span ${b.span}`, gridRow: b.lane + 2 }}
          />
        ))}
        {folds &&
          days.map((d, i) => {
            const rest = over(d);
            return (
              rest.length > 0 && (
                <MoreItems
                  key={toYmd(d)}
                  count={rest.length}
                  title={long.format(d)}
                  items={items.filter((it) => bars.some((b) => b.item === it) && onDay(it, d))}
                  day={d}
                  state={state}
                  style={{ gridColumn: i + 1, gridRow: LANES + 1 }}
                />
              )
            );
          })}
      </div>
      <div className="cal-week__scroll" ref={scroller}>
        <div className="cal-week__body" style={{ height: 24 * HOUR_PX }}>
          {HOURS.map((h) => (
            <span key={h} className="cal-week__hour" style={{ top: h * HOUR_PX }} aria-hidden="true">
              {clockText(i18n.language, new Date(2000, 0, 1, h))}
            </span>
          ))}
          {days.map((d, i) => {
            const ghost =
              gesture?.kind === "create" && gesture.moved && gesture.dayIndex === i
                ? dragRange(d, gesture.colY0, gesture.colY1)
                : null;
            const laid = layoutDay(items, d);
            return (
              // A drag here is a pointer's shortcut to Create, which the keys have.
              <div
                key={toYmd(d)}
                className="cal-week__col"
                data-col-index={i}
                onPointerDown={(e) => {
                  if (onCreate && e.target === e.currentTarget) press(e, "create", i);
                }}
              >
                {sameDay(d, now) && (
                  <span
                    className="cal-week__now"
                    style={{ top: (minutesOfDay(now) / 60) * HOUR_PX }}
                    aria-hidden="true"
                  />
                )}
                {laid.map((p) => {
                  const it = p.item;
                  const style = {
                    top: (p.top / 60) * HOUR_PX,
                    left: `calc(${p.left * 100}% + 1px)`,
                    width: `calc(${p.width * 100}% - 5px)`,
                  };
                  if (p.more)
                    return (
                      <MoreItems
                        key={slotKey(it)}
                        count={p.more.length}
                        title={long.format(d)}
                        items={p.more}
                        day={d}
                        state={state}
                        className="cal-week__more"
                        style={{ ...style, height: Math.max(BLOCK_MIN, (p.height / 60) * HOUR_PX - BLOCK_GAP) }}
                      />
                    );
                  const editable = it.eventId !== undefined && canEditEvent(org, it.owner, me.user.id);
                  const g = gesture?.moved && gesture.item?.key === it.key ? gesture : null;
                  const minutes = Math.max(SNAP_MIN, p.height + (g?.kind === "resize" ? g.dMin : 0));
                  const short = minutes < TWO_LINES_MIN;
                  const height = Math.max(BLOCK_MIN, (minutes / 60) * HOUR_PX - BLOCK_GAP);
                  // What a later one lies over is out of sight: the words end above it.
                  const covered = laid.filter((o) => o.over && o.top > p.top && o.top < p.top + p.height);
                  const room =
                    Math.min(height, ...covered.map((o) => ((o.top - p.top) / 60) * HOUR_PX)) - (short ? 4 : 9);
                  // A moment takes no time, so a long name has a second line where nothing else is.
                  const roomy =
                    it.kind === "reminder" &&
                    laid.every((o) => o === p || o.top + o.height <= p.top || o.top >= p.top + TWO_LINES_MIN);
                  return (
                    <EventBlock
                      key={it.key}
                      item={it}
                      state={dragState}
                      className={cx("cal-week__ev", p.over && "is-over", roomy && "is-roomy")}
                      time={short ? undefined : "range"}
                      style={{
                        ...style,
                        ...(it.kind !== "reminder" && {
                          height,
                          "--room": `${room}px`,
                          "--lines": Math.floor(room / 16),
                        }),
                        ...(g?.kind === "move" && {
                          zIndex: 3,
                          transform: `translate(${(g.dDay * 100) / p.width}%, ${(g.dMin / 60) * HOUR_PX}px)`,
                        }),
                      }}
                      onPointerDown={editable ? (e) => press(e, "move", i, it) : undefined}
                    >
                      {editable && (
                        <span
                          className="cal-week__edge"
                          aria-hidden="true"
                          onPointerDown={(e) => press(e, "resize", i, it)}
                        />
                      )}
                    </EventBlock>
                  );
                })}
                {ghost && (
                  <span
                    className="cal-week__ghost"
                    style={{
                      top: (minutesOfDay(ghost.start) / 60) * HOUR_PX,
                      height: ((ghost.end.getTime() - ghost.start.getTime()) / 3_600_000) * HOUR_PX,
                    }}
                    aria-hidden="true"
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
