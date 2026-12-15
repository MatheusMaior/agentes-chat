import type { CalendarEvent, CalendarRange, SeriesScope } from "@agenteschat/client";
import { useCalendar, useCalendarAction, useReminderAction } from "@agenteschat/client";
import { createsRoutinesFor } from "@agenteschat/client/lib/audience";
import {
  addDays,
  addMinutes,
  busyDays,
  type CalendarView,
  type CalItem,
  type ItemSource,
  isBarItem,
  itemOwners,
  onDay,
  rangeLabel,
  sameDay,
  shortDay,
  slotText,
  startOfDay,
  stepFocus,
  toItems,
  upcomingItems,
  viewDays,
  viewRange,
} from "@agenteschat/client/lib/calendar";
import type { EventDraft, EventSave } from "@agenteschat/client/lib/calendar-form";
import { errorText } from "@agenteschat/client/lib/errors";
import { dateOnly, formatTime, joinNames, toYmd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { browserTimezone } from "@agenteschat/client/lib/routines";
import {
  ApprovalCard,
  Button,
  Dialog,
  DialogFooter,
  FilterToggle,
  Icon,
  type IconName,
  ListRow,
  Menu,
  MenuItem,
  OPEN_LAYER,
  offsetMinutes,
  Popover,
  Toolbar,
  useDelayed,
  useElementWidth,
  useMatchMedia,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type ReactElement, Suspense, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { actorKey, useActors } from "@/components/actors";
import { AgendaView } from "@/components/calendar/AgendaView";
import { CalendarHeader } from "@/components/calendar/CalendarHeader";
import { DayRoutines } from "@/components/calendar/DayRoutines";
import { dayLabel, ItemDetails } from "@/components/calendar/EventChip";
import { EventDetails } from "@/components/calendar/EventDetails";
import { EventDialog } from "@/components/calendar/EventDialog";
import { MiniMonth } from "@/components/calendar/MiniMonth";
import { MonthView } from "@/components/calendar/MonthView";
import { Owners } from "@/components/calendar/Owners";
import { SeriesPrompt } from "@/components/calendar/SeriesPrompt";
import { TimeGrid } from "@/components/calendar/TimeGrid";
import { OpenDetailsContext } from "@/components/details-link";
import { ErrorState, LoadingList } from "@/components/Loading";
import { PHONE_QUERY } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { ZoneSelect } from "@/components/ZoneSelect";
import { calendarBounds } from "@/lib/calendar-range";
import type { CalendarLocation } from "@/lib/calendar-search";
import { lazyDialog } from "@/lib/lazy-dialog";
import { useOpenParam } from "@/lib/open-param";
import { usePageTitle } from "@/lib/page-title";
import { useToast } from "@/lib/toast";
import "./calendar.css";

export { mondayOf } from "@agenteschat/client/lib/calendar";

const RoutineDialog = lazyDialog(() => import("@/pages/RoutinesPage").then((m) => m.RoutineDialog));
/** A linked event's day goes with it when its details close. */
const WITH_OPEN = ["day"];
const SOURCES: { source: ItemSource; icon: IconName }[] = [
  { source: "person", icon: "person" },
  { source: "agent", icon: "agent" },
  { source: "reminder", icon: "bell" },
  { source: "deadline", icon: "issues" },
];
type Filters = Record<ItemSource, boolean>;
const ALL_SOURCES: Filters = { person: true, agent: true, reminder: true, deadline: true };

/** A pending edit or delete of a recurring event: which occurrences? */
interface SeriesAsk {
  action: "edit" | "delete";
  changesRule?: boolean;
  run: (scope: SeriesScope) => void;
}

const isSeries = (e: CalendarEvent | undefined) => Boolean(e?.rule && e.rule.freq !== "once");
const seriesOf = (e: CalendarEvent, scope: SeriesScope) => ({ scope, occurrenceStart: e.occurrenceStart ?? e.start });
/** Nobody's typing and nothing modal is open: single-key shortcuts apply. */
const shortcutsFree = (e: KeyboardEvent) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return false;
  const el = e.target as HTMLElement | null;
  if (el?.closest("input, textarea, select, [contenteditable='true'], [role='combobox']")) return false;
  return !document.querySelector(OPEN_LAYER);
};

/** The agenda starts on the chosen day. An invitation still opens its event in the week grid. */
export function CalendarPage({ day, zone, view: requested }: CalendarLocation & { view?: CalendarView }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  usePageTitle([t("calendar.title")]);
  const toast = useToast();
  const actors = useActors();
  const navigate = useNavigate();
  const openDetails = useContext(OpenDetailsContext);
  const phone = useMatchMedia(PHONE_QUERY);
  const [body, width] = useElementWidth<HTMLDivElement>();
  const compact = phone || Boolean(width && width < 760);
  const action = useCalendarAction(org.id);
  const reminders = useReminderAction(org.id);
  const [now, setNow] = useState(() => new Date());
  const [linked, setLinked] = useOpenParam("open", WITH_OPEN);
  const [landing] = useState<CalendarView>(() => (linked ? (phone ? "day" : "week") : "agenda"));
  const view = requested ?? landing;
  const agenda = view === "agenda";
  const [viewZone, setViewZone] = useState(() => zone ?? browserTimezone() ?? "UTC");
  const toView = (d: Date) => new Date(d.getTime() + (offsetMinutes(viewZone, d) + d.getTimezoneOffset()) * 60_000);
  const fromView = (d: Date) => new Date(d.getTime() - (offsetMinutes(viewZone, d) + d.getTimezoneOffset()) * 60_000);
  const nowInZone = toView(now);
  const today = startOfDay(nowInZone);
  const [focus, setFocus] = useState(() => startOfDay(day ? dateOnly(day) : today));
  const [businessOnly, setBusinessOnly] = useState(false);
  const [showPanel, setPanel] = useState(() => typeof window === "undefined" || window.innerWidth >= 1440);
  const panel = !agenda && showPanel;
  const [creatingRoutine, setCreatingRoutine] = useState(false);
  const [picking, setPicking] = useState(false);
  const spot = { day: toYmd(focus), zone: viewZone };
  const setView = (next: CalendarView) => {
    setOpenKey(null);
    void navigate({
      to: "/org/$orgId/calendar",
      params: { orgId: org.id },
      search: { ...spot, view: next },
      replace: true,
    });
  };
  const [filters, setFilters] = useState<Filters>(ALL_SOURCES);
  // Whose items are hidden (Agentes e pessoas), by `actorKey`.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [dialog, setDialog] = useState<EventDraft | CalendarEvent | null>(null);
  const [ask, setAsk] = useState<SeriesAsk | null>(null);
  const [deleting, setDeleting] = useState<CalendarEvent | null>(null);

  // The current-time line moves every minute.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const days = viewDays(view, focus, businessOnly);
  const { from, to } = viewRange(view, focus);
  const range = useCalendar(org.id, ...calendarBounds(from, to, viewZone));
  const soon = useCalendar(org.id, ...calendarBounds(today, addDays(today, 14), viewZone), panel);
  const shiftItems = (list: CalItem[]) =>
    list.map((it) => (it.allDay ? it : { ...it, start: toView(it.start), end: toView(it.end) }));
  // biome-ignore lint/correctness/useExhaustiveDependencies: toView only depends on the zone
  const all = useMemo(() => shiftItems(toItems(range.data)), [range.data, viewZone]);
  const sourced = all.filter((it) => filters[it.source]);
  // An item of several (a task due) shows while one of them does.
  const ownerShown = (it: CalItem) => !it.owner || itemOwners(it).some((o) => !hidden.has(actorKey(o)));
  const items = sourced.filter(ownerShown);
  const counts = Object.fromEntries(
    SOURCES.map(({ source }) => [source, all.filter((it) => it.source === source).length]),
  );
  const events = useMemo(() => eventsByKey(range.data), [range.data]);
  const upcoming = upcomingItems(
    shiftItems(toItems(soon.data)).filter((it) => filters[it.source] && ownerShown(it)),
    nowInZone,
  );
  // Once the linked event has loaded, its details open; closing them drops the link.
  const shownLink = useRef<string | null>(null);
  useEffect(() => {
    const item = linked && shownLink.current !== linked ? items.find((it) => it.eventId === linked) : undefined;
    if (!item || !linked) return;
    shownLink.current = linked;
    setFocus(startOfDay(item.start));
    setOpenKey(item.key);
  });
  const onOpenKey = (key: string | null) => {
    setOpenKey(key);
    if (!key && linked) setLinked(null);
  };
  const placeholders = useDelayed(range.isLoading);
  const proposals = (range.data?.proposals ?? [])
    .filter((p) => p.status === "pending" && filters.agent && !hidden.has(actorKey({ type: "agent", id: p.agentId })))
    .map((p) => ({ ...p, start: toView(new Date(p.start)).toISOString(), end: toView(new Date(p.end)).toISOString() }))
    // The server includes all outstanding requests. Only proposals in these 30 days make the agenda nonempty.
    .filter((p) => !agenda || (new Date(p.start) >= from && new Date(p.start) < to));
  const busy = busyDays(items, proposals, from, to);

  const newAt = (day: Date) => {
    const start = addMinutes(startOfDay(day), 9 * 60);
    setDialog({ start, end: addMinutes(start, 30) });
  };
  // Keyboard: ←/→ (↑/↓ by week), N, T.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!shortcutsFree(e)) return;
      const k = e.key;
      if (k === "n" || k === "N") {
        e.preventDefault();
        if (posts) newAt(focus);
      } else if (k === "t" || k === "T") {
        e.preventDefault();
        setFocus(startOfDay(today));
      } else if (k === "ArrowLeft" || k === "ArrowRight") {
        e.preventDefault();
        setFocus((f) => addDays(f, k === "ArrowLeft" ? -1 : 1));
      } else if ((k === "ArrowUp" || k === "ArrowDown") && view !== "day") {
        e.preventDefault();
        setFocus((f) => addDays(f, k === "ArrowUp" ? -7 : 7));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const save = ({ input, patch, changesRule }: EventSave) => {
    const editing = dialog && "id" in dialog ? dialog : null;
    const done = (msg: string) => () => {
      toast.show(msg);
      setDialog(null);
    };
    if (!editing) {
      action.mutate(
        { type: "create", input: { ...input, recurrence: "none" } },
        { onSuccess: done(t("calendar.form.created")) },
      );
      return;
    }
    if (Object.keys(patch).length === 0) {
      setDialog(null);
      return;
    }
    const id = editing.id;
    if (isSeries(editing)) {
      setAsk({
        action: "edit",
        changesRule,
        run: (scope) =>
          action.mutate(
            { type: "update", id, patch, series: seriesOf(editing, scope) },
            { onSuccess: done(t("calendar.saved")) },
          ),
      });
      return;
    }
    action.mutate({ type: "update", id, patch }, { onSuccess: done(t("calendar.saved")) });
  };
  const move = (item: CalItem, r: { start: Date; end: Date }) => {
    const e = events.get(item.key);
    if (!e) return;
    const patch = { start: fromView(r.start).toISOString(), end: fromView(r.end).toISOString() };
    const run = (scope?: SeriesScope) =>
      action.mutate({ type: "update", id: e.id, patch, ...(scope ? { series: seriesOf(e, scope) } : {}) });
    if (isSeries(e)) setAsk({ action: "edit", run });
    else run();
  };
  const remove = (e: CalendarEvent) => {
    onOpenKey(null);
    const run = (scope?: SeriesScope) =>
      action.mutate({ type: "remove", id: e.id, ...(scope ? { series: seriesOf(e, scope) } : {}) });
    if (isSeries(e)) setAsk({ action: "delete", run });
    else setDeleting(e);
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
    const event = item.kind === "event" ? events.get(item.key) : undefined;
    if (!event)
      return (
        <ItemDetails
          item={item}
          onCancel={item.reminderId && item.canCancel ? () => cancelReminder(item.reminderId as string) : undefined}
        />
      );
    return (
      <EventDetails
        item={item}
        event={event}
        viewZone={viewZone}
        onClose={() => onOpenKey(null)}
        onEdit={() => {
          onOpenKey(null);
          setDialog(event);
        }}
        onDelete={() => remove(event)}
        responding={action.isPending && action.variables?.type === "respond" && action.variables.id === event.id}
        onRespond={(status) => action.mutate({ type: "respond", id: event.id, status })}
      />
    );
  };
  const inGrid = items.filter((it) => days.some((d) => onDay(it, d)));
  const posts = can(org, "post");
  const mayCreateRoutine = actors.dir.agents.some((a) => createsRoutinesFor(a));
  const filtersOff = Object.values(filters).includes(false) || hidden.size > 0;
  const clearFilters = () => {
    setFilters(ALL_SOURCES);
    setHidden(new Set());
  };
  const owners = (
    <Owners
      items={sourced.filter((it) => days.some((d) => onDay(it, d)))}
      hidden={hidden}
      onToggle={(key) =>
        setHidden((h) => {
          const next = new Set(h);
          if (!next.delete(key)) next.add(key);
          return next;
        })
      }
    />
  );
  // The last range stays on screen while the next one loads: its items say nothing about these days.
  const agendaWaits = range.isLoading || range.isPlaceholderData;
  const agendaEmpty =
    agenda && range.isSuccess && !agendaWaits && inGrid.length === 0 && proposals.length === 0 && !filtersOff;
  const workdays = view === "week" && (
    <FilterToggle pressed={businessOnly} onPressedChange={setBusinessOnly}>
      {t("calendar.businessDays")}
    </FilterToggle>
  );
  const filterChips = (
    <Toolbar size="sm" label={t("calendar.filters")}>
      {compact && workdays}
      {SOURCES.map(({ source, icon }) => (
        <FilterToggle
          key={source}
          icon={icon}
          pressed={filters[source]}
          count={counts[source] ?? 0}
          onPressedChange={() => setFilters((f) => ({ ...f, [source]: !f[source] }))}
        >
          {t(`calendar.filter.${source}`)}
        </FilterToggle>
      ))}
    </Toolbar>
  );

  const newEvent = posts && !agendaEmpty;
  const create =
    newEvent && mayCreateRoutine ? (
      <Menu
        align="end"
        trigger={
          <Button variant="primary" icon="plus">
            {t("calendar.create")}
          </Button>
        }
      >
        <MenuItem icon="calendar" hint="N" onSelect={() => newAt(focus)}>
          {t("calendar.new")}
        </MenuItem>
        <MenuItem icon="repeat" onSelect={() => setCreatingRoutine(true)}>
          {t("routines.new")}
        </MenuItem>
      </Menu>
    ) : newEvent ? (
      <Button variant="primary" icon="plus" onClick={() => newAt(focus)}>
        {t("calendar.new")}
      </Button>
    ) : mayCreateRoutine ? (
      <Button variant="primary" icon="plus" onClick={() => setCreatingRoutine(true)}>
        {t("routines.new")}
      </Button>
    ) : null;
  const period = agenda ? "day" : view;
  const label = rangeLabel(i18n.language, view, days, focus);
  const shortLabel = !compact
    ? label
    : view === "week"
      ? new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "short" }).formatRange(
          days[0] ?? focus,
          days.at(-1) ?? focus,
        )
      : view === "day"
        ? shortDay(i18n.language, focus)
        : new Intl.DateTimeFormat(i18n.language, { month: "short", year: "numeric" }).format(focus);
  const withPicker = (trigger: ReactElement) => (
    <Popover
      label={t("calendar.miniMonth")}
      open={picking}
      onOpenChange={setPicking}
      side="bottom"
      align="start"
      trigger={trigger}
    >
      <MiniMonth
        focus={focus}
        today={today}
        busy={busy}
        onPick={(picked) => {
          setFocus(picked);
          setPicking(false);
        }}
      />
    </Popover>
  );
  const toToday = (
    <Button size="sm" variant="ghost" onClick={() => setFocus(startOfDay(today))}>
      {t("calendar.today")}
    </Button>
  );
  const navigation = (
    <nav className="cal-nav" aria-label={t("calendar.nav")}>
      {agenda && !sameDay(focus, today) && toToday}
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon="chevronLeft"
        aria-label={t(`calendar.prev.${period}`)}
        onClick={() => setFocus((f) => stepFocus(period, f, -1))}
      />
      {!agenda && toToday}
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon="chevronRight"
        aria-label={t(`calendar.next.${period}`)}
        onClick={() => setFocus((f) => stepFocus(period, f, 1))}
      />
    </nav>
  );
  const filterButton = (
    <Popover
      label={t("calendar.filters")}
      side="bottom"
      align="end"
      trigger={
        <Button
          size="sm"
          variant="ghost"
          icon="filter"
          iconOnly={compact || agenda}
          aria-label={t("calendar.filters")}
          aria-pressed={filtersOff || (compact && view === "week" && businessOnly)}
        >
          {!compact && !agenda && t("calendar.filters")}
        </Button>
      }
    >
      <div className="cal-filters">
        {filterChips}
        {owners}
        {agenda && <ZoneSelect value={viewZone} onChange={setViewZone} aria-label={t("calendar.viewZone")} />}
      </div>
    </Popover>
  );
  const routines = agenda && (
    <DayRoutines day={spot.day} zone={viewZone} now={now} today={sameDay(focus, today)} compact={compact} />
  );
  return (
    <div className="cal-page" data-panel={panel || undefined} data-agenda-side={(agenda && !compact) || undefined}>
      <div className="cal-page__header">
        <CalendarHeader mode={view} spot={spot} onCalendar={setView} action={create} />
        {!agenda && (
          <div className="cal-page__tools">
            {withPicker(
              <Button variant="bare" className="cal-period" aria-live="polite" aria-label={label}>
                <span>{shortLabel}</span>
                <Icon name="chevronDown" size={14} />
              </Button>,
            )}
            {navigation}
            {!compact && workdays}
            <div className="cal-page__options">
              {!panel && filterButton}

              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="sidebar"
                aria-label={panel ? t("calendar.hidePanel") : t("calendar.showPanel")}
                aria-expanded={panel}
                onClick={() => setPanel((p) => !p)}
              />
            </div>
          </div>
        )}
      </div>
      <div className="cal-page__body" ref={body}>
        <div className="cal-page__main">
          {range.isError && !range.data && <ErrorState error={range.error} onRetry={() => void range.refetch()} />}
          {(view === "day" || view === "week") && (
            <TimeGrid
              days={days}
              items={items}
              today={today}
              now={nowInZone}
              loading={placeholders}
              focusDay={focus}
              openKey={openKey}
              onOpenKey={onOpenKey}
              details={details}
              onCreate={(r) => {
                if (posts) setDialog(r);
              }}
              onMove={move}
              onFocusDay={setFocus}
              emptyHint={posts && range.isSuccess && inGrid.length === 0 ? t("calendar.emptyHint") : null}
            />
          )}
          {view === "month" && (
            <MonthView
              days={days}
              month={focus.getMonth()}
              items={items}
              today={today}
              now={nowInZone}
              focusDay={focus}
              openKey={openKey}
              onOpenKey={onOpenKey}
              details={details}
              onFocusDay={setFocus}
            />
          )}
          {agenda && agendaWaits && <LoadingList count={4} avatar={false} />}
          {agenda && range.data && !agendaWaits && (
            <AgendaView
              key={spot.day}
              days={days}
              items={items}
              proposals={proposals}
              proposalDetails={(p) => <Proposal proposal={p} />}
              datePicker={compact ? withPicker : undefined}
              routines={compact && routines}
              tools={
                <div className="cal-page__options">
                  {navigation}
                  {filterButton}
                </div>
              }
              today={today}
              now={nowInZone}
              openKey={openKey}
              onOpenKey={onOpenKey}
              details={details}
              onNew={posts ? () => newAt(focus) : undefined}
              onClearFilters={filtersOff ? clearFilters : undefined}
            />
          )}
        </div>
        {agenda && !compact && (
          <aside className="cal-side cal-side--agenda" aria-label={t("calendar.panel")}>
            <MiniMonth focus={focus} today={today} busy={busy} onPick={setFocus} />
            {routines}
          </aside>
        )}
        {panel && (
          <aside className="cal-side" aria-label={t("calendar.panel")}>
            {proposals[0] && <Proposal proposal={proposals[0]} />}
            <MiniMonth focus={focus} today={today} busy={busy} onPick={setFocus} />
            {owners}
            <section className="cal-side__section" aria-label={t("calendar.upcoming")}>
              <h2 className="cal-side__title">{t("calendar.upcoming")}</h2>
              {soon.isLoading ? (
                <LoadingList count={2} />
              ) : soon.isError && !soon.data ? (
                <ErrorState error={soon.error} onRetry={() => void soon.refetch()} />
              ) : upcoming.length === 0 ? (
                <p className="small muted">{t("calendar.upcomingEmpty")}</p>
              ) : (
                <ol className="cal-upcoming">
                  {upcoming.map((it) => {
                    const day = sameDay(it.start, today) ? t("calendar.today") : dayLabel(i18n.language, it.start);
                    return (
                      <li key={it.key}>
                        <ListRow
                          lead={
                            it.owner ? (
                              <ActorAvatar actor={it.owner} size="xs" name={actors.name(it.owner)} />
                            ) : (
                              <Icon name="calendar" size={16} aria-hidden="true" />
                            )
                          }
                          title={it.title}
                          meta={
                            it.allDay || isBarItem(it)
                              ? day
                              : t("calendar.upcomingMeta", {
                                  day,
                                  time: formatTime(i18n.language, it.start.toISOString()),
                                })
                          }
                          onClick={() => {
                            setFocus(startOfDay(it.start));
                            if (view === "month") setView("week");
                          }}
                        />
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
            <section className="cal-side__section" aria-label={t("calendar.filters")}>
              <h2 className="cal-side__title">{t("calendar.filters")}</h2>
              {filterChips}
            </section>
            <section className="cal-side__section" aria-label={t("calendar.viewZone")}>
              <h2 className="cal-side__title">{t("calendar.viewZone")}</h2>
              <ZoneSelect value={viewZone} onChange={setViewZone} aria-label={t("calendar.viewZone")} />
            </section>
          </aside>
        )}
      </div>
      {creatingRoutine && (
        <Suspense fallback={null}>
          <RoutineDialog
            open
            onClose={() => setCreatingRoutine(false)}
            onWebhook={(routine) => openDetails?.({ kind: "routine", id: routine.id })}
          />
        </Suspense>
      )}
      {dialog && (
        <EventDialog
          initial={dialog}
          viewZone={viewZone}
          onClose={() => setDialog(null)}
          onSave={save}
          saving={action.isPending}
        />
      )}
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

function Proposal({ proposal }: { proposal: CalendarRange["proposals"][number] }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const actors = useActors();
  const action = useCalendarAction(org.id);
  const agent = { type: "agent" as const, id: proposal.agentId };
  const when = slotText(i18n.language, proposal.start, proposal.end);
  const people = joinNames(proposal.participants.map(actors.name), t);
  return (
    <ApprovalCard
      status="waiting"
      aria-label={t("calendar.proposal")}
      avatar={actors.avatar(agent)}
      who={<Trans i18nKey="calendar.proposes" values={{ name: actors.name(agent) }} components={[<b key="b" />]} />}
      title={proposal.title}
      detail={[t("calendar.proposalDetail", { when, people }), proposal.note].filter(Boolean).join(" · ")}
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
                { onSuccess: () => toast.show(t("calendar.confirmed")) },
              )
            }
          >
            {t("calendar.confirm")}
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
