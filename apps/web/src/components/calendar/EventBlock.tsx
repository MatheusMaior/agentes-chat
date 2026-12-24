import {
  type CalItem,
  clockRange,
  clockText,
  isOnNow,
  isOver,
  itemMark,
  itemWhen,
} from "@agenteschat/client/lib/calendar";
import { toYmd } from "@agenteschat/client/lib/format";
import { Button, cx, HOVERLESS, Popover, Tip, useMatchMedia } from "@agenteschat/ui";
import { type CSSProperties, type PointerEvent, type ReactNode, type RefObject, useRef } from "react";
import { useTranslation } from "react-i18next";
import { actorKey, useActors } from "@/components/actors";
import { Mark, useMarkName } from "./Mark";

/** What opens an item's card, and which one is open: an item of several days is drawn once in each. */
export interface CardState {
  now: Date;
  openKey: string | null;
  onOpenKey: (key: string | null) => void;
  details: (item: CalItem) => ReactNode;
}

/** One drawing of an item: the item on that day. */
export const slotKey = (item: Pick<CalItem, "key" | "start">, day: Date = item.start) => `${item.key} ${toYmd(day)}`;

/** The agents in an item, by their faces and names: what pointing at it shows. */
export function AgentsIn({ item }: { item: CalItem }) {
  const actors = useActors();
  const agents = item.people.filter((p) => p.type === "agent");
  if (agents.length === 0) return null;
  return (
    <span className="cal-who">
      {agents.map((a) => (
        <span key={actorKey(a)}>
          {actors.avatar(a)}
          <span dir="auto">{actors.name(a)}</span>
        </span>
      ))}
    </span>
  );
}

/** An item's card, beside what opens it. */
export function CardPopover({
  item,
  slot,
  state,
  trigger,
  side = "right",
  placeBy,
}: {
  item: CalItem;
  slot: string;
  state: CardState;
  trigger: ReactNode;
  side?: "right" | "bottom";
  placeBy?: RefObject<HTMLElement | null>;
}) {
  const open = state.openKey === slot;
  return (
    <Popover
      label={item.title}
      side={side}
      className="cal-pop"
      open={open}
      onOpenChange={(o) => state.onOpenKey(o ? slot : null)}
      trigger={trigger}
      placeBy={placeBy}
    >
      {open && state.details(item)}
    </Popover>
  );
}

/**
 * An item in the month and the week: its mark, its name, its time under it. `time`: "start" (the month), "range" (the
 * week, where the hour is where it stands), or none where the block is one line tall.
 */
export function EventBlock({
  item,
  slot = slotKey(item),
  state,
  time,
  className,
  style,
  onPointerDown,
  children,
}: {
  item: CalItem;
  slot?: string;
  state: CardState;
  time?: "start" | "range";
  className?: string;
  style?: CSSProperties;
  onPointerDown?: (e: PointerEvent<HTMLElement>) => void;
  /** Its bottom edge, dragged to change when it ends. */
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const touch = useMatchMedia(HOVERLESS);
  const box = useRef<HTMLButtonElement>(null);
  const mark = itemMark(item);
  const markName = useMarkName()(mark);
  const live = isOnNow(item, state.now);
  const task = item.kind === "deadline";
  const title = task ? t("calendar.deadline", { number: item.issueNumber, title: item.title }) : item.title;
  const agents = item.people.some((p) => p.type === "agent");
  const shown = state.openKey === slot;
  let at = "";
  if (time && !item.allDay) {
    if (live && time === "start") at = t("calendar.now");
    else if (time === "range" && item.kind !== "reminder") at = clockRange(t, i18n.language, item.start, item.end);
    else at = clockText(i18n.language, item.start);
  }
  return (
    <CardPopover
      item={item}
      slot={slot}
      state={state}
      placeBy={box}
      trigger={
        <button
          ref={box}
          type="button"
          className={cx("cal-ev", className)}
          data-mark={mark}
          data-live={live || undefined}
          data-past={isOver(item, state.now) || undefined}
          data-short={time ? undefined : ""}
          aria-label={[title, markName, itemWhen(t, i18n.language, item, state.now)].join(", ")}
          style={style}
          onPointerDown={onPointerDown}
        >
          <Tip
            className="cal-ev__in"
            look="ac-msg__tip cal-whotip"
            tip={agents && !shown && !touch ? <AgentsIn item={item} /> : null}
          >
            <Mark mark={mark} />
            <span className="cal-ev__name" dir="auto">
              {item.title}
            </span>
            {at && <span className="cal-ev__at">{at}</span>}
          </Tip>
          {children}
        </button>
      }
    />
  );
}

/** "3 more": the items of a day that have no room, all of the day's in one list. */
export function MoreItems({
  count,
  title,
  items,
  day,
  state,
  className,
  style,
}: {
  count: number;
  title: string;
  items: CalItem[];
  day: Date;
  state: CardState;
  className?: string;
  style?: CSSProperties;
}) {
  const { t } = useTranslation();
  const words = t("calendar.more", { count });
  return (
    <Popover
      label={title}
      side="bottom"
      className="cal-pop cal-more"
      trigger={
        <Button variant="bare" className={cx("cal-morebtn", className)} style={style} aria-label={`${words}, ${title}`}>
          {words}
        </Button>
      }
    >
      <h3>{title}</h3>
      <div className="cal-more__list">
        {items.map((it) => (
          <EventBlock key={it.key} item={it} slot={`more ${slotKey(it, day)}`} state={state} time="range" />
        ))}
      </div>
    </Popover>
  );
}
