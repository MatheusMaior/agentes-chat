import {
  ApiError,
  applyCallRecording,
  type CallRecordingEvent,
  type CallView,
  callKeys,
  callRecordingEventOf,
  useApi,
  useCallsRecordable,
  useChannelCall,
} from "@agenteschat/client";
import { type CallStore, RECORD_CONFIRMED_KEY, useCallSnapshot } from "@agenteschat/client/lib/call-store";
import { errorText } from "@agenteschat/client/lib/errors";
import { playSound } from "@agenteschat/client/lib/sounds";
import { taskClock } from "@agenteschat/client/lib/task-manager";
import { Button, Dialog, DialogBody, DialogFooter, RecordingMark, useNow } from "@agenteschat/ui";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { useTheme } from "@/lib/theme";
import { type ToastWho, useToast } from "@/lib/toast";
import { useRealtimeConnection } from "@/realtime/context";
import { useCallState, useCalls } from "./CallProvider";

/**
 * A call's recording on this tab: who started or stopped it is told to everyone in the call with a toast and a
 * sound, the red mark shows wherever the call does while it records, and the bar's Record asks once per device.
 */

type Recording = NonNullable<CallView["recording"]>;

/** The live recording of a conversation's call, if any (from the call's row: `call.updated`, `call.recording`). */
export function useCallRecording(channelId: string | null | undefined): Recording | null {
  const { org } = useOrg();
  return useChannelCall(org.id, channelId)?.recording ?? null;
}

/** "Recording 12:04", ticking: the stage's and the bars' mark while the call records. Nothing while it starts. */
export function RecordingBadge({ channelId, size = "md" }: { channelId: string | null; size?: "md" | "sm" | "dot" }) {
  const { t } = useTranslation();
  const recording = useCallRecording(channelId);
  const since = recording?.state === "recording" ? recording.startedAt : null;
  const now = useNow(since && size !== "dot" ? 1000 : false);
  if (!since) return null;
  return (
    <RecordingMark
      label={t("call.recording")}
      time={size === "dot" ? undefined : taskClock(now - Date.parse(since))}
      size={size}
    />
  );
}

/** The toast a recording event says, or null for none (`failed` before the recorder began: only its starter hears). */
export function recordingToastOf(
  t: TFunction,
  event: CallRecordingEvent,
  me: string,
  nameOf: (by: NonNullable<CallRecordingEvent["by"]>) => string,
): string | null {
  const mine = event.by?.kind === "person" && event.by.id === me;
  if (event.change === "started")
    return mine
      ? t("call.recordToast.youStarted")
      : t("call.recordToast.started", { name: event.by ? nameOf(event.by) : "" });
  if (event.reason === "call_ended") return t("call.recordToast.callEnded");
  if (event.reason === "max_length") return t("call.recordToast.maxLength");
  if (event.reason === "no_start") return event.recording.startedBy === me ? t("call.recordToast.noStart") : null;
  if (event.reason === "recorder") return t("call.recordToast.recorder");
  if (event.reason === "disk") return t("call.recordToast.disk");
  if (!event.by) return t("call.recordToast.recorder");
  return mine ? t("call.recordToast.youStopped") : t("call.recordToast.stopped", { name: nameOf(event.by) });
}

/**
 * Inside `CallProvider`: each `call.recording` updates the call's rows; for this tab's call it plays the sound and
 * shows the toast. Joining a call already recording says so once, with no sound.
 */
export function useRecordingSignals(orgId: string, store: CallStore) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const connection = useRealtimeConnection();
  const me = useOrg().me.user.id;
  const dir = useDirectory(orgId);
  const nameOf = (by: NonNullable<CallRecordingEvent["by"]>) =>
    by.kind === "agent"
      ? (dir.anyAgent(by.id)?.name ?? t("channel.unknownAgent"))
      : (dir.memberById.get(by.id)?.name ?? t("channel.unknownPerson"));
  // Their face before their name in the toast, as the call names them everywhere.
  const whoOf = (by: NonNullable<CallRecordingEvent["by"]>): ToastWho =>
    by.kind === "agent"
      ? { name: nameOf(by), appearance: lookOf(dir.anyAgent(by.id)) }
      : { name: nameOf(by), person: { image: dir.memberById.get(by.id)?.image } };
  const nameRef = useRef(nameOf);
  nameRef.current = nameOf;
  const whoRef = useRef(whoOf);
  whoRef.current = whoOf;
  /** Recordings this tab was told of: the late joiner's line never repeats a start it heard. */
  const told = useRef(new Set<string>());

  useEffect(() => {
    if (!connection) return;
    return connection.onUserEvent((event) => {
      const e = callRecordingEventOf(event);
      if (!e) return;
      const mine = e.callId === store.get().callId;
      if (mine) told.current.add(e.recording.id);
      applyCallRecording(qc, orgId, e);
      if (!mine) return;
      const text = recordingToastOf(t, e, me, nameRef.current);
      if (e.change === "started") playSound("recordingStart");
      else if (e.recording.startedAt) playSound("recordingStop");
      const by = e.by && !(e.by.kind === "person" && e.by.id === me) ? whoRef.current(e.by) : null;
      if (text) toast.show(by ? { text, who: by } : text, "neutral", undefined, undefined, "recordCall");
    });
  }, [connection, me, orgId, qc, store, t, toast]);

  // The provider's own store: this runs inside `CallProvider`, under no `useCalls()` of its own yet.
  const callId = useCallSnapshot(store, (x) => x.callId);
  const channelId = useCallSnapshot(store, (x) => x.channelId);
  const connected = useCallSnapshot(store, (x) => x.status === "connected");
  const recording = useChannelCall(orgId, channelId, Boolean(callId))?.recording;
  const ongoing = connected && recording?.state === "recording" ? recording.id : null;
  useEffect(() => {
    if (!ongoing || told.current.has(ongoing)) return;
    told.current.add(ongoing);
    toast.show(t("call.recordToast.ongoing"), "neutral", undefined, undefined, "recordCall");
  }, [ongoing, t, toast]);
}

/** A recording view from the server onto the call's cached rows (the starter's own button, before any event). */
function cacheRecording(qc: QueryClient, orgId: string, callId: string, recording: Recording | null) {
  const patch = (c: CallView | undefined) => (c && c.id === callId ? { ...c, recording } : c);
  qc.setQueryData<CallView[]>(callKeys.live(orgId), (list) => list?.map((c) => patch(c) ?? c));
  qc.setQueryData<CallView>(callKeys.one(orgId, callId), patch);
}

const confirmed = () => {
  try {
    return localStorage.getItem(RECORD_CONFIRMED_KEY) === "1";
  } catch {
    return false;
  }
};

/**
 * The bar's Record: its state, its press, and the first time on this device the "Record this call?" dialog. While a
 * request is out, or the recorder is starting, the button waits (spins, off).
 */
export function useRecordControl() {
  const { t } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { resolved: theme } = useTheme();
  const calls = useCalls();
  // Each by value: the call's state changes many times a second, and the bar this feeds would draw again each time.
  const callId = useCallState((x) => x.callId);
  const channelId = useCallState((x) => x.channelId);
  const captionsOn = useCallState((x) => x.captionsOn);
  const guest = useCallState((x) => x.guest);
  const { org } = useOrg();
  const orgId = useCallState((x) => x.orgId) ?? org.id;
  const recordable = useCallsRecordable(orgId);
  const recording = useCallRecording(channelId);
  const [pending, setPending] = useState(false);
  const [asking, setAsking] = useState(false);
  const state: "off" | "starting" | "on" =
    pending || recording?.state === "starting" ? "starting" : recording?.state === "recording" ? "on" : "off";

  const start = useCallback(async () => {
    if (!callId) return;
    setPending(true);
    try {
      const view = await api.calls.startRecording(orgId, callId, { captions: captionsOn, theme });
      cacheRecording(qc, orgId, callId, {
        id: view.id,
        startedAt: view.startedAt,
        state: view.state === "recording" ? "recording" : "starting",
      });
    } catch (error) {
      // Someone else's press won the race: theirs is the call's recording, the rows catch up.
      if (error instanceof ApiError && error.code === "recording.already")
        void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
      else toast.show(errorText(t, error), "error");
    } finally {
      setPending(false);
    }
  }, [api, orgId, qc, callId, captionsOn, t, theme, toast]);

  const stop = useCallback(async () => {
    if (!callId || !recording) return;
    setPending(true);
    try {
      await api.calls.stopRecording(orgId, callId, recording.id);
      cacheRecording(qc, orgId, callId, null);
    } catch (error) {
      toast.show(errorText(t, error), "error");
    } finally {
      setPending(false);
    }
  }, [api, orgId, qc, recording, callId, t, toast]);

  const onRecord = () => {
    if (state === "on") return void stop();
    if (state !== "off") return;
    if (confirmed()) return void start();
    setAsking(true);
  };

  const dialog = asking ? (
    <Dialog open onOpenChange={setAsking} title={t("call.recordConfirm.title")} size="sm">
      <DialogBody>
        <p>{t("call.recordConfirm.body")}</p>
      </DialogBody>
      <DialogFooter>
        <Button onClick={() => setAsking(false)}>{t("common.cancel")}</Button>
        <Button
          variant="primary"
          icon="recordCall"
          onClick={() => {
            try {
              localStorage.setItem(RECORD_CONFIRMED_KEY, "1");
            } catch {
              // A private window keeps no flag: it asks again next time.
            }
            setAsking(false);
            void start();
          }}
        >
          {t("call.recordConfirm.record")}
        </Button>
      </DialogFooter>
    </Dialog>
  ) : null;

  // A server that doesn't record calls offers no Record; one already running can still be stopped. Never a guest's to
  // press: what is recorded stays in the conversation.
  const offered = !guest && (recordable || state !== "off");
  return { state: calls && callId ? state : ("off" as const), onRecord: offered ? onRecord : undefined, dialog };
}
