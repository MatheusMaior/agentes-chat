import type { Actor, CalendarEvent, CalendarProposal, CalendarRange, SeriesScope } from "@agenteschat/client";
import { useCalendar, useCalendarAction, useExternalCalendar, useReminderAction } from "@agenteschat/client";
import {
  addDays,
  addMinutes,
  type CalItem,
  newEventStart,
  proposalConfirmedText,
  proposalConfirmText,
  proposalDetail,
  startOfDay,
  startOfWeek,
  toItems,
} from "@agenteschat/client/lib/calendar";
import type { EventDraft, EventSave } from "@agenteschat/client/lib/calendar-form";
import { errorText } from "@agenteschat/client/lib/errors";
import { dateOnly, toYmd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { appLocale, localeInfo } from "@agenteschat/i18n/locale";
import {
  ApprovalCard,
  Button,
  Dialog,
  DialogFooter,
  PHONE_QUERY,
  useDelayed,
  useElementWidth,
  useMatchMedia,
  useNow,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { CalendarHeader, VIEW_KEYS, type WebCalendarView } from "@/components/calendar/CalendarHeader";
import { type CardState, slotKey } from "@/components/calendar/EventBlock";
import { EventCard, GoogleCard, ItemCard } from "@/components/calendar/EventCard";
import { EventForm } from "@/components/calendar/EventForm";
import { useProposalPlace } from "@/components/calendar/Mark";
import { MonthView } from "@/components/calendar/MonthView";
import { Schedule } from "@/components/calendar/Schedule";
import { SeriesPrompt } from "@/components/calendar/SeriesPrompt";
import { SmallMonth } from "@/components/calendar/SmallMonth";
import { WeekView } from "@/components/calendar/WeekView";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { Trans } from "@/i18n/Trans";
import type { CalendarSearch } from "@/lib/calendar-search";
import { shortcutsFree } from "@/lib/keys";
import { useOpenParam } from "@/lib/open-param";
import { usePageTitle } from "@/lib/page-title";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import "./calendar.css";

/** A linked event's day goes with it when its card closes. */
const WITH_OPEN = ["day"];
/** Under this the month is a small one and the week shows three days. */
const COMPACT = 760;

/** A pending edit or delete of a recurring event: which occurrences? */
interface SeriesAsk {
  action: "edit" | "delete";
  changesRule?: boolean;
  run: (scope: SeriesScope) => void;
}

const isSeries = (e: CalendarEvent | undefined) => Boolean(e?.rule && e.rule.freq !== "once");
const seriesOf = (e: CalendarEvent, scope: SeriesScope) => ({ scope, occurrenceStart: e.occurrenceStart ?? e.start });
const isView = (v: unknown): v is WebCalendarView => typeof v === "string" && v in VIEW_KEYS;
/** The calendar: what comes, a week or a month. It opens on the schedule, then as this person left it. */
export function CalendarPage({ day, view: requested }: Omit<CalendarSearch, "open">) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  usePageTitle([t("calendar.title")]);
  const toast = useToast();
  const navigate = useNavigate();
  const phone = useMatchMedia(PHONE_QUERY);
  const [body, width] = useElementWidth<HTMLDivElement>();
  const compact = phone || Boolean(width && width < COMPACT);
  const action = useCalendarAction(org.id);
  const reminders = useReminderAction(org.id);
  const now = new Date(useNow(60_000));
  const today = startOfDay(now);
  const [linked, setLinked] = useOpenParam("open", WITH_OPEN);
  const viewKey = `${STORAGE_KEYS.calendarView}.${me.user.id}.${org.id}`;
  // A linked event opens in the schedule, which always has room for its card.
  const [landing] = useState<WebCalendarView>(() => {
    const saved = storage.get(viewKey);
    return !linked && isView(saved) ? saved : "agenda";
  });
  const view = requested ?? landing;
  const [focus, setFocus] = useState(() => (day ? dateOnly(day) : today));
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [form, setForm] = useState<EventDraft | CalendarEvent | null>(null);
  const [ask, setAsk] = useState<SeriesAsk | null>(null);
  const [deleting, setDeleting] = useState<CalendarEvent | null>(null);
  const posts = can(org, "post");

  const { weekStart } = localeInfo(appLocale([i18n.language], true) ?? "en");
  const month = new Date(focus.getFullYear(), focus.getMonth(), 1);
  const nextMonth = (n: number) => new Date(month.getFullYear(), month.getMonth() + n, 1);
  const days = compact ? 3 : 7;
  const from = view !== "week" ? month : compact ? focus : startOfWeek(focus, weekStart);
  // The schedule reads on into the next month, so the end of one is not the end of what comes.
  const to = view === "week" ? addDays(from, days) : nextMonth(view === "agenda" ? 2 : 1);
  const range = useCalendar(org.id, from.toISOString(), to.toISOString());
  const external = useExternalCalendar(org.id, from.toISOString(), to.toISOString()).data;
  const items = useMemo(() => toItems(range.data, external), [range.data, external]);
  const events = useMemo(() => eventsByKey(range.data), [range.data]);
  const proposals = range.data?.proposals ?? [];
  // The last range stays on screen while the next one loads: it says nothing about these days.
  const waits = range.isLoading || range.isPlaceholderData;
  const slow = useDelayed(waits);

  const go = (next: { day?: Date; view?: WebCalendarView }) => {
    if (next.day) setFocus(next.day);
    if (!next.view) return onOpenKey(null);
    setOpenKey(null);
    storage.set(viewKey, next.view);
    void navigate({
      to: "/org/$orgId/calendar",
      params: { orgId: org.id },
      search: { day: toYmd(next.day ?? focus), view: next.view },
      replace: true,
    });
  };
  const step = (dir: -1 | 0 | 1) => {
    if (dir === 0) return go({ day: today });
    if (view === "week") return go({ day: addDays(focus, dir * days) });
    const to = nextMonth(dir);
    go({ day: to.getMonth() === today.getMonth() && to.getFullYear() === today.getFullYear() ? today : to });
  };
  const create = posts
    ? () => {
        const start = newEventStart(focus, now);
        setForm({ start, end: addMinutes(start, 30) });
      }
    : undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!shortcutsFree(e)) return;
      const key = e.key.toLowerCase();
      const next = (Object.keys(VIEW_KEYS) as WebCalendarView[]).find((v) =>
        (VIEW_KEYS[v] as readonly string[]).includes(key),
      );
      if (next) go({ view: next });
      else if (key === "t") step(0);
      else if (key === "c" && create) create();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Once the linked event has loaded, its card opens; closing it drops the link.
  const shownLink = useRef<string | null>(null);
  useEffect(() => {
    const item = linked && shownLink.current !== linked ? items.find((it) => it.eventId === linked) : undefined;
    if (!item || !linked) return;
    shownLink.current = linked;
    const at = startOfDay(item.start);
    setFocus(at);
    setOpenKey(slotKey(item, at));
  });
  const onOpenKey = (key: string | null) => {
    setOpenKey(key);
    if (!key && linked) setLinked(null);
  };

  const save = ({ input, patch, changesRule }: EventSave) => {
    const editing = form && "id" in form ? form : null;
    const done = (msg: string) => () => {
      toast.show(msg);
      setForm(null);
    };
    if (!editing)
      return action.mutate(
        { type: "create", input: { ...input, recurrence: "none" } },
        { onSuccess: done(t("calendar.form.created")) },
      );
    if (Object.keys(patch).length === 0) return setForm(null);
    change(editing, patch, { changesRule, onSuccess: done(t("calendar.saved")) });
  };
  /** Changes an event; one that repeats asks first which of its days. */
  const change = (
    e: CalendarEvent,
    patch: EventSave["patch"],
    { changesRule, onSuccess }: { changesRule?: boolean; onSuccess?: () => void } = {},
  ) => {
    const run = (scope?: SeriesScope) =>
      action.mutate(
        { type: "update", id: e.id, patch, ...(scope ? { series: seriesOf(e, scope) } : {}) },
        { onSuccess },
      );
    if (isSeries(e)) setAsk({ action: "edit", changesRule, run });
    else run();
  };
  const remove = (e: CalendarEvent) => {
    onOpenKey(null);
    if (!isSeries(e)) return setDeleting(e);
    setAsk({
      action: "delete",
      run: (scope) => action.mutate({ type: "remove", id: e.id, series: seriesOf(e, scope) }),
    });
  };
  const cancelReminder = (id: string) => {
    setOpenKey(null);
    reminders.mutate(
      { type: "cancel", id },
      {
        onSuccess: () => toast.show(t("calendar.reminderCancelled")),
        onError: (error) => toast.show(errorText(t, error), "error"),
      },
    );
  };
  const details = (item: CalItem) => {
    if (item.source === "google") return <GoogleCard item={item} now={now} />;
    const event = events.get(item.key);
    const { reminderId } = item;
    if (!event)
      return (
        <ItemCard
          item={item}
          now={now}
          onCancel={reminderId && item.canCancel ? () => cancelReminder(reminderId) : undefined}
        />
      );
    return (
      <EventCard
        item={item}
        event={event}
        now={now}
        busy={action.isPending}
        onEdit={() => {
          onOpenKey(null);
          setForm(event);
        }}
        onDelete={() => remove(event)}
        onRespond={(status) => action.mutate({ type: "respond", id: event.id, status })}
        onPeople={(participants: Actor[]) => change(event, { participants })}
      />
    );
  };
  const state: CardState = { now, openKey, onOpenKey, details };

  const empty = !waits && items.length === 0 && !proposals.some((p) => p.status === "pending");
  const small = (
    <SmallMonth
      month={month}
      items={items}
      today={today}
      picked={focus}
      weekStart={weekStart}
      onPick={(picked) => go({ day: picked, view: view === "agenda" ? undefined : "agenda" })}
    />
  );
  return (
    <div className="cal-page" data-view={view} data-compact={compact || undefined}>
      <CalendarHeader
        nav={{ month, view, onView: (next) => go({ view: next }), onStep: step }}
        reconnectId={external?.reconnectId}
        create={create && { label: t("calendar.new"), onPress: create }}
      />
      <div className="cal-page__body" ref={body}>
        {range.isError && !range.data && <ErrorState error={range.error} onRetry={() => void range.refetch()} />}
        {view === "agenda" && range.data && (
          <>
            {waits ? (
              slow && <LoadingList count={4} avatar={false} />
            ) : (
              <Schedule
                key={toYmd(focus)}
                from={focus}
                to={to}
                today={today}
                month={month}
                items={items}
                proposals={proposals}
                state={state}
                proposalCard={(p) => <Proposal proposal={p} />}
              />
            )}
            {/* A new workspace's month has nothing to say yet. */}
            {!(empty && month <= today && today < nextMonth(1)) && small}
          </>
        )}
        {view === "agenda" && slow && !range.data && !range.isError && <LoadingList count={4} avatar={false} />}
        {view === "month" &&
          (compact ? (
            small
          ) : (
            <MonthView
              month={month}
              items={items}
              today={today}
              weekStart={weekStart}
              state={state}
              onPickDay={(picked) => go({ day: picked, view: "agenda" })}
            />
          ))}
        {view === "week" && (
          <WeekView
            days={Array.from({ length: days }, (_, i) => addDays(from, i))}
            items={items}
            loading={waits}
            state={state}
            onCreate={posts ? setForm : undefined}
            onMove={(item, r) => {
              const e = events.get(item.key);
              if (e) change(e, { start: r.start.toISOString(), end: r.end.toISOString() });
            }}
          />
        )}
      </div>
      {form && <EventForm initial={form} onClose={() => setForm(null)} onSave={save} saving={action.isPending} />}
      {deleting && (
        <Dialog
          open
          size="sm"
          title={t("calendar.deleteAsk")}
          description={deleting.title}
          onOpenChange={(o) => !o && setDeleting(null)}
        >
          <DialogFooter>
            <Button onClick={() => setDeleting(null)}>{t("common.cancel")}</Button>
            <Button
              variant="danger"
              onClick={() => {
                action.mutate({ type: "remove", id: deleting.id });
                setDeleting(null);
              }}
            >
              {t("calendar.delete")}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
      <SeriesPrompt
        open={Boolean(ask)}
        action={ask?.action ?? "edit"}
        changesRule={ask?.changesRule}
        onCancel={() => setAsk(null)}
        onPick={(scope) => {
          ask?.run(scope);
          setAsk(null);
        }}
      />
    </div>
  );
}

/** Range events by the key their items use (an occurrence: series id + its start). */
function eventsByKey(range: CalendarRange | undefined) {
  const map = new Map<string, CalendarEvent>();
  for (const e of range?.events ?? [])
    map.set(e.occurrenceStart ? `${e.seriesId ?? e.id}@${e.occurrenceStart}` : e.id, e);
  return map;
}

function Proposal({ proposal }: { proposal: CalendarProposal }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const actors = useActors();
  const placeOf = useProposalPlace();
  const action = useCalendarAction(org.id);
  const agent = { type: "agent" as const, id: proposal.agentId };
  const detail = proposalDetail(t, i18n.language, proposal, actors.name, placeOf(proposal));
  return (
    <ApprovalCard
      status="waiting"
      aria-label={t("calendar.proposal")}
      avatar={actors.avatar(agent)}
      who={<Trans i18nKey="calendar.proposes" values={{ name: actors.name(agent) }} components={[<b key="b" />]} />}
      title={proposal.title}
      detail={[detail, proposal.note].filter(Boolean).join(" · ")}
      actions={
        <>
          <Button
            size="sm"
            variant="primary"
            disabled={action.isPending}
            loading={action.isPending && action.variables?.type === "confirm"}
            onClick={() =>
              action.mutate(
                { type: "confirm", id: proposal.id },
                { onSuccess: () => toast.show(proposalConfirmedText(t, proposal, actors.meId)) },
              )
            }
          >
            {proposalConfirmText(t, proposal, actors.meId)}
          </Button>
          <Button
            size="sm"
            disabled={action.isPending}
            loading={action.isPending && action.variables?.type === "dismiss"}
            onClick={() => action.mutate({ type: "dismiss", id: proposal.id })}
          >
            {t("calendar.otherTime")}
          </Button>
        </>
      }
    />
  );
}
