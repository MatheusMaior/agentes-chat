import { ApiError, createRequester, enc } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { playSound } from "@agenteschat/client/lib/sounds";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { authedFetch } from "@/lib/auth";
import { serverUrl } from "@/lib/server";
import { readValueSync, STORED, writeValue } from "@/lib/storage";
import { useRealtime } from "@/providers/realtime";
import { Text, useReducedMotion, useTheme, useToast } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { confirmAction } from "../settings/parts";
import { Face } from "../shared/Face";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { callClock } from "./logic";
import { callKeys, useCalls } from "./queries";
import {
  type CallRecordingView,
  isCapturing,
  type LiveRecording,
  liveOfView,
  liveRecordingOf,
  recordingEventOf,
  recordingNotice,
} from "./recording";
import { type CallSession, callNow } from "./session";
import type { CallView } from "./types";

/** The recording routes (`/api/app/organizations/{orgId}/calls/{callId}/recordings`). */
function recordings() {
  const request = createRequester({ baseUrl: serverUrl(), fetch: (url, init) => authedFetch(url, init) });
  const base = (orgId: string, callId: string) =>
    `/api/app/organizations/${enc(orgId)}/calls/${enc(callId)}/recordings`;
  return {
    start: (orgId: string, callId: string, body: { captions: boolean; theme: "light" | "dark" }) =>
      request<CallRecordingView>(base(orgId, callId), { method: "POST", json: body }),
    stop: (orgId: string, callId: string, recordingId: string) =>
      request<CallRecordingView>(`${base(orgId, callId)}/${enc(recordingId)}`, { method: "DELETE" }),
  };
}

/** Recordings this phone already told the person about: a late joiner's notice never repeats a start they heard. */
const announced = new Set<string>();

const DOT = 8;

/** The red dot, pulsing every 2 s while it records; steady with reduced motion. */
export function RecordingDot({ size = DOT }: { size?: number }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const k = useSharedValue(1);
  useEffect(() => {
    if (reduced) return;
    k.value = withRepeat(withTiming(0.35, { duration: 1000, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => cancelAnimation(k);
  }, [reduced, k]);
  const pulse = useAnimatedStyle(() => ({ opacity: reduced ? 1 : k.value }));
  return (
    <Animated.View
      style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.danger }, pulse]}
    />
  );
}

/**
 * "● Recording 2:03" while a call records: on the call's stage, on its clock's line, so the stage never moves as it
 * starts, and on the call's sheet before joining. Tabular figures keep its width as its clock counts.
 */
export function RecordingMark({
  startedAt,
  maxFontSizeMultiplier,
}: {
  startedAt: string;
  maxFontSizeMultiplier?: number | undefined;
}) {
  const { t } = useTranslation();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const time = callClock(Math.max(0, Date.now() - Date.parse(startedAt)));
  return (
    <View accessible accessibilityLabel={t("mobile.phoneCall.recording.markSaid", { time })} style={styles.mark}>
      <RecordingDot />
      <Text variant="footnote" numberOfLines={1} maxFontSizeMultiplier={maxFontSizeMultiplier}>
        {t("mobile.phoneCall.recording.mark")}
      </Text>
      <Text
        variant="footnote"
        tone="muted"
        numberOfLines={1}
        maxFontSizeMultiplier={maxFontSizeMultiplier}
        style={styles.clock}
      >
        {time}
      </Text>
    </View>
  );
}

/** The dot alone, where a line has no room for the word (the call's bar, the strip in the chat). */
export function RecordingDotSaid() {
  const { t } = useTranslation();
  return (
    <View accessible accessibilityLabel={t("mobile.phoneCall.recording.mark")} style={styles.dotBox}>
      <RecordingDot />
    </View>
  );
}

/**
 * `call.recording` on the person's own events: the call's row takes the recording as it is, and when this phone is in
 * that call, a toast says who started or stopped it, with its sound. Mounted once, in the signed-in app.
 */
export function useCallRecordingSignals() {
  const { connection } = useRealtime();
  const orgId = useOrgId();
  const meId = useMeId() ?? "";
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation();
  const dir = useDirectory();
  // The latest words and names, read when an event comes: the subscription itself stays put.
  const now = useRef({ t, dir, meId, toast });
  now.current = { t, dir, meId, toast };
  useEffect(() => {
    if (!connection) return;
    return connection.onUserEvent((event) => {
      const e = recordingEventOf(event);
      if (!e) return;
      qc.setQueryData<CallView>(callKeys.call(orgId, e.callId), (c) =>
        c ? { ...c, recording: liveOfView(e.recording) } : c,
      );
      void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
      const here = callNow();
      if (!here || here.callId !== e.callId || here.status === "ended") return;
      const { t, dir, meId, toast } = now.current;
      const notice = recordingNotice(e, meId);
      if (e.change === "started") announced.add(e.recording.id);
      const name = e.by ? dir.nameOf({ type: e.by.kind, id: e.by.id }) : "";
      // Someone else named in it: their face leads it, as the web's toast has it.
      const by = notice.named ? e.by : null;
      toast({
        title: t(`mobile.phoneCall.recording.toast.${notice.key}`, { name }),
        icon: notice.failed ? "x" : "record",
        ...(by ? { face: <Face who={{ type: by.kind, id: by.id }} size={24} live={false} /> } : {}),
        ...(notice.failed ? {} : { tone: e.change === "started" ? ("danger" as const) : ("neutral" as const) }),
      });
      if (notice.sound) playSound(notice.sound);
    });
  }, [connection, orgId, qc]);
}

/** Past this after joining, a recording the call shows started while this phone was in it: its own event says so. */
const JOIN_GRACE_MS = 5_000;

/** Joining a call that already records: "This call is being recorded", once, with no sound. */
export function useRecordingJoinNotice(session: CallSession, call: CallView | undefined) {
  const { t } = useTranslation();
  const toast = useToast();
  const live = liveRecordingOf(call);
  const id = isCapturing(live) ? live.id : null;
  const since = isCapturing(live) ? Date.parse(live.startedAt) : 0;
  const connected = session.status === "connected";
  useEffect(() => {
    if (!id || !connected || announced.has(id) || since > session.startedAt + JOIN_GRACE_MS) return;
    announced.add(id);
    toast({ title: t("mobile.phoneCall.recording.toast.beingRecorded"), icon: "record", tone: "danger" });
  }, [id, since, connected, session.startedAt, toast, t]);
}

/**
 * Record and Stop recording for the call's "More", where the server records calls (`GET …/calls/available` says
 * `recording: true`) or one already runs: the first start on this phone asks first (everyone is told), and while a
 * start or stop is on its way, or the recorder is getting ready, the choice is shown but can't be pressed.
 */
export function useRecordingControl(session: CallSession, call: CallView | undefined) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const toast = useToast();
  const qc = useQueryClient();
  const orgId = useOrgId();
  const calls = useCalls();
  // The same read as `useCallsAvailable`, its answer's `recording` part.
  const records = useQuery({
    queryKey: callKeys.available(orgId),
    queryFn: () => calls.available(orgId),
    staleTime: 60_000,
    retry: false,
    meta: { quiet: true },
    select: (a) => (a as { recording?: unknown }).recording === true,
  }).data;
  const [pending, setPending] = useState(false);
  const live = liveRecordingOf(call);
  const key = callKeys.call(orgId, session.callId);
  const settle = (recording: LiveRecording | null) =>
    qc.setQueryData<CallView>(key, (c) => (c ? { ...c, recording } : c));

  const run = async (go: () => Promise<CallRecordingView>) => {
    setPending(true);
    try {
      settle(liveOfView(await go()));
    } catch (error) {
      // Someone else started one a moment before: theirs is the call's, read again.
      if (error instanceof ApiError && error.code === "recording.already") void qc.invalidateQueries({ queryKey: key });
      else toast({ title: errorText(t, error, i18n.language), icon: "x" });
    } finally {
      setPending(false);
    }
  };
  const start = () => run(() => recordings().start(orgId, session.callId, { captions: true, theme: scheme }));
  const stop = (id: string) => run(() => recordings().stop(orgId, session.callId, id));

  const toggle = () => {
    if (pending || live?.state === "starting") return;
    if (live) {
      void stop(live.id);
      return;
    }
    if (readValueSync(STORED.recordConfirmed) === "1") {
      void start();
      return;
    }
    confirmAction({
      title: t("mobile.phoneCall.recording.confirmTitle"),
      text: t("mobile.phoneCall.recording.confirmText"),
      action: t("mobile.phoneCall.recording.record"),
      cancel: t("common.cancel"),
      destructive: false,
      onConfirm: () => {
        void writeValue(STORED.recordConfirmed, "1");
        void start();
      },
    });
  };
  const starting = live?.state === "starting";
  return {
    // Never a guest's to press: what is recorded stays in the direct conversation.
    shown: !session.guest && (records === true || live !== null),
    label: t(
      starting
        ? "mobile.phoneCall.recording.starting"
        : live
          ? "mobile.phoneCall.recording.stop"
          : "mobile.phoneCall.recording.record",
    ),
    busy: pending || starting,
    toggle,
  };
}

const styles = StyleSheet.create({
  mark: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  clock: { fontVariant: ["tabular-nums"] },
  dotBox: { width: SPACE[4], alignItems: "center", justifyContent: "center" },
});
