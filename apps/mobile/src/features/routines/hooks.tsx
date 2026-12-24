import {
  type Routine,
  type RoutineTarget,
  useChannels,
  useDms,
  useMailAccounts,
  useRoutineAction,
} from "@agenteschat/client";
import { createsRoutinesFor } from "@agenteschat/client/lib/audience";
import { addDays, sameDay } from "@agenteschat/client/lib/calendar";
import { knownErrorText } from "@agenteschat/client/lib/errors";
import { formatTime, relativeTime, toYmd, upperFirst, whenAt } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  atWorkWords,
  type RoutineFix,
  routineChannelOf,
  runPixels,
  WAITING_KEYS,
  type Words,
} from "@agenteschat/client/lib/routine-view";
import { browserTimezone, onceParts, routineHookUrl, routineZoneNote } from "@agenteschat/client/lib/routines";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { type HeaderAction, type HeaderMenuItem, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { shortDate } from "../calendar/logic";
import { widgetHref } from "../links/logic";
import { chooseAction } from "../settings/parts";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { copyText, errorHaptic, successHaptic } from "../shared/parts";
import {
  everyMinutes,
  isInbox,
  isRunning,
  nextLine,
  RUN_SLOTS,
  routineTitle,
  runCaption,
  toastParts,
  zoneOf,
} from "./logic";
import { fromApiRule, nextLabel, ruleSentence } from "./rule";

/** Rotinas' words and actions, shared by the list, a routine's screen and the form. */

/** A routine's form to edit it ("Nova rotina"'s screen, with the routine). */
export const editRoutineHref = (id: string) => `/routines/new?edit=${id}`;

/** Says the routine's words (`lib/routine-view`): its key and values, else its fallback key. */
export function useSay() {
  const { t } = useTranslation();
  return useCallback(
    (w: Words) => {
      const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
      return tt(w.key, { ...w.values, ...(w.fallback ? { defaultValue: tt(w.fallback) } : {}) });
    },
    [t],
  );
}

/** My time zone: my profile's in this workspace, else the phone's. */
export function useMyZone(fallback = "UTC"): string {
  const dir = useDirectory();
  const meId = useMeId();
  return (meId ? dir.memberById.get(meId)?.timezone : null) || browserTimezone() || fallback;
}

/** "Quando" in words, in the routine's zone (named when it isn't the phone's, the zone next runs are drawn in). */
export function useWhenText() {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const mailboxes = useMailAccounts(orgId);
  return useCallback(
    (r: Routine) => {
      if (r.trigger.type === "email") {
        const { accountId, folder } = r.trigger;
        const address = mailboxes.data?.find((a) => a.id === accountId)?.address ?? t("mail.routine.unknownMailbox");
        return folder && !isInbox(folder)
          ? t("mail.routine.whenFolder", { address, folder })
          : t("mail.routine.when", { address });
      }
      if (r.trigger.type === "event") return t(`routines.event.${r.trigger.event}`);
      if (r.trigger.type === "webhook") return t("routines.webhook.when");
      if (r.trigger.type === "connector") {
        const to = r.trigger.filter.to;
        return to ? t("mail.routine.when", { address: to }) : t("mail.routine.whenMillionSend");
      }
      const zone = r.trigger.timezone || "UTC";
      const zoneNote = routineZoneNote(zone, i18n.language);
      if (r.trigger.type === "once")
        return t("routines.once", { ...onceParts(i18n.language, r.trigger.at, zone), zone: zoneNote });
      const every = everyMinutes(r.trigger.cron);
      const sentence = r.trigger.rule
        ? ruleSentence(t, i18n.language, fromApiRule(r.trigger.rule, toYmd(new Date())), new Date(), false)
        : every
          ? t("recurrence.s.minutely", { count: every })
          : r.trigger.description;
      return `${sentence}${zoneNote}`;
    },
    [t, i18n.language, mailboxes.data],
  );
}

/** "Próxima em 10 min" (within a day), else "Próxima: sex 16 out, 10:00"; a one-off, an event, a pause. */
export function useNextText() {
  const { t, i18n } = useTranslation();
  const say = useSay();
  return useCallback(
    (r: Routine, now: Date, listed?: readonly string[]): string => {
      const n = nextLine(r, now, listed);
      switch (n.kind) {
        case "running":
          return say(atWorkWords(r));
        case "fired":
          return t("routines.firedAt", { when: whenAt(t, i18n.language, n.at, now) });
        case "canceled":
          return t("routines.canceled");
        case "paused":
          return t("routines.paused");
        case "email":
        case "event":
        case "webhook":
          if (n.week === 0) return t(WAITING_KEYS[n.kind]);
          return t(n.kind === "email" ? "mail.routine.thisWeek" : "routines.eventThisWeek", { count: n.week });
        case "none":
          return "";
        case "soon":
          return t("routines.nextSoon");
        case "minutes":
          return t("routines.nextIn", { when: t("format.inMinutes", { count: n.minutes }) });
        case "hours":
          return t("routines.nextIn", {
            when: n.m ? t("routines.hoursMinutes", { h: n.h, m: n.m }) : t("format.inHours", { count: n.h }),
          });
        case "at":
          return t("routines.next", { when: nextLabel(i18n.language, n.iso, zoneOf(r)) });
      }
    },
    [t, i18n.language, say],
  );
}

/**
 * The next run at a row's end: "In 10 min", "Tomorrow, 8:00 AM", "Fri, Dec 4"; "Now" while it runs, "Paused"; empty for
 * one that waits on something other than the clock.
 */
export function useNextShort() {
  const { t, i18n } = useTranslation();
  return useCallback(
    (r: Routine, now: Date): string => {
      const n = nextLine(r, now);
      if (n.kind === "running") return t("calendar.now");
      if (n.kind === "paused") return t("routines.paused");
      if (n.kind === "soon" || n.kind === "minutes") {
        const time = t("format.inMinutes", { count: n.kind === "minutes" ? n.minutes : 1 });
        return upperFirst(t("followUps.inTime", { time }), i18n.language);
      }
      if ((n.kind !== "hours" && n.kind !== "at") || !r.nextRunAt) return "";
      const at = new Date(r.nextRunAt);
      const time = formatTime(i18n.language, r.nextRunAt);
      if (sameDay(at, now)) return time;
      return sameDay(at, addDays(now, 1))
        ? t("mobile.calendar.line", { what: t("mobile.calendar.tomorrow"), more: time })
        : upperFirst(shortDate(i18n.language, at), i18n.language);
    },
    [t, i18n.language],
  );
}

/** The runs as words: the strip's caption ("Respondeu há 2 h") and what a screen reader hears for it. */
export function useRunWords() {
  const { t, i18n } = useTranslation();
  const say = useSay();
  return useMemo(
    () => ({
      caption: (r: Routine, now: Date) => {
        const c = runCaption(r);
        switch (c.kind) {
          case "running":
            return say(atWorkWords(r));
          case "never":
            return t("routines.neverRan");
          case "silentOf":
            return t("routines.silentOf", { count: c.count, total: c.total });
          case "stopped":
            return t("routines.lastRun.stopped", { when: relativeTime(t, i18n.language, c.at, now) });
          case "last":
            return t(`routines.lastRun.${c.status}`, { when: relativeTime(t, i18n.language, c.at, now) });
        }
      },
      label: (r: Routine) => {
        const runs = runPixels(r.recentRuns).slice(0, RUN_SLOTS);
        if (runs.length === 0) return t("routines.stripNone");
        return t("routines.stripLabel", {
          list: runs
            .map((x) => `${whenAt(t, i18n.language, x.at)}: ${t(`routines.statusWord.${x.status}`)}`)
            .join("; "),
        });
      },
    }),
    [t, i18n.language, say],
  );
}

/** Where it delivers, short: "#produto", "na DM com a Infra", "no #produto (thread)", "Drive". */
export function useTargetLabel() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const channels = useChannels(orgId);
  const dms = useDms(orgId);
  return useCallback(
    (target: RoutineTarget) => {
      if (target.type === "channel") {
        const c = channels.data?.find((x) => x.id === target.channelId);
        return c ? `#${c.name}` : "#";
      }
      // From the chat: "na DM com o Dev", "no #produto (thread)".
      if (target.type === "conversation") {
        const dm = dms.data?.find((d) => d.channelId === target.channelId);
        if (dm) return t("routines.inDm", agentGrammar(dm.with.name));
        const c = channels.data?.find((x) => x.id === target.channelId);
        if (!c) return t("routines.inConversation");
        return target.threadId
          ? t("routines.inThread", { channel: c.name })
          : t("routines.inChannel", { channel: c.name });
      }
      // A widget's own routine (ADR 0135): it redoes its widget, with no message.
      if (target.type === "widget") return t("mobile.dashboards.routineTarget");
      return target.type === "dm" ? t("routines.target.dmShort") : t("routines.target.artifactShort");
    },
    [t, channels.data, dms.data],
  );
}

/**
 * A failed write: "Não deu certo", with the server's reason in the person's words when it is a known one, and the
 * error haptic, so a write that didn't take is felt as well as read.
 */
export function useFailed() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  return useCallback(
    (error: unknown) => {
      errorHaptic();
      const known = knownErrorText(t, error, i18n.language);
      toast({ title: t("mobile.app.failed"), ...(known ? { subtitle: known } : {}), icon: "x" });
    },
    [t, i18n.language, toast],
  );
}

/** Pause, resume, run, stop and the one-tap fixes: one place for the toasts they say (as the web's). */
export function useRoutineControls(r: Routine) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const toast = useToast();
  const failed = useFailed();
  const action = useRoutineAction(orgId);
  const running = isRunning(r);
  const say = (text: string) => toast({ ...toastParts(text), agentId: r.agentId });
  return {
    action,
    /** `onError`: the switch goes back to what it showed. */
    setActive: (active: boolean, onError?: () => void) =>
      action.mutate(
        { type: "active", id: r.id, active },
        {
          onSuccess: () =>
            say(t(active ? "routines.resumedToast" : running ? "routines.pausedRunningToast" : "routines.pausedToast")),
          onError: (error) => {
            onError?.();
            failed(error);
          },
        },
      ),
    run: () => action.mutate({ type: "run", id: r.id }, { onSuccess: successHaptic, onError: failed }),
    stop: () =>
      action.mutate(
        { type: "stop", id: r.id },
        {
          onSuccess: () =>
            say(t(r.state === "usage_paused" ? "routines.usagePause.canceledToast" : "routines.stoppedToast")),
          onError: failed,
        },
      ),
    /** "Voltar ao agente", or "Parar o teste" while it is tested (ADR 0317): its agent does every run again. */
    undoScript: (testing: boolean) =>
      action.mutate(
        { type: "undoScript", id: r.id },
        {
          onSuccess: () => say(t(testing ? "routines.script.testStopped" : "routines.script.undone")),
          onError: failed,
        },
      ),
    /** "Pode virar hábito" (ADR 0317), off by default: on, its agent may be asked for one; off, its habit stops at once. */
    allowHabits: (allowed: boolean) =>
      action.mutate({ type: "update", id: r.id, patch: { scriptsAllowed: allowed } }, { onError: failed }),
    /** Its own model (ADR 0331); null: its agent's again. */
    setModel: (model: string | null) =>
      action.mutate({ type: "update", id: r.id, patch: { model } }, { onError: failed }),
    continueUsage: () =>
      action.mutate(
        { type: "continueUsage", id: r.id },
        {
          onSuccess: (saved) =>
            (saved as Routine).state !== "usage_paused" && say(t("routines.usagePause.continuedToast")),
          onError: failed,
        },
      ),
    fix: (fix: RoutineFix) => {
      const channelId = routineChannelOf(r.target);
      if (fix === "add_agent" && channelId)
        action.mutate(
          { type: "addAgent", id: r.id, agentId: r.agentId, channelId },
          {
            onSuccess: () => say(t("routines.fix.addedToast", { name: dir.nameOf({ type: "agent", id: r.agentId }) })),
            onError: failed,
          },
        );
      else if (fix === "take_over")
        action.mutate(
          { type: "takeOver", id: r.id },
          { onSuccess: () => say(t("routines.fix.takenToast")), onError: failed },
        );
      else
        action.mutate(
          { type: "active", id: r.id, active: true },
          { onSuccess: () => say(t("routines.resumedToast")), onError: failed },
        );
    },
  };
}

/**
 * The routine's "…" in its screen's bar: Abrir widget or Editar, Duplicar, Copiar URL do webhook and Apagar (with the
 * system's confirmation), only what the viewer may do. On iOS the system's own menu opens from the bar button
 * (`PushedHeader actions`); Android lists the same choices in the app's sheet (`chooseAction`). Null with nothing to
 * offer. `onDeleted`: after Apagar worked (the screen goes back).
 */
export function useRoutineMenu(
  r: Routine,
  onDeleted?: () => void,
  /** The screen's own items on top (Pause or Resume). */
  first: HeaderMenuItem[] = [],
): HeaderAction | null {
  const { t } = useTranslation();
  const toast = useToast();
  const failed = useFailed();
  const action = useRoutineAction(useOrgId());
  const dir = useDirectory();
  const title = routineTitle(r);
  const remove = () =>
    Alert.alert(
      t("routines.deleteTitle", { name: title }),
      t("common.joinSentences", {
        a: isRunning(r) ? t("routines.deleteBodyRunning") : t("routines.deleteBody"),
        b: t("common.cantUndo"),
      }),
      [
        { text: t("mobile.common.cancel"), style: "cancel" },
        {
          text: t("routines.deleteConfirm"),
          style: "destructive",
          onPress: () =>
            action.mutate(
              { type: "delete", id: r.id },
              {
                onSuccess: () => {
                  successHaptic();
                  toast({ title: t("routines.deleted") });
                  onDeleted?.();
                },
                onError: failed,
              },
            ),
        },
      ],
    );
  const duplicate = () =>
    action.mutate(
      { type: "duplicate", id: r.id, name: t("routines.copyName", { name: r.name }) },
      {
        onSuccess: (copy) => {
          const name = (copy as Routine | undefined)?.name ?? r.name;
          toast({ ...toastParts(t("routines.duplicated", { name })), agentId: r.agentId });
        },
        onError: failed,
      },
    );
  const hookUrl = routineHookUrl(r);
  // The copy's word is copyText's to say (Android 13 and later say it themselves); a refusal is said everywhere.
  const copyWebhook = async () => {
    const ok = await copyText(hookUrl ?? "", {
      sensitive: true,
      confirm: () => toast({ title: t("routines.webhookCopied") }),
    });
    if (!ok) toast({ title: t("mobile.app.failed"), icon: "x" });
  };
  const items: HeaderMenuItem[] = [...first];
  // A widget's routine is changed from its widget (ADR 0135): "Open widget" stands for Edit, and it isn't duplicated.
  const widget = r.target.type === "widget" ? r.target : null;
  if (widget)
    items.push({
      icon: "chart",
      sf: "square.grid.2x2",
      label: t("widgets.notice.openWidget"),
      onPress: () => router.push(widgetHref(widget.widgetId, widget.dashboardId)),
    });
  else if (r.canManage)
    items.push({
      icon: "pen",
      sf: "pencil",
      label: t("routines.edit"),
      onPress: () => router.push(editRoutineHref(r.id)),
    });
  // A copy is a new routine, its copier's: only for who may make one for its agent (`createsRoutinesFor`, ADR 0085
  // addendum of 2026-11-17), not for its creator alone, who still edits it.
  if (!widget && createsRoutinesFor(dir.agentById.get(r.agentId)))
    items.push({ icon: "copy", sf: "plus.square.on.square", label: t("routines.duplicate"), onPress: duplicate });
  if (r.canManage && hookUrl)
    items.push({ icon: "link", sf: "link", label: t("routines.copyWebhook"), onPress: () => void copyWebhook() });
  if (r.canManage)
    items.push({ icon: "trash", sf: "trash", label: t("routines.delete"), destructive: true, onPress: remove });
  if (items.length === 0) return null;
  return {
    icon: "more",
    sf: "ellipsis",
    label: t("routines.more", { name: title }),
    menu: items,
    onPress: () =>
      chooseAction(
        title,
        items.map((i) => ({ label: i.label, icon: i.icon, destructive: i.destructive, onPress: i.onPress })),
        t("mobile.common.cancel"),
      ),
  };
}
