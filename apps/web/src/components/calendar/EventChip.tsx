import type { RoutineTarget } from "@agenteschat/client";
import { useChannels } from "@agenteschat/client";
import { type CalItem, shortDay } from "@agenteschat/client/lib/calendar";
import { formatTime } from "@agenteschat/client/lib/format";
import { appearanceStyle, Button, cx, Icon, Popover } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import type { CSSProperties, ReactNode, PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ActorWho } from "@/components/AgentAvatar";
import { useActors } from "@/components/actors";
import { useOrg } from "@/components/org-context";
import { lookOf } from "@/lib/look";

/**
 * An agent's item takes the agent's colour: its deep end tints the block (`--cal-accent`), its light end is what the
 * dark theme writes in (`--cal-light`). A person's and a due date's come from the CSS.
 */
export function useAccent(item: CalItem): CSSProperties {
  const actors = useActors();
  if (item.source === "agent" || (item.source === "reminder" && item.agentId)) {
    const look = lookOf(actors.dir.agentById.get(item.agentId ?? ""));
    const vars = appearanceStyle(look) as Record<string, string> | undefined;
    return {
      "--cal-accent": vars?.["--av-bottom"] ?? "var(--agent)",
      "--cal-light": vars?.["--av-top"] ?? "var(--agent2)",
    } as CSSProperties;
  }
  return {};
}

/** "09:00–10:00"; a reminder is a moment: "09:00". */
export const timeRange = (locale: string, it: CalItem) =>
  it.kind === "reminder"
    ? formatTime(locale, it.start.toISOString())
    : `${formatTime(locale, it.start.toISOString())}–${formatTime(locale, it.end.toISOString())}`;

/** "seg, 12 out". */
export const dayLabel = shortDay;

/** A moment (a reminder) is over once its time came; anything else once it ended. */
const isOver = (item: CalItem, now: Date) => (item.kind === "reminder" ? item.start <= now : item.end <= now);

/**
 * One item on the calendar, the way Google Calendar draws one: a block tinted
 * in its owner's colour, their face opening its title, what's over lighter. A
 * click opens its details in a popover.
 */
export function EventChip({
  item,
  variant,
  style,
  now,
  measure,
  open,
  onOpenChange,
  details,
  onPointerDown,
  resizeHandle,
}: {
  item: CalItem;
  /**
   * `block` a meeting in the hour grid (its title, then its time where there's room), `moment` a reminder there on
   * one line, `bar` all day or several days, `line` a row in the month and the agenda.
   */
  variant: "block" | "moment" | "bar" | "line";
  style?: CSSProperties;
  now?: Date;
  /** The key its drawn height is measured by (`TimeGrid`). */
  measure?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  details: ReactNode;
  onPointerDown?: (e: ReactPointerEvent<HTMLButtonElement>) => void;
  resizeHandle?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const actors = useActors();
  const accent = useAccent(item);
  const bar = item.allDay;
  const at = (d: Date) => formatTime(i18n.language, d.toISOString());
  const time = bar ? t("calendar.allDay") : timeRange(i18n.language, item);
  const title =
    item.kind === "deadline" ? t("calendar.deadline", { number: item.issueNumber, title: item.title }) : item.title;
  const label = bar ? t("calendar.allDayAria", { title }) : t("calendar.eventAria", { title: item.title, time });
  const owner = item.owner;
  const ownerName = owner ? actors.name(owner) : "";
  // A task nobody has: its kind's glyph stands in for a face where a column has room only for that (the CSS shows it).
  const face = owner ? (
    <ActorWho actor={owner} name={ownerName} faceOnly />
  ) : (
    <Icon name="issues" size={14} inline className="cal-chip__glyph" />
  );
  // Who it is, after the time, where the column has room for it (the CSS shows it).
  const who = owner && <span className="cal-chip__who">{` · ${ownerName}`}</span>;
  const repeat = item.kind === "event" && item.recurring && (
    <>
      {" "}
      <Icon name="repeat" size={14} inline className="cal-chip__repeat" />
    </>
  );
  const range = (
    <span className="cal-chip__time tabular">
      {(variant === "block" || variant === "line") && item.kind === "event" ? (
        <>
          {at(item.start)}
          <span className="cal-chip__end">{`–${at(item.end)}`}</span>
        </>
      ) : (
        time
      )}
      {variant !== "line" && who}
    </span>
  );
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      label={title}
      side="right"
      align="start"
      className="cal-pop"
      trigger={
        <button
          type="button"
          className={cx("cal-chip", `cal-chip--${variant}`)}
          data-source={item.source}
          data-kind={item.kind}
          data-recurring={item.recurring || undefined}
          data-allday={(variant === "line" && bar) || undefined}
          data-past={(now && isOver(item, now)) || undefined}
          data-measure={measure}
          style={{ ...accent, ...style }}
          aria-label={label}
          aria-pressed={open}
          title={owner ? t("calendar.runHint", { name: title, agent: ownerName, time }) : label}
          onPointerDown={onPointerDown}
        >
          {variant === "line" ? (
            // A row: the face, the time, the name, wrapping under the face. A day's bar: the face and the name.
            <>
              {face}
              {!bar && <>{range} </>}
              <span className="cal-chip__title">{title}</span>
              {repeat}
            </>
          ) : (
            <>
              <span className="cal-chip__title">
                {face}
                <span className="cal-chip__name">{title}</span>
                {repeat}
              </span>
              {variant === "block" && <span className="cal-chip__when">{range}</span>}
              {variant === "moment" && <> {range}</>}
            </>
          )}
          {resizeHandle}
        </button>
      }
    >
      {details}
    </Popover>
  );
}

/** The details shared by reminders and task deadlines. */
export function ItemDetails({ item, onCancel }: { item: CalItem; onCancel?: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const channels = useChannels(org.id);
  const target = (tg: RoutineTarget) => {
    if (tg.type === "channel") return `#${channels.data?.find((c) => c.id === tg.channelId)?.name ?? ""}`;
    if (tg.type === "conversation") {
      const c = channels.data?.find((x) => x.id === tg.channelId);
      return c ? `#${c.name}` : t("routines.inConversation");
    }
    return t(tg.type === "dm" ? "routines.target.dmShort" : "routines.target.artifactShort");
  };
  const owner = item.owner;
  const role = owner?.type === "agent" ? actors.dir.agentById.get(owner.id)?.role : undefined;
  return (
    <section className="cal-details" aria-label={item.title}>
      {/* The agent of a reminder or the person assigned to the task. */}
      {owner && (
        <p className="cal-details__owner">
          <ActorWho actor={owner} name={actors.name(owner)} />
          {role && ` · ${role}`}
        </p>
      )}
      <span className="cal-details__title">
        {item.kind === "deadline"
          ? t("calendar.deadline", { number: item.issueNumber, title: item.title })
          : item.title}
      </span>
      <span className="small muted">
        {dayLabel(i18n.language, item.start)}
        {item.allDay ? ` · ${t("calendar.allDay")}` : ` · ${timeRange(i18n.language, item)}`}
      </span>
      {item.kind === "reminder" && item.target && (
        <>
          <span className="small">{t("calendar.reminderPosted", { target: target(item.target) })}</span>
          {item.setBy && (
            <span className="small">
              {t("calendar.reminderBy", { name: actors.name({ type: "person", id: item.setBy }) })}
            </span>
          )}
        </>
      )}
      {item.kind === "deadline" && <span className="small">{t("calendar.deadlineDetail")}</span>}
      <div className="cal-details__actions">
        {item.kind === "deadline" && item.issueNumber !== undefined && (
          <Link
            to="/org/$orgId/issues/$number"
            params={{ orgId: org.id, number: String(item.issueNumber) }}
            className="ac-link small"
          >
            {t("calendar.openIssue")}
          </Link>
        )}
        {onCancel && (
          <Button size="sm" variant="ghost" icon="trash" onClick={onCancel}>
            {t("calendar.cancelReminder")}
          </Button>
        )}
      </div>
    </section>
  );
}
