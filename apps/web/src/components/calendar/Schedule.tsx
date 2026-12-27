import type { CalendarProposal } from "@agenteschat/client";
import {
  addDays,
  type CalItem,
  clockText,
  type DayRow,
  isOnNow,
  isOver,
  itemMark,
  rowsOn,
  sameDay,
} from "@agenteschat/client/lib/calendar";
import { relativeDay, toYmd, upperFirst } from "@agenteschat/client/lib/format";
import { workDuration } from "@agenteschat/client/lib/long-work";
import { Button, cx, Icon, Popover } from "@agenteschat/ui";
import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { AgentsIn, CardPopover, type CardState, slotKey } from "./EventBlock";
import { JoinButton } from "./JoinButton";
import { Mark, useCallPeople, useMarkName, usePlace } from "./Mark";

/** What comes: only the days that have something, each thing with its time in a column of its own. */
export function Schedule({
  from,
  to,
  today,
  month,
  items,
  proposals,
  state,
  proposalCard,
}: {
  /** The day it starts on. */
  from: Date;
  to: Date;
  today: Date;
  /** The month the page's title names: a day of another one says its own. */
  month: Date;
  items: CalItem[];
  proposals: CalendarProposal[];
  state: CardState;
  proposalCard: (proposal: CalendarProposal) => ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const days: { day: Date; rows: DayRow[] }[] = [];
  for (let day = from; day < to; day = addDays(day, 1)) {
    // What is over today is not in the way of what comes; the small month still has it.
    const left = sameDay(day, today) ? items.filter((it) => !isOver(it, state.now)) : items;
    const rows = rowsOn(left, proposals, day);
    if (rows.length > 0) days.push({ day, rows });
  }
  if (days.length === 0) return <p className="cal-none">{t("calendar.nothing")}</p>;
  const say = (d: Date, how: Intl.DateTimeFormatOptions) =>
    upperFirst(new Intl.DateTimeFormat(i18n.language, how).format(d), i18n.language);
  return (
    <div className="cal-list">
      {days.map(({ day, rows }) => {
        const weekday = say(day, { weekday: "long" });
        const date = say(
          day,
          day.getMonth() === month.getMonth() ? { day: "numeric" } : { day: "numeric", month: "long" },
        );
        const near = ([0, 1] as const).find((n) => sameDay(day, addDays(today, n)));
        return (
          <section key={toYmd(day)} aria-labelledby={`cal-${toYmd(day)}`}>
            <h2 id={`cal-${toYmd(day)}`}>
              {near === undefined ? weekday : upperFirst(relativeDay(i18n.language, near), i18n.language)}{" "}
              <span>{near === undefined ? date : `${weekday} ${date}`}</span>
            </h2>
            <ul>
              {rows.map((row) =>
                row.kind === "entry" ? (
                  <Row key={row.entry.key} item={row.entry.item} day={day} state={state} />
                ) : (
                  <ProposalRow key={row.proposal.id} proposal={row.proposal} card={proposalCard} />
                ),
              )}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Row({ item, day, state }: { item: CalItem; day: Date; state: CardState }) {
  const { t, i18n } = useTranslation();
  const name = useRef<HTMLSpanElement>(null);
  const live = isOnNow(item, state.now);
  const mark = itemMark(item);
  const markName = useMarkName()(mark);
  const place = usePlace()(item);
  const voice = item.call && place.channel?.voice;
  const inCall = useCallPeople(item, live);
  const words = (mark !== "google" && item.kind === "event" && place.text) || markName;
  const long = item.kind === "event" && !item.allDay ? workDuration(t, item.end.getTime() - item.start.getTime()) : "";
  const how = inCall.length > 0 ? t("calendar.inCall", { count: inCall.length }) : long;
  // On its later days an event that began before has no time to say.
  const starts = !item.allDay && sameDay(item.start, day);
  return (
    <li data-state={live ? "live" : isOver(item, state.now) ? "past" : undefined}>
      <CardPopover
        item={item}
        slot={slotKey(item, day)}
        state={state}
        side="bottom"
        placeBy={name}
        trigger={
          <Button variant="bare">
            <span className="cal-list__at">
              {live ? t("calendar.now") : starts ? clockText(i18n.language, item.start) : ""}
            </span>
            <Mark mark={mark} size={20} />
            <span className="cal-list__name">
              <span ref={name} dir="auto">
                {item.title}
              </span>
              <AgentsIn item={item} />
            </span>
            <span className={cx("cal-list__where", voice && "ac-iconline")}>
              {voice && <Icon name="volume" size={16} />}
              <span dir="auto">{[words, how].filter(Boolean).join(", ")}</span>
            </span>
          </Button>
        }
      />
      {live && <JoinButton item={item} main />}
    </li>
  );
}

/** A time an agent proposes, in its place in the day: opened, it is confirmed or sent back. */
function ProposalRow({
  proposal,
  card,
}: {
  proposal: CalendarProposal;
  card: (proposal: CalendarProposal) => ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const actors = useActors();
  const name = useRef<HTMLSpanElement>(null);
  const agent = { type: "agent" as const, id: proposal.agentId };
  return (
    <li>
      <Popover
        label={t("calendar.proposal")}
        side="bottom"
        className="cal-pop"
        placeBy={name}
        trigger={
          <Button variant="bare">
            <span className="cal-list__at">{clockText(i18n.language, new Date(proposal.start))}</span>
            <span className="cal-mark">{actors.avatar(agent)}</span>
            <span className="cal-list__name">
              <span ref={name} dir="auto">
                {proposal.title}
              </span>
            </span>
            <span className="cal-list__where">
              <span dir="auto">{t("calendar.proposedBy", { name: actors.name(agent) })}</span>
            </span>
          </Button>
        }
      >
        {card(proposal)}
      </Popover>
    </li>
  );
}
