import { keys, useChannels, useDms } from "@agenteschat/client";
import { inCallWords } from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useRealtime } from "@/providers/realtime";
import { Button, FacePile, type HeaderMenuItem, Text, useTheme, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { Face } from "../shared/Face";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { inCall, liveCallIn, offersCall, ringEventOf, stripFaces } from "./logic";
import { callKeys, useCallPresence, useCalls, useCallsAvailable, useLiveCalls } from "./queries";
import { RecordingDotSaid } from "./RecordingMark";
import { isCapturing, liveRecordingOf } from "./recording";
import { callNow, joinCall, useCallSession } from "./session";
import type { CallView } from "./types";

/** Where a call happens, in words: a channel's name, or who a DM is with. */
export function useCallPlace(channelId: string | undefined): string {
  const orgId = useOrgId();
  const channels = useChannels(orgId);
  const dms = useDms(orgId);
  if (!channelId) return "";
  const dm = dms.data?.find((d) => d.channelId === channelId);
  if (dm) return dm.with.name;
  const channel = channels.data?.find((c) => c.id === channelId);
  return channel ? `#${channel.name}` : "";
}

/** "In a call" (or "In a call in #standup" where that channel is mine to see) for a profile; null when not in one. */
export function useInCallText(kind: "person" | "agent", id: string): string | null {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const where = useCallPresence().get(`${kind}:${id}`);
  const channels = useChannels(orgId);
  if (!where) return null;
  return inCallWords(t, where, channels.data?.find((c) => c.id === where.channelId)?.name);
}

/**
 * Starts the conversation's call or joins the one live there, then opens it. A server or workspace without calls
 * answers `call.unavailable`: said in the person's words, nothing else changes.
 */
export function useStartCall() {
  const calls = useCalls();
  const { connection } = useRealtime();
  const orgId = useOrgId();
  const meId = useMeId();
  const qc = useQueryClient();
  const toast = useToast();
  const { t, i18n } = useTranslation();
  const [pending, setPending] = useState(false);
  const start = useCallback(
    async (channelId: string) => {
      const here = callNow();
      if (here && here.channelId === channelId && here.status !== "ended") {
        router.push(`/call/${here.callId}`);
        return;
      }
      if (pending || !meId) return;
      setPending(true);
      try {
        const answer = await calls.start(orgId, channelId, `phone-${Date.now().toString(36)}`);
        qc.setQueryData(callKeys.call(orgId, answer.call.id), answer.call);
        void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
        router.push(`/call/${answer.call.id}`);
        await joinCall({
          calls,
          orgId,
          callId: answer.call.id,
          channelId,
          meId,
          join: answer.join,
          kind: answer.call.kind,
          realtime: connection,
        });
      } catch (error) {
        toast({ title: errorText(t, error, i18n.language), icon: "x" });
      } finally {
        setPending(false);
      }
    },
    [calls, orgId, meId, qc, toast, t, i18n.language, pending, connection],
  );
  return { start, pending };
}

/** A call that rings or is live and not joined yet: its room's token asked, then joined. */
export function useJoinCall() {
  const calls = useCalls();
  const { connection } = useRealtime();
  const orgId = useOrgId();
  const meId = useMeId();
  const toast = useToast();
  const { t, i18n } = useTranslation();
  const [pending, setPending] = useState(false);
  const join = useCallback(
    async (callId: string, channelId: string) => {
      if (pending || !meId) return;
      setPending(true);
      try {
        const answer = await calls.token(orgId, callId);
        await joinCall({ calls, orgId, callId, channelId, meId, join: answer, realtime: connection });
      } catch (error) {
        toast({ title: errorText(t, error, i18n.language), icon: "x" });
      } finally {
        setPending(false);
      }
    },
    [calls, orgId, meId, toast, t, i18n.language, pending, connection],
  );
  return { join, pending };
}

/**
 * The conversation's "Call" in its bar's "…" menu (first among what has no room on the bar), or null where it has none:
 * calls off for the workspace, a thread, a channel that isn't a voice one.
 */
export function useCallEntry(o: {
  channelId: string;
  thread: boolean;
  dm: boolean;
  voice: boolean;
}): HeaderMenuItem | null {
  const { t } = useTranslation();
  const available = useCallsAvailable();
  const { start } = useStartCall();
  const shown = offersCall({ available, thread: o.thread, dm: o.dm, voice: o.voice });
  const live = liveCallIn(useLiveCalls(shown).data, o.channelId);
  if (!shown) return null;
  return {
    label: t(live ? "mobile.phoneCall.joinCall" : "mobile.phoneCall.call"),
    icon: "call",
    sf: "phone",
    section: "work",
    onPress: () => void start(o.channelId),
  };
}

/**
 * Over the composer, while a call is on in this conversation: who is in it, and Join (or Back to the call when this
 * phone is in it). Null when there is none.
 */
export function useCallStrip(channelId: string, enabled: boolean) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const available = useCallsAvailable();
  const session = useCallSession();
  const live = liveCallIn(useLiveCalls(enabled && available).data, channelId);
  const { start, pending } = useStartCall();
  return useMemo(() => {
    if (!enabled || !available || !live) return null;
    const mine = session?.callId === live.id && session.status !== "ended";
    const count = live.participants.filter(inCall).length;
    return (
      <View style={[styles.strip, { backgroundColor: colors.raised, borderColor: colors.line }]}>
        <View style={styles.stripWords}>
          <View style={styles.stripLine}>
            {isCapturing(liveRecordingOf(live)) ? <RecordingDotSaid /> : null}
            <Text variant="subhead" numberOfLines={2} style={styles.stripText}>
              {t("mobile.phoneCall.liveHere", { count })}
            </Text>
          </View>
          <StripFaces call={live} />
        </View>
        <Button
          variant="primary"
          size="sm"
          label={t(mine ? "mobile.phoneCall.returnToCall" : "mobile.phoneCall.joinCall")}
          loading={pending}
          onPress={() => void start(channelId)}
        />
      </View>
    );
  }, [enabled, available, live, session, colors, t, pending, start, channelId]);
}

const FACE = 24;

/** Who is in the call, overlapping as every group of faces does: the twin of the web call bar's faces. */
function StripFaces({ call }: { call: CallView }) {
  const { colors } = useTheme();
  const dir = useDirectory();
  const { shown, more } = stripFaces(call);
  return (
    <View accessible accessibilityLabel={shown.map((p) => dir.nameOf({ type: p.kind, id: p.id })).join(", ")}>
      <FacePile size={FACE} ground={colors.raised} more={more}>
        {shown.map((p) => (
          <Face key={`${p.kind}:${p.id}`} who={{ type: p.kind, id: p.id }} size={FACE} live={false} />
        ))}
      </FacePile>
    </View>
  );
}

/**
 * A call ringing for this person while the app is open: its screen comes up (Answer, Message, Decline), the way a push
 * opens it when the app is away. Not over a call this phone is already in.
 */
export function useCallRings() {
  const { connection } = useRealtime();
  const orgId = useOrgId();
  const qc = useQueryClient();
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!connection) return;
    return connection.onUserEvent((event) => {
      const ring = ringEventOf(event);
      if (!ring) return;
      void qc.invalidateQueries({ queryKey: callKeys.call(orgId, ring.callId) });
      void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
      void qc.invalidateQueries({ queryKey: keys.notifications(orgId) });
      if (ring.type !== "ringing" || shown.current === ring.callId) return;
      const here = callNow();
      if (here && here.status !== "ended") return;
      shown.current = ring.callId;
      router.push(`/call/${ring.callId}`);
    });
  }, [connection, orgId, qc]);
}

const styles = StyleSheet.create({
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
    paddingHorizontal: SPACE[4],
    paddingVertical: SPACE[2],
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  stripWords: { flex: 1, minWidth: 0, gap: SPACE[2] },
  stripLine: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  stripText: { flex: 1, minWidth: 0 },
});
